"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createLinkImporter = createLinkImporter;
exports.importLink = importLink;
exports.main = main;
const amap_client_1 = require("../place-search/amap-client");
const cache_1 = require("../place-search/cache");
const cloudbase_sdk_1 = require("../shared/cloudbase-sdk");
const amap_1 = require("./parsers/amap");
const dianping_1 = require("./parsers/dianping");
const meituan_1 = require("./parsers/meituan");
const share_text_1 = require("./share-text");
const public_places_1 = require("../shared/public-places");
const url_policy_1 = require("./url-policy");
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
function centerFrom(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return undefined;
    const center = value;
    return typeof center.latitude === 'number' && Number.isFinite(center.latitude)
        && typeof center.longitude === 'number' && Number.isFinite(center.longitude)
        ? { latitude: center.latitude, longitude: center.longitude }
        : undefined;
}
async function main(event, _context, injected) {
    const sdk = (0, cloudbase_sdk_1.selectCloudBaseSdk)(injected);
    try {
        if (typeof event?.url !== 'string')
            throw (0, url_policy_1.unavailableLink)();
        const center = centerFrom(event.center);
        const eventCity = typeof event.city === 'string' ? event.city.trim() : '';
        let service;
        const matchPlaces = async (hint) => {
            const city = hint.city?.trim() || eventCity;
            if (!center && !city)
                return [];
            if (!service) {
                const cloudbase = sdk.init({ env: sdk.SYMBOL_CURRENT_ENV });
                const database = cloudbase.database();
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
        return await createLinkImporter({ fetchPage: url_policy_1.fetchAllowedPage, matchPlaces })(event.url);
    }
    catch (error) {
        throw safeError(error);
    }
}
