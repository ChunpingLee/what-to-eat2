"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.STALE_CACHE_MAX_AGE_MS = exports.FRESH_CACHE_TTL_MS = void 0;
exports.cacheKeyFor = cacheKeyFor;
exports.createMemorySearchCache = createMemorySearchCache;
exports.createPlaceSearchService = createPlaceSearchService;
exports.createCloudBaseSearchCache = createCloudBaseSearchCache;
const node_crypto_1 = require("node:crypto");
const errors_1 = require("../../src/shared/errors");
exports.FRESH_CACHE_TTL_MS = 30 * 60 * 1_000;
exports.STALE_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1_000;
async function atStage(stage, task) {
    try {
        return await task();
    }
    catch (error) {
        const safe = error instanceof errors_1.SafeError
            ? error
            : Object.assign(new errors_1.SafeError('AMAP_UNAVAILABLE', 'Place search is temporarily unavailable'), {
                diagnosticStage: stage,
            });
        safe.diagnosticStage = stage;
        throw safe;
    }
}
function normalizeText(value) { return value.trim().toLocaleLowerCase('zh-CN'); }
function cacheKeyFor(query) {
    const isText = query.searchMode === 'text';
    const normalized = JSON.stringify({
        keywords: normalizeText(query.keywords),
        latitude: isText ? 0 : (query.center?.latitude ?? 0),
        longitude: isText ? 0 : (query.center?.longitude ?? 0),
        city: normalizeText(query.city),
        radiusMeters: isText ? 0 : (query.radiusMeters ?? 0),
        types: query.types ? normalizeText(query.types) : '',
        // 仅翻页或文本检索/放开城市限制时写入额外键字段，保持原有 around 缓存 key 不变。
        ...(isText ? { searchMode: 'text' } : {}),
        ...(query.cityLimit === false ? { cityLimit: false } : {}),
        ...(query.page !== undefined && query.page > 1 ? { page: query.page } : {}),
    });
    return (0, node_crypto_1.createHash)('sha256').update(normalized).digest('hex');
}
function createMemorySearchCache() {
    const entries = new Map();
    return {
        keyFor: cacheKeyFor,
        async get(key) { return entries.get(key); },
        async set(entry) { entries.set(entry.key, entry); },
    };
}
function validCenter(center) {
    return Boolean(center && typeof center === 'object'
        && Number.isFinite(center.latitude) && center.latitude >= -90 && center.latitude <= 90
        && Number.isFinite(center.longitude) && center.longitude >= -180 && center.longitude <= 180);
}
function validate(query) {
    const isText = query?.searchMode === 'text';
    if (!query || typeof query !== 'object'
        || typeof query.keywords !== 'string'
        || (query.types !== undefined && (typeof query.types !== 'string' || !query.types.trim()))
        || (!query.keywords.trim() && (isText || !(typeof query.types === 'string' && query.types.trim())))
        || typeof query.city !== 'string'
        || (isText
            ? (query.center !== undefined && !validCenter(query.center))
                || (query.radiusMeters !== undefined && (!Number.isFinite(query.radiusMeters) || query.radiusMeters <= 0 || query.radiusMeters > 50_000))
            : !validCenter(query.center)
                || !Number.isFinite(query.radiusMeters) || (query.radiusMeters ?? 0) <= 0 || (query.radiusMeters ?? 0) > 50_000)
        || (query.page !== undefined && (!Number.isInteger(query.page) || query.page < 1 || query.page > 100))) {
        throw new errors_1.SafeError('INVALID_SEARCH_QUERY', 'Invalid place search query');
    }
}
function createPlaceSearchService(deps) {
    const now = deps.now ?? Date.now;
    const persistPlaces = async (result) => {
        if (!deps.places)
            return;
        try {
            await deps.places.upsertMany(result.items, result.sourceUpdatedAt);
        }
        catch (error) {
            const failedCount = typeof error === 'object' && error !== null && 'failedCount' in error
                && typeof error.failedCount === 'number'
                ? error.failedCount
                : result.items.length;
            const warning = { code: 'PUBLIC_PLACE_PERSIST_FAILED', failedCount };
            if (deps.onPlacePersistenceWarning)
                deps.onPlacePersistenceWarning(warning);
            else
                console.error(warning);
        }
    };
    return {
        async searchPlaces(query) {
            validate(query);
            const key = cacheKeyFor(query);
            const cached = await atStage('CACHE_READ', () => deps.cache.get(key));
            const currentTime = now();
            if (cached && currentTime - cached.cachedAt <= exports.FRESH_CACHE_TTL_MS) {
                await persistPlaces(cached.result);
                return { ...cached.result, stale: false };
            }
            try {
                const items = await atStage('AMAP_SEARCH', () => deps.client.search({
                    ...query,
                    keywords: query.keywords.trim(),
                    city: query.city.trim(),
                }));
                const result = { items, sourceUpdatedAt: new Date(currentTime).toISOString() };
                await atStage('CACHE_WRITE', () => deps.cache.set({ key, cachedAt: currentTime, result }));
                await persistPlaces(result);
                return { ...result, stale: false };
            }
            catch (error) {
                if (error instanceof errors_1.SafeError && error.code === 'AMAP_TIMEOUT'
                    && cached && currentTime - cached.cachedAt <= exports.STALE_CACHE_MAX_AGE_MS) {
                    await persistPlaces(cached.result);
                    return { ...cached.result, stale: true };
                }
                throw (0, errors_1.safePlaceSearchError)(error);
            }
        },
    };
}
function cachedSearchFromDocument(data) {
    const first = Array.isArray(data) ? data[0] : data;
    if (typeof first !== 'object' || first === null || Array.isArray(first))
        return undefined;
    const record = first;
    const candidate = typeof record.data === 'object' && record.data !== null && !Array.isArray(record.data)
        ? record.data
        : record;
    if (typeof candidate.key !== 'string' || !Number.isFinite(candidate.cachedAt)
        || typeof candidate.result !== 'object' || candidate.result === null || Array.isArray(candidate.result))
        return undefined;
    const result = candidate.result;
    if (!Array.isArray(result.items) || typeof result.sourceUpdatedAt !== 'string')
        return undefined;
    return candidate;
}
function createCloudBaseSearchCache(database) {
    const collection = database.collection('place_search_cache');
    return {
        async get(key) {
            const result = await collection.doc(key).get();
            return cachedSearchFromDocument(result.data);
        },
        async set(entry) { await collection.doc(entry.key).set(entry); },
    };
}
