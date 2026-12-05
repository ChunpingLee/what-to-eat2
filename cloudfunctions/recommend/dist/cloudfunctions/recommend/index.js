"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RecommendationRequestError = void 0;
exports.createRecommendHandler = createRecommendHandler;
exports.createLazyRouteTimesClient = createLazyRouteTimesClient;
exports.createRecommendFeedbackHandler = createRecommendFeedbackHandler;
exports.main = main;
const node_crypto_1 = require("node:crypto");
const geo_1 = require("../../src/domain/geo");
const recommend_scenes_1 = require("../../src/domain/recommend-scenes");
const restaurant_categories_1 = require("../../src/domain/restaurant-categories");
const recommendation_1 = require("../../src/domain/recommendation");
const repository_1 = require("../favorites/repository");
const amap_client_1 = require("../place-search/amap-client");
const cache_1 = require("../place-search/cache");
const amap_distance_1 = require("../place-routes/amap-distance");
const amap_routes_1 = require("../place-routes/amap-routes");
const rate_limiter_1 = require("../place-routes/rate-limiter");
const account_state_1 = require("../shared/account-state");
const cloudbase_sdk_1 = require("../shared/cloudbase-sdk");
const public_places_1 = require("../shared/public-places");
class RecommendationRequestError extends Error {
    code = 'INVALID_RECOMMENDATION_REQUEST';
    constructor() {
        super('推荐条件无效');
        this.name = 'RecommendationRequestError';
    }
}
exports.RecommendationRequestError = RecommendationRequestError;
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const text = (value) => value?.trim() ?? '';
const normalized = (value) => value.trim().toLocaleLowerCase('zh-CN');
const DISMISS_TTL_MS = 24 * 60 * 60 * 1_000;
function validPoint(point) {
    return finite(point?.latitude) && point.latitude >= -90 && point.latitude <= 90
        && finite(point?.longitude) && point.longitude >= -180 && point.longitude <= 180;
}
function validBudget(budget) {
    if (!budget)
        return true;
    const min = budget.min;
    const max = budget.max;
    if (min !== undefined && (!finite(min) || min < 0))
        return false;
    if (max !== undefined && (!finite(max) || max < 0))
        return false;
    return min === undefined || max === undefined || min <= max;
}
/** 每次推荐最多翻 10 页（约 100 家候选），保护搜索/路线 API 配额。 */
const MAX_REQUEST_PAGE = 10;
const MAX_EXCLUDE_POI_IDS = 200;
function validPage(page) {
    return page === undefined || (Number.isInteger(page) && page >= 1 && page <= MAX_REQUEST_PAGE);
}
function validExcludePoiIds(ids) {
    if (ids === undefined)
        return true;
    if (!Array.isArray(ids) || ids.length > MAX_EXCLUDE_POI_IDS)
        return false;
    return ids.every(id => typeof id === 'string' && id.trim().length > 0 && id.trim().length <= 128);
}
function validate(request) {
    if (!request || typeof request !== 'object')
        throw new RecommendationRequestError();
    const scene = (0, recommend_scenes_1.findRecommendScene)(request.scene);
    const hasPreference = Boolean(text(request.category) || text(request.keywords) || request.random || scene);
    if (!hasPreference || !validPoint(request.center)
        || !finite(request.radiusMeters) || request.radiusMeters <= 0 || request.radiusMeters > 50_000
        || !['walking', 'bicycling', 'driving'].includes(request.travelMode)
        || request.maxMinutes !== undefined && (!finite(request.maxMinutes) || request.maxMinutes <= 0)
        || !validBudget(request.budget)
        || !validPage(request.page)
        || !validExcludePoiIds(request.excludePoiIds)) {
        throw new RecommendationRequestError();
    }
}
function searchable(place) {
    return [
        place.name,
        ...(place.categories ?? []),
        ...(place.tags ?? []),
        ...(place.enrichment?.signatureDishes ?? []),
        ...(place.enrichment?.flavorTags ?? []),
        ...(place.enrichment?.sceneTags ?? []),
    ]
        .map(normalized)
        .filter(Boolean);
}
function effectivePreference(request) {
    if (request.random)
        return { random: true, sceneKeywords: [] };
    if (text(request.category) || text(request.keywords)) {
        return { random: false, category: request.category, keywords: request.keywords, sceneKeywords: [] };
    }
    const scene = (0, recommend_scenes_1.findRecommendScene)(request.scene);
    if (!scene || scene.useRestaurantTypecode || scene.fromFavorites) {
        return { random: true, sceneKeywords: [] };
    }
    return { random: false, sceneKeywords: scene.preferenceKeywords };
}
function matchesPreference(place, request) {
    const pref = effectivePreference(request);
    if (pref.random)
        return true;
    if (!pref.category && !pref.keywords)
        return true;
    const values = searchable(place);
    const joined = values.join(' ');
    const category = normalized(text(pref.category));
    const keywords = text(pref.keywords).split(/[\s,，、/]+/).map(normalized).filter(Boolean);
    const categoryMatch = category
        ? (0, restaurant_categories_1.restaurantCategoryAliases)(pref.category).some(alias => joined.includes(normalized(alias)))
        : false;
    const keywordsMatch = keywords.length ? keywords.every(keyword => joined.includes(keyword)) : false;
    return categoryMatch || keywordsMatch;
}
function matchesBudget(place, budget) {
    if (!budget || budget.min === undefined && budget.max === undefined)
        return true;
    if (!finite(place.averageCost) || place.averageCost < 0)
        return false;
    return (budget.min === undefined || place.averageCost >= budget.min)
        && (budget.max === undefined || place.averageCost <= budget.max);
}
/** 高德 POI 分类：050000 餐饮服务大类。 */
const RESTAURANT_TYPECODE = '050000';
/** 与 place-search/amap-client 的 pageSize 一致；满页视为可能还有下一页。 */
const SEARCH_PAGE_SIZE = 25;
/** 每页返回的推荐条数；客户端上滑一次加载一页。 */
const RESULT_PAGE_SIZE = 10;
/** maxMinutes 过滤的候选窗口大小；窗口比返回页多 10 个作为过滤缓冲。 */
const ROUTE_CANDIDATE_WINDOW = 20;
function searchFilter(request) {
    // 不限/随便吃：keywords 是对门店名的模糊匹配而非分类过滤，会混入非餐厅 POI；
    // 改用分类码检索周边全部餐饮门店。
    if (request.random)
        return { keywords: '', types: RESTAURANT_TYPECODE };
    if (text(request.keywords))
        return { keywords: text(request.keywords) };
    if (text(request.category)) {
        const category = (0, restaurant_categories_1.findRestaurantCategory)(request.category);
        return {
            keywords: category?.searchKeyword ?? text(request.category),
            ...(category?.typecode ? { types: category.typecode } : {}),
        };
    }
    const scene = (0, recommend_scenes_1.findRecommendScene)(request.scene);
    if (scene) {
        return {
            keywords: scene.searchKeywords,
            types: scene.typecodes ?? RESTAURANT_TYPECODE,
        };
    }
    return { keywords: '', types: RESTAURANT_TYPECODE };
}
function withRouteTimes(candidates, times, maxMinutes) {
    return candidates.flatMap((candidate, index) => {
        const travelMinutes = times[index];
        if (travelMinutes !== undefined && maxMinutes !== undefined && travelMinutes > maxMinutes)
            return [];
        return [{
                ...candidate,
                ...(travelMinutes === undefined ? {} : { travelMinutes }),
            }];
    });
}
/** 并行预取窗口内步行/驾车展示时间：单个模式整体失败只丢该模式的展示，不影响结果本身。 */
async function fetchChipTimes(client, center, destinations, modes) {
    const entries = await Promise.all(modes.map(async (mode) => {
        try {
            return [mode, await client.times(center, destinations, mode)];
        }
        catch {
            return undefined;
        }
    }));
    const times = {};
    for (const entry of entries) {
        if (entry)
            times[entry[0]] = entry[1];
    }
    return times;
}
function scoringRequestFor(request) {
    return request;
}
function createRecommendHandler(deps) {
    return async (request) => {
        validate(request);
        const pageIndex = request.page ?? 1;
        const offset = (pageIndex - 1) * RESULT_PAGE_SIZE;
        const excludedPoiIds = new Set((request.excludePoiIds ?? []).map(id => id.trim()).filter(Boolean));
        const sliceOffset = excludedPoiIds.size > 0 ? 0 : offset;
        // 无 maxMinutes 时 travelMinutes 不参与打分与过滤，窗口收敛到返回页大小即可。
        const routeWindowSize = request.maxMinutes === undefined ? RESULT_PAGE_SIZE : ROUTE_CANDIDATE_WINDOW;
        const personalContext = deps.userContext
            ? await deps.userContext.loadPersonalContext().catch(() => ({ favorites: [], dismissedPoiIds: new Set() }))
            : undefined;
        const favoriteMetaByPoiId = new Map((personalContext?.favorites ?? []).map(entry => [entry.place.poiId, entry.meta]));
        const dismissedPoiIds = personalContext?.dismissedPoiIds ?? new Set();
        const excludeAvoid = request.excludeAvoid !== false;
        const isAllowedCandidate = (place) => {
            if (excludedPoiIds.has(place.poiId))
                return false;
            if (dismissedPoiIds.has(place.poiId))
                return false;
            const meta = favoriteMetaByPoiId.get(place.poiId);
            if (excludeAvoid && meta?.verdict === 'avoid')
                return false;
            return true;
        };
        const buildCandidate = (place) => {
            const meta = favoriteMetaByPoiId.get(place.poiId);
            return {
                place,
                distanceMeters: (0, geo_1.distanceMeters)(request.center, place.location),
                ...(meta ? { personal: { status: meta.status, ...(meta.verdict ? { verdict: meta.verdict } : {}) } } : {}),
            };
        };
        let candidates = [];
        let latestStale = false;
        let latestUpdatedAt = new Date().toISOString();
        let searchCanFetchMore = false;
        let fetchSearchPage;
        const searchResults = [];
        const seenPoiIds = new Set();
        const searched = [];
        const mergePage = (result) => {
            for (const place of result.items) {
                if (seenPoiIds.has(place.poiId))
                    continue;
                seenPoiIds.add(place.poiId);
                searched.push(place);
            }
        };
        const filterSearchPool = () => searched
            .filter(isAllowedCandidate)
            .map(buildCandidate)
            .filter(candidate => candidate.distanceMeters <= request.radiusMeters
            && matchesPreference(candidate.place, request)
            && matchesBudget(candidate.place, request.budget));
        const scene = (0, recommend_scenes_1.findRecommendScene)(request.scene);
        const isFavoritesScene = Boolean(scene?.fromFavorites && !text(request.category) && !text(request.keywords));
        if (isFavoritesScene) {
            const allFavorites = (personalContext?.favorites ?? []).map(entry => entry.place);
            candidates = allFavorites
                .filter(isAllowedCandidate)
                .map(buildCandidate)
                .filter(candidate => candidate.distanceMeters <= request.radiusMeters
                && matchesBudget(candidate.place, request.budget));
        }
        else {
            fetchSearchPage = (page) => deps.searchClient.search({
                ...searchFilter(request),
                center: request.center,
                city: '',
                radiusMeters: request.radiusMeters,
                ...(page > 1 ? { page } : {}),
            });
            searchResults.push(...await Promise.all(Array.from({ length: pageIndex }, (_, index) => fetchSearchPage(index + 1))));
            for (const result of searchResults)
                mergePage(result);
            candidates = filterSearchPool();
            while (searchResults.length < MAX_REQUEST_PAGE
                && searchResults[searchResults.length - 1].items.length >= SEARCH_PAGE_SIZE
                && candidates.length < sliceOffset + routeWindowSize) {
                let result;
                try {
                    result = await fetchSearchPage(searchResults.length + 1);
                }
                catch {
                    break; // 补页失败不让整个请求失败：用现有池子返回已排好名的一页。
                }
                searchResults.push(result);
                mergePage(result);
                candidates = filterSearchPool();
            }
            const latest = searchResults[searchResults.length - 1];
            latestStale = latest.stale;
            latestUpdatedAt = latest.sourceUpdatedAt;
            searchCanFetchMore = searchResults.length < MAX_REQUEST_PAGE && latest.items.length >= SEARCH_PAGE_SIZE;
        }
        const scoringReq = scoringRequestFor(request);
        let allRanked = (0, recommendation_1.rankRecommendations)(candidates, scoringReq);
        const initialSlice = allRanked.slice(sliceOffset, sliceOffset + routeWindowSize);
        const chipModes = request.travelMode === 'bicycling'
            ? ['walking', 'driving']
            : ['walking', 'driving'].filter(mode => mode !== request.travelMode);
        const computeTravelBatch = async (batch) => {
            if (batch.length === 0) {
                return {
                    routed: [],
                    selectedFailed: false,
                    chipsByPoiId: new Map(),
                };
            }
            const locations = batch.map(candidate => candidate.place.location);
            const selectedCall = request.travelMode === 'bicycling'
                ? deps.routeClient.times(request.center, locations, request.travelMode).catch(() => undefined)
                : deps.distanceClient.times(request.center, locations, request.travelMode).catch(() => undefined);
            const chipCall = fetchChipTimes(deps.distanceClient, request.center, locations, chipModes);
            const [selectedTimes, chipTimes] = await Promise.all([selectedCall, chipCall]);
            const routedBatch = selectedTimes === undefined
                ? batch
                : withRouteTimes(batch, selectedTimes, request.maxMinutes);
            const batchChips = new Map();
            batch.forEach((candidate, index) => {
                const walkingMinutes = request.travelMode === 'walking'
                    ? selectedTimes?.[index]
                    : chipTimes.walking?.[index];
                const drivingMinutes = request.travelMode === 'driving'
                    ? selectedTimes?.[index]
                    : chipTimes.driving?.[index];
                batchChips.set(candidate.place.poiId, {
                    ...(walkingMinutes === undefined ? {} : { walkingMinutes }),
                    ...(drivingMinutes === undefined ? {} : { drivingMinutes }),
                });
            });
            return {
                routed: routedBatch,
                selectedFailed: selectedTimes === undefined,
                chipsByPoiId: batchChips,
            };
        };
        const routedPoiIds = new Set();
        const initialCandidates = initialSlice.map(item => {
            routedPoiIds.add(item.place.poiId);
            return buildCandidate(item.place);
        });
        const initialBatch = await computeTravelBatch(initialCandidates);
        const routed = [...initialBatch.routed];
        const chipsByPoiId = new Map(initialBatch.chipsByPoiId);
        let routeFailureOccurred = initialBatch.selectedFailed;
        // 开启 maxMinutes 时前 20 名可能被过滤到不足 10 条：最多追加 2 轮补足一页，保护 API 配额。
        if (request.maxMinutes !== undefined && !routeFailureOccurred) {
            for (let extraRound = 0; extraRound < 2 && routed.length < RESULT_PAGE_SIZE; extraRound++) {
                let nextSlice = allRanked
                    .slice(sliceOffset)
                    .filter(item => !routedPoiIds.has(item.place.poiId))
                    .slice(0, routeWindowSize);
                while (nextSlice.length === 0
                    && !isFavoritesScene
                    && fetchSearchPage
                    && searchResults.length < MAX_REQUEST_PAGE
                    && searchResults[searchResults.length - 1].items.length >= SEARCH_PAGE_SIZE) {
                    let extraPage;
                    try {
                        extraPage = await fetchSearchPage(searchResults.length + 1);
                    }
                    catch {
                        break;
                    }
                    searchResults.push(extraPage);
                    mergePage(extraPage);
                    candidates = filterSearchPool();
                    allRanked = (0, recommendation_1.rankRecommendations)(candidates, scoringReq);
                    latestStale = extraPage.stale;
                    latestUpdatedAt = extraPage.sourceUpdatedAt;
                    searchCanFetchMore = searchResults.length < MAX_REQUEST_PAGE && extraPage.items.length >= SEARCH_PAGE_SIZE;
                    nextSlice = allRanked
                        .slice(sliceOffset)
                        .filter(item => !routedPoiIds.has(item.place.poiId))
                        .slice(0, routeWindowSize);
                }
                if (nextSlice.length === 0)
                    break;
                const extraCandidates = nextSlice.map(item => {
                    routedPoiIds.add(item.place.poiId);
                    return buildCandidate(item.place);
                });
                const extraBatch = await computeTravelBatch(extraCandidates);
                routed.push(...extraBatch.routed);
                for (const [poiId, times] of extraBatch.chipsByPoiId)
                    chipsByPoiId.set(poiId, times);
                if (extraBatch.selectedFailed) {
                    routeFailureOccurred = true;
                    break;
                }
            }
        }
        const hasUnroutedCandidates = allRanked.slice(sliceOffset).some(item => !routedPoiIds.has(item.place.poiId));
        const hasMore = pageIndex < MAX_REQUEST_PAGE
            && (routed.length > RESULT_PAGE_SIZE || hasUnroutedCandidates || searchCanFetchMore);
        const top = (0, recommendation_1.rankRecommendations)(routed, scoringReq).slice(0, RESULT_PAGE_SIZE);
        const enrichByPoiId = deps.enrichLookup && top.length > 0
            ? await deps.enrichLookup.findCachedEnrichment(top.map(item => item.place.poiId)).catch(() => new Map())
            : new Map();
        const items = top.map(item => {
            const displayTimes = chipsByPoiId.get(item.place.poiId) ?? {};
            const enrichment = item.place.enrichment ?? enrichByPoiId.get(item.place.poiId);
            return {
                ...item,
                place: enrichment ? { ...item.place, enrichment } : item.place,
                travelTimeUnavailable: item.travelMinutes === undefined,
                ...displayTimes,
            };
        });
        return {
            items,
            stale: latestStale,
            sourceUpdatedAt: latestUpdatedAt,
            hasMore,
        };
    };
}
function createLazyRouteTimesClient(createClient) {
    return {
        times(origin, destinations, mode) {
            return Promise.resolve().then(() => createClient()).then(client => client.times(origin, destinations, mode));
        },
    };
}
function eventDocId(openid, action, poiId) {
    return (0, node_crypto_1.createHash)('sha256').update(`${openid}\0${action}\0${poiId}`).digest('hex');
}
function createRecommendFeedbackHandler(deps) {
    const now = deps.now ?? Date.now;
    return async (event) => {
        const openid = deps.getOpenId();
        if (!openid)
            throw new Error('UNAUTHENTICATED');
        const poiId = typeof event.poiId === 'string' ? event.poiId.trim() : '';
        if (!poiId)
            throw new RecommendationRequestError();
        const action = event.action === 'dismiss' ? 'dismiss' : event.action === 'pick' ? 'pick' : undefined;
        if (!action)
            throw new RecommendationRequestError();
        const scene = typeof event.scene === 'string' && event.scene.trim() ? event.scene.trim().slice(0, 32) : undefined;
        const currentMs = now();
        const createdAt = new Date(currentMs).toISOString();
        await deps.database.runTransaction(async (transaction) => {
            await (0, account_state_1.ensureAccountWritable)(transaction, openid, createdAt);
            await transaction.collection('recommendation_events').doc(eventDocId(openid, action, poiId)).set({
                _openid: openid,
                poiId,
                action,
                ...(scene ? { scene } : {}),
                createdAt,
                ...(action === 'dismiss' ? { expiresAt: new Date(currentMs + DISMISS_TTL_MS).toISOString() } : {}),
            });
        });
        return action === 'dismiss' ? { dismissed: poiId } : { picked: poiId };
    };
}
function main(event, context, injected) {
    const sdk = (0, cloudbase_sdk_1.selectCloudBaseSdk)(injected);
    const feedbackAction = typeof event === 'object' && event !== null && 'action' in event
        ? event.action
        : undefined;
    if (feedbackAction === 'dismiss' || feedbackAction === 'pick') {
        const app = sdk.init({ env: sdk.SYMBOL_CURRENT_ENV });
        const database = app.database();
        return createRecommendFeedbackHandler({
            getOpenId: () => (0, cloudbase_sdk_1.wxContextFromEnv)().OPENID ?? sdk.getCloudbaseContext?.(context)?.OPENID,
            database,
        })(event);
    }
    validate(event);
    const app = sdk.init({ env: sdk.SYMBOL_CURRENT_ENV });
    const database = app.database();
    const publicPlaces = (0, public_places_1.createCloudBasePublicPlaceStore)(database);
    const searchService = (0, cache_1.createPlaceSearchService)({
        client: (0, amap_client_1.createAmapClient)(),
        cache: (0, cache_1.createCloudBaseSearchCache)(database),
        places: publicPlaces,
    });
    const favoritesRepo = (0, repository_1.createCloudBaseFavoritesRepository)(database);
    const openid = (0, cloudbase_sdk_1.wxContextFromEnv)().OPENID ?? sdk.getCloudbaseContext?.(context)?.OPENID;
    return createRecommendHandler({
        searchClient: { search: query => searchService.searchPlaces(query) },
        routeClient: createLazyRouteTimesClient(() => (0, amap_routes_1.createAmapRoutesClient)({
            limiter: (0, rate_limiter_1.createCloudBaseRouteRateLimiter)(database),
        })),
        distanceClient: (0, amap_distance_1.createAmapDistanceClient)(),
        ...(openid ? {
            userContext: {
                async loadPersonalContext() {
                    const [favResult, eventsResult] = await Promise.all([
                        favoritesRepo.listDetailed
                            ? favoritesRepo.listDetailed(openid)
                            : favoritesRepo.list(openid).then(res => ({
                                entries: res.items.map(place => ({ place, meta: { status: 'want' } })),
                                unresolved: res.unresolved,
                            })),
                        database.collection('recommendation_events')
                            .where({ _openid: openid, action: 'dismiss' })
                            .limit(100)
                            .get()
                            .catch(() => ({ data: [] })),
                    ]);
                    const nowMs = Date.now();
                    const dismissedPoiIds = new Set();
                    for (const row of eventsResult.data) {
                        const poiId = typeof row.poiId === 'string' ? row.poiId : '';
                        const expiresAt = typeof row.expiresAt === 'string' ? Date.parse(row.expiresAt) : NaN;
                        if (poiId && (!Number.isFinite(expiresAt) || expiresAt > nowMs)) {
                            dismissedPoiIds.add(poiId);
                        }
                    }
                    return { favorites: favResult.entries, dismissedPoiIds };
                },
            },
        } : {}),
        enrichLookup: {
            async findCachedEnrichment(poiIds) {
                const result = new Map();
                const resolved = await Promise.all(poiIds.map(poiId => publicPlaces.findPublicByPoiId(poiId).catch(() => undefined)));
                for (const raw of resolved) {
                    const place = (0, public_places_1.normalizedPublicPlace)(raw);
                    if (place?.enrichment)
                        result.set(place.poiId, place.enrichment);
                }
                return result;
            },
        },
    })(event);
}
