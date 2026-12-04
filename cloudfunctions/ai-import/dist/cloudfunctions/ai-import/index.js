"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createAiImportHandler = createAiImportHandler;
exports.main = main;
const geo_1 = require("../../src/domain/geo");
const amap_client_1 = require("../place-search/amap-client");
const cache_1 = require("../place-search/cache");
const ai_client_1 = require("../shared/ai-client");
const cloudbase_sdk_1 = require("../shared/cloudbase-sdk");
const lbs_fusion_1 = require("../shared/lbs-fusion");
const public_places_1 = require("../shared/public-places");
const service_quota_1 = require("../shared/service-quota");
const extractor_1 = require("./extractor");
const MAX_TEXT_LENGTH = 4_000;
const MAX_IMAGE_BYTES = 1_500_000;
const FALLBACK_AROUND_RADIUS_METERS = 50_000;
function validCenter(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return undefined;
    const point = value;
    return typeof point.latitude === 'number' && Number.isFinite(point.latitude)
        && point.latitude >= -90 && point.latitude <= 90
        && typeof point.longitude === 'number' && Number.isFinite(point.longitude)
        && point.longitude >= -180 && point.longitude <= 180
        ? { latitude: point.latitude, longitude: point.longitude }
        : undefined;
}
function detectImageMime(buffer) {
    if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
        return 'image/png';
    }
    if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF'
        && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
        return 'image/webp';
    }
    return 'image/jpeg';
}
function bufferToDataUrl(buffer) {
    return `data:${detectImageMime(buffer)};base64,${buffer.toString('base64')}`;
}
function decodeBase64Image(raw) {
    const stripped = raw.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
    if (!stripped || stripped.length > Math.ceil(MAX_IMAGE_BYTES * 1.4)) {
        throw new ai_client_1.AiClientError('AI_INVALID_INPUT', '图片过大或格式无效');
    }
    const buffer = Buffer.from(stripped, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
        throw new ai_client_1.AiClientError('AI_INVALID_INPUT', '图片过大或格式无效');
    }
    return buffer;
}
function sortByDistance(places, center) {
    if (!center)
        return places;
    return [...places].sort((a, b) => (0, geo_1.distanceMeters)(center, a.location) - (0, geo_1.distanceMeters)(center, b.location));
}
async function trySearch(query, searchPlaces) {
    try {
        const result = await searchPlaces(query);
        return result.items;
    }
    catch (error) {
        const code = typeof error === 'object' && error !== null && 'code' in error
            ? String(error.code)
            : 'SEARCH_FAILED';
        console.error({ event: 'AI_IMPORT_POI_MATCH_FAILED', errorCode: code.slice(0, 64) });
        return [];
    }
}
async function matchCandidatesForShop(shop, center, city, searchPlaces) {
    const effectiveCity = shop.cityHint || city;
    const queries = shop.branchHint ? [`${shop.name} ${shop.branchHint}`, shop.name] : [shop.name];
    for (const keywords of queries) {
        const items = await trySearch({
            keywords,
            ...(center ? { center } : {}),
            city: effectiveCity,
            searchMode: 'text',
            ...(effectiveCity ? { cityLimit: true } : {}),
        }, searchPlaces);
        if (items.length > 0)
            return sortByDistance(items, center);
    }
    // 同城严格搜索无结果时，放开 cityLimit 允许跨城召回（常见于外地种草或城市名识别偏差）。
    if (effectiveCity) {
        const wide = await trySearch({
            keywords: shop.name,
            ...(center ? { center } : {}),
            city: effectiveCity,
            searchMode: 'text',
            cityLimit: false,
        }, searchPlaces);
        if (wide.length > 0)
            return sortByDistance(wide, center);
    }
    if (center) {
        const nearby = await trySearch({
            keywords: shop.name,
            center,
            city: '',
            searchMode: 'around',
            radiusMeters: FALLBACK_AROUND_RADIUS_METERS,
        }, searchPlaces);
        if (nearby.length > 0)
            return sortByDistance(nearby, center);
    }
    return [];
}
function createAiImportHandler(deps) {
    return async (event) => {
        const openid = deps.getOpenId();
        if (!openid)
            throw new Error('UNAUTHENTICATED');
        const mode = event?.mode === 'image' ? 'image' : event?.mode === 'text' ? 'text' : undefined;
        if (!mode)
            throw new ai_client_1.AiClientError('AI_INVALID_INPUT', '不支持的识别模式');
        const fileId = typeof event.fileId === 'string' ? event.fileId.trim() : '';
        const cleanupFile = async () => {
            if (!fileId || !fileId.startsWith('cloud://'))
                return;
            await deps.deleteTempFile(fileId).catch(() => undefined);
        };
        try {
            if (mode === 'text') {
                const text = typeof event.text === 'string' ? event.text.trim() : '';
                if (!text || text.length > MAX_TEXT_LENGTH) {
                    throw new ai_client_1.AiClientError('AI_INVALID_INPUT', '请粘贴 4000 字以内的种草文案');
                }
            }
            else {
                if (fileId && !fileId.startsWith('cloud://')) {
                    throw new ai_client_1.AiClientError('AI_INVALID_INPUT', '无效的截图文件标识');
                }
                const rawBase64 = typeof event.imageBase64 === 'string' ? event.imageBase64.trim() : '';
                if (!fileId && !rawBase64) {
                    throw new ai_client_1.AiClientError('AI_INVALID_INPUT', '请先选择一张餐厅截图');
                }
            }
            const config = deps.getAiConfig();
            if (!config) {
                return {
                    status: 'unavailable',
                    reason: 'AI_NOT_CONFIGURED',
                    message: '智能识别服务暂未配置，可先使用分享链接或手动搜索',
                };
            }
            const quota = await deps.consumeQuota(config.dailyBudgetLimit);
            if (!quota.allowed) {
                return {
                    status: 'quota_exceeded',
                    message: '今日智能识别次数已用完，请改用链接导入或手动搜索',
                };
            }
            let messages;
            if (mode === 'text') {
                messages = (0, extractor_1.buildExtractionMessages)({ mode: 'text', text: event.text.trim() });
            }
            else {
                const buffer = fileId
                    ? await deps.downloadTempFile(fileId)
                    : decodeBase64Image(event.imageBase64);
                if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
                    throw new ai_client_1.AiClientError('AI_INVALID_INPUT', '截图体积不能超过 1.5MB');
                }
                messages = (0, extractor_1.buildExtractionMessages)({ mode: 'image', imageDataUrl: bufferToDataUrl(buffer) });
            }
            let rawJson;
            try {
                const client = deps.createAiClient(config);
                rawJson = await client.completeJson({
                    model: mode === 'image' ? config.visionModel : config.textModel,
                    messages,
                });
            }
            catch (error) {
                if (error instanceof ai_client_1.AiClientError && error.code === 'AI_NOT_CONFIGURED') {
                    return {
                        status: 'unavailable',
                        reason: 'AI_NOT_CONFIGURED',
                        message: '智能识别服务暂未配置，可先使用分享链接或手动搜索',
                    };
                }
                return {
                    status: 'unavailable',
                    reason: error instanceof ai_client_1.AiClientError ? error.code : 'AI_UNAVAILABLE',
                    message: '智能识别暂时不可用，可改用分享链接或手动搜索',
                };
            }
            const shops = (0, extractor_1.parseExtractedShops)(rawJson);
            if (shops.length === 0) {
                return {
                    status: 'manual',
                    message: '未能从内容中识别出餐厅名称，请尝试手动搜索',
                };
            }
            const center = validCenter(event.center);
            let city = typeof event.city === 'string' ? event.city.trim() : '';
            if (!city && center && deps.resolveCity) {
                city = (await deps.resolveCity(center).catch(() => undefined)) ?? '';
            }
            const groups = [];
            for (const shop of shops) {
                const candidates = await matchCandidatesForShop(shop, center, city, deps.searchPlaces);
                if (candidates.length > 0) {
                    groups.push({ shop, candidates });
                }
            }
            if (groups.length > 0) {
                return { status: 'matched', groups };
            }
            return {
                status: 'search',
                keywords: shops[0].name,
                shop: shops[0],
            };
        }
        finally {
            await cleanupFile();
        }
    };
}
function main(event, context, injected) {
    const sdk = (0, cloudbase_sdk_1.selectCloudBaseSdk)(injected);
    const app = sdk.init({ env: sdk.SYMBOL_CURRENT_ENV });
    const database = app.database();
    const searchService = (0, cache_1.createPlaceSearchService)({
        client: (0, amap_client_1.createAmapClient)(),
        cache: (0, cache_1.createCloudBaseSearchCache)(database),
        places: (0, public_places_1.createCloudBasePublicPlaceStore)(database),
    });
    return createAiImportHandler({
        getOpenId: () => (0, cloudbase_sdk_1.wxContextFromEnv)().OPENID ?? sdk.getCloudbaseContext(context).OPENID,
        getAiConfig: () => (0, ai_client_1.resolveAiConfig)(),
        consumeQuota: limit => (0, service_quota_1.consumeDailyQuota)(database, 'ai_import', limit),
        createAiClient: config => (0, ai_client_1.createOpenAiCompatibleClient)({ config }),
        async downloadTempFile(fileId) {
            const result = await app.downloadFile({ fileID: fileId });
            if (Buffer.isBuffer(result.fileContent))
                return result.fileContent;
            if (typeof result.fileContent === 'string')
                return Buffer.from(result.fileContent, 'base64');
            throw new ai_client_1.AiClientError('AI_UNAVAILABLE', '无法读取临时截图');
        },
        async deleteTempFile(fileId) {
            await app.deleteFile({ fileList: [fileId] });
        },
        async resolveCity(center) {
            return (await (0, lbs_fusion_1.reverseGeocode)(center))?.city;
        },
        searchPlaces: query => searchService.searchPlaces(query),
    })(event);
}
