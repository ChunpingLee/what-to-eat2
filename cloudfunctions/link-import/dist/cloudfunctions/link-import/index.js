"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createLinkImporter = createLinkImporter;
exports.importLink = importLink;
exports.createRuleTextImporter = createRuleTextImporter;
exports.createImageOcrHandler = createImageOcrHandler;
exports.main = main;
const geo_1 = require("../../src/domain/geo");
const amap_client_1 = require("../place-search/amap-client");
const cache_1 = require("../place-search/cache");
const cloudbase_sdk_1 = require("../shared/cloudbase-sdk");
const public_places_1 = require("../shared/public-places");
const service_quota_1 = require("../shared/service-quota");
const amap_1 = require("./parsers/amap");
const dianping_1 = require("./parsers/dianping");
const meituan_1 = require("./parsers/meituan");
const share_text_1 = require("./share-text");
const tencent_ocr_1 = require("./tencent-ocr");
const url_policy_1 = require("./url-policy");
const MAX_TEXT_LENGTH = 4_000;
const MAX_OCR_IMAGE_BYTES = 1_500_000;
function parserFor(url) {
    const platform = (0, url_policy_1.platformForUrl)(url);
    if (platform === 'meituan')
        return meituan_1.parseMeituanPage;
    if (platform === 'dianping')
        return dianping_1.parseDianpingPage;
    return amap_1.parseAmapPage;
}
function safeError(error) {
    return error instanceof url_policy_1.LinkImportError ? error : (0, url_policy_1.unavailableLink)();
}
function sortByDistance(places, center) {
    if (!center)
        return places;
    return [...places].sort((a, b) => (0, geo_1.distanceMeters)(center, a.location) - (0, geo_1.distanceMeters)(center, b.location));
}
function createLinkImporter(deps) {
    return async (input) => {
        const share = (0, share_text_1.parseShareText)(input);
        if (!share || !share.url && !share.name)
            throw (0, url_policy_1.unsupportedLink)();
        // Meituan/Dianping shop pages block server-side fetches, but the bracketed shop name in
        // the pasted share message is already enough for the POI matcher and the search fallback.
        if (share.name) {
            try {
                const unique = [...new Map((await deps.matchPlaces({ name: share.name }))
                        .map(candidate => [candidate.poiId, candidate])).values()];
                if (unique.length)
                    return { status: 'matched', candidates: unique };
            }
            catch {
                // A failed POI lookup still leaves a safe keyword for the existing search page.
            }
            return { status: 'search', keywords: share.name };
        }
        const url = share.url;
        (0, url_policy_1.parseAllowedUrl)(url);
        let page;
        try {
            page = await deps.fetchPage(url);
        }
        catch (error) {
            throw safeError(error);
        }
        let hint;
        try {
            hint = parserFor(page.url)(page.body);
        }
        catch {
            return { status: 'manual' };
        }
        if (!hint?.name)
            return { status: 'manual' };
        try {
            const candidates = await deps.matchPlaces(hint);
            const unique = [...new Map(candidates.map(candidate => [candidate.poiId, candidate])).values()];
            if (unique.length)
                return { status: 'matched', candidates: unique };
        }
        catch {
            // A failed POI lookup still leaves a safe keyword for the existing search page.
        }
        return { status: 'search', keywords: hint.name };
    };
}
async function importLink(url, deps) {
    return createLinkImporter(deps ?? { fetchPage: url_policy_1.fetchAllowedPage, matchPlaces: async () => [] })(url);
}
function createRuleTextImporter(deps) {
    const linkImporter = createLinkImporter(deps);
    return async (input) => {
        const text = input.text.trim().slice(0, MAX_TEXT_LENGTH);
        if (!text) {
            return { status: 'manual', message: '请先输入或粘贴餐厅文案、清单或分享链接' };
        }
        const entries = (0, share_text_1.parseImportEntries)(text);
        if (entries.length === 0) {
            if ((0, share_text_1.parseShareText)(text)?.url) {
                try {
                    const linked = await linkImporter(text);
                    if (linked.status === 'matched') {
                        return {
                            status: 'matched',
                            groups: [{
                                    shop: { name: linked.candidates[0]?.name ?? '分享餐厅', recommendedDishes: [] },
                                    candidates: sortByDistance(linked.candidates, input.center),
                                }],
                        };
                    }
                    if (linked.status === 'search') {
                        return { status: 'search', keywords: linked.keywords };
                    }
                    return {
                        status: 'manual',
                        message: '美团和点评页面限制自动读取，可复制含【店名】的完整文案或直接输入店名。',
                    };
                }
                catch {
                    return {
                        status: 'manual',
                        message: '未能读取该分享链接，可直接输入餐厅名称进行搜索。',
                    };
                }
            }
            return {
                status: 'manual',
                message: '未识别出明确餐厅名称，可输入每行一家店名或直接前往搜店。',
            };
        }
        const groups = [];
        for (const entry of entries) {
            try {
                const candidates = await deps.matchPlaces({ name: entry.name });
                const unique = [...new Map(candidates.map(candidate => [candidate.poiId, candidate])).values()];
                if (unique.length > 0) {
                    groups.push({ shop: entry, candidates: sortByDistance(unique, input.center) });
                }
            }
            catch {
                // 单个条目匹配失败时继续匹配后续条目，并在全部未命中时降级搜索。
            }
        }
        if (groups.length > 0)
            return { status: 'matched', groups };
        return {
            status: 'search',
            keywords: entries[0].name,
            ...(entries[0].recommendedDishes.length > 0 ? { recommendedDishes: entries[0].recommendedDishes } : {}),
        };
    };
}
function createImageOcrHandler(deps) {
    return async (event) => {
        const fileId = typeof event?.fileId === 'string' ? event.fileId.trim() : '';
        const cleanup = async () => {
            if (!fileId)
                return;
            try {
                await deps.deleteTempFile(fileId);
            }
            catch { /* best-effort temp cleanup */ }
        };
        try {
            if (!deps.getOpenId()) {
                return { status: 'unavailable', reason: 'AUTH_REQUIRED', message: '请先登录后再使用图片取字' };
            }
            if (!fileId) {
                return { status: 'empty', message: '请先选择需要识别文字的图片' };
            }
            const config = deps.getOcrConfig();
            if (!config) {
                return {
                    status: 'unavailable',
                    reason: 'OCR_NOT_CONFIGURED',
                    message: '图片取字（OCR）暂未配置，可先粘贴文案或直接搜店',
                };
            }
            const quota = await deps.consumeQuota(config.dailyBudgetLimit);
            if (!quota.allowed) {
                return {
                    status: 'quota_exceeded',
                    message: '今日图片取字次数已达上限，请直接粘贴文案或手动搜索',
                };
            }
            let buffer;
            try {
                buffer = await deps.downloadTempFile(fileId);
            }
            catch {
                return { status: 'unavailable', reason: 'OCR_DOWNLOAD_FAILED', message: '无法读取临时图片，请重新选图后再试' };
            }
            if (buffer.length === 0 || buffer.length > MAX_OCR_IMAGE_BYTES) {
                return { status: 'unavailable', reason: 'OCR_IMAGE_TOO_LARGE', message: '图片过大或无效，请重新选择截图' };
            }
            try {
                const lines = await deps.recognizePrintedText(config, buffer.toString('base64'));
                if (lines.length === 0) {
                    return {
                        status: 'empty',
                        message: '图片中未识别出清晰的餐厅文字，请换一张或直接输入店名',
                    };
                }
                return { status: 'ok', lines, fullText: lines.join('\n') };
            }
            catch (error) {
                const errorCode = error instanceof tencent_ocr_1.OcrError ? error.code : 'OCR_UNAVAILABLE';
                const providerCode = error instanceof tencent_ocr_1.OcrError ? error.providerCode : undefined;
                const httpStatus = error instanceof tencent_ocr_1.OcrError ? error.httpStatus : undefined;
                console.error({
                    event: 'OCR_FAILED',
                    errorCode,
                    ...(providerCode ? { providerCode } : {}),
                    ...(httpStatus !== undefined ? { httpStatus } : {}),
                });
                return {
                    status: 'unavailable',
                    reason: providerCode ?? errorCode,
                    message: '图片取字暂时不可用，可直接粘贴文案或前往手动搜店',
                };
            }
        }
        finally {
            await cleanup();
        }
    };
}
function centerFrom(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return undefined;
    const center = value;
    return typeof center.latitude === 'number' && Number.isFinite(center.latitude)
        && typeof center.longitude === 'number' && Number.isFinite(center.longitude)
        ? { latitude: center.latitude, longitude: center.longitude }
        : undefined;
}
async function main(event, context, injected) {
    const sdk = (0, cloudbase_sdk_1.selectCloudBaseSdk)(injected);
    const center = centerFrom(event?.center);
    const eventCity = typeof event?.city === 'string' ? event.city.trim() : '';
    let cachedApp;
    let service;
    const getApp = () => {
        if (!cachedApp)
            cachedApp = sdk.init({ env: sdk.SYMBOL_CURRENT_ENV });
        return cachedApp;
    };
    const matchPlaces = async (hint) => {
        const city = hint.city?.trim() || eventCity;
        if (!center && !city)
            return [];
        if (!service) {
            const database = getApp().database();
            service = (0, cache_1.createPlaceSearchService)({
                client: (0, amap_client_1.createAmapClient)(),
                cache: (0, cache_1.createCloudBaseSearchCache)(database),
                places: (0, public_places_1.createCloudBasePublicPlaceStore)(database),
            });
        }
        const strict = (await service.searchPlaces({
            keywords: hint.name,
            city,
            ...(center ? { center } : {}),
            searchMode: 'text',
            ...(city ? { cityLimit: true } : {}),
        })).items;
        if (strict.length > 0 || !city)
            return strict;
        return (await service.searchPlaces({
            keywords: hint.name,
            city,
            ...(center ? { center } : {}),
            searchMode: 'text',
            cityLimit: false,
        })).items;
    };
    if (event?.action === 'ocr') {
        const app = getApp();
        const database = app.database();
        return createImageOcrHandler({
            getOpenId: () => (0, cloudbase_sdk_1.wxContextFromEnv)().OPENID ?? sdk.getCloudbaseContext?.(context).OPENID,
            getOcrConfig: () => (0, tencent_ocr_1.resolveTencentOcrConfig)(),
            consumeQuota: limit => (0, service_quota_1.consumeDailyQuota)(database, 'ocr_import', limit),
            async downloadTempFile(fileId) {
                const result = await app.downloadFile({ fileID: fileId });
                if (Buffer.isBuffer(result.fileContent))
                    return result.fileContent;
                if (typeof result.fileContent === 'string')
                    return Buffer.from(result.fileContent, 'base64');
                throw new Error('EMPTY_TEMP_FILE');
            },
            async deleteTempFile(fileId) {
                await app.deleteFile({ fileList: [fileId] });
            },
            recognizePrintedText: (config, imageBase64) => (0, tencent_ocr_1.createTencentOcrClient)({ config }).recognizePrintedText(imageBase64),
        })({ fileId: event.fileId });
    }
    if (event?.action === 'parseText') {
        const rawText = typeof event.text === 'string' ? event.text : '';
        return createRuleTextImporter({ fetchPage: url_policy_1.fetchAllowedPage, matchPlaces })({ text: rawText, center });
    }
    try {
        if (typeof event?.url !== 'string')
            throw (0, url_policy_1.unavailableLink)();
        return await createLinkImporter({ fetchPage: url_policy_1.fetchAllowedPage, matchPlaces })(event.url);
    }
    catch (error) {
        throw safeError(error);
    }
}
