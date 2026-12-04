"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createPlaceEnrichHandler = createPlaceEnrichHandler;
exports.main = main;
const ai_client_1 = require("../shared/ai-client");
const cloudbase_sdk_1 = require("../shared/cloudbase-sdk");
const place_enrichment_1 = require("../shared/place-enrichment");
const public_places_1 = require("../shared/public-places");
const service_quota_1 = require("../shared/service-quota");
const MAX_ENRICH_BATCH = 3;
function requestedPoiIds(event) {
    const rawIds = [];
    if (typeof event?.poiId === 'string')
        rawIds.push(event.poiId);
    if (Array.isArray(event?.poiIds))
        rawIds.push(...event.poiIds);
    const seen = new Set();
    const result = [];
    for (const value of rawIds) {
        if (typeof value !== 'string')
            continue;
        const trimmed = value.trim();
        if (!trimmed || seen.has(trimmed))
            continue;
        seen.add(trimmed);
        result.push(trimmed);
        if (result.length >= MAX_ENRICH_BATCH)
            break;
    }
    return result;
}
function safeErrorCode(error) {
    if (typeof error === 'object' && error !== null && typeof error.code === 'string') {
        const code = error.code.trim();
        if (code)
            return code.slice(0, 64);
    }
    if (error instanceof Error && error.name)
        return error.name.slice(0, 64);
    return 'UNKNOWN';
}
function createPlaceEnrichHandler(deps) {
    const now = deps.now ?? Date.now;
    return async (event) => {
        const poiIds = requestedPoiIds(event);
        if (poiIds.length === 0)
            return { places: [] };
        const foundPlaces = (await Promise.all(poiIds.map(async (poiId) => {
            const found = (0, public_places_1.normalizedPublicPlace)(await deps.places.findPublicByPoiId(poiId));
            if (!found) {
                console.warn({ event: 'PLACE_ENRICH_NOT_FOUND', poiId });
                return undefined;
            }
            return found;
        }))).filter((place) => place !== undefined);
        if (foundPlaces.length === 0)
            return { places: [] };
        const outcomes = deps.enricher.enrichMany
            ? await deps.enricher.enrichMany(foundPlaces)
            : await Promise.all(foundPlaces.map(place => deps.enricher.enrich(place)));
        const resolved = [];
        const toPersist = [];
        for (const outcome of outcomes) {
            resolved.push(outcome.place);
            if (outcome.updated)
                toPersist.push(outcome.place);
        }
        if (toPersist.length > 0) {
            await deps.places.upsertMany(toPersist, new Date(now()).toISOString()).catch(error => {
                console.error({
                    event: 'PLACE_ENRICH_PERSIST_FAILED',
                    count: toPersist.length,
                    errorCode: safeErrorCode(error),
                });
            });
        }
        return { places: resolved };
    };
}
function main(event, _context, injected) {
    const sdk = (0, cloudbase_sdk_1.selectCloudBaseSdk)(injected);
    const database = sdk.init({ env: sdk.SYMBOL_CURRENT_ENV }).database();
    const places = (0, public_places_1.createCloudBasePublicPlaceStore)(database);
    let quotaChain = Promise.resolve();
    const enricher = (0, place_enrichment_1.createPlaceEnricher)({
        getAiConfig: () => (0, ai_client_1.resolveAiConfig)(),
        consumeQuota: limit => {
            const run = quotaChain.then(() => (0, service_quota_1.consumeDailyQuota)(database, 'place_enrich', limit));
            quotaChain = run.catch(() => undefined);
            return run;
        },
        createAiClient: config => (0, ai_client_1.createOpenAiCompatibleClient)({ config, timeoutMs: 15_000 }),
    });
    return createPlaceEnrichHandler({ places, enricher })(event);
}
