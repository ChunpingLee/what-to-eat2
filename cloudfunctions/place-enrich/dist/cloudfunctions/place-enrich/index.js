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
function createPlaceEnrichHandler(deps) {
    const now = deps.now ?? Date.now;
    return async (event) => {
        const poiIds = requestedPoiIds(event);
        if (poiIds.length === 0)
            return { places: [] };
        const resolved = [];
        const toPersist = [];
        for (const poiId of poiIds) {
            const found = (0, public_places_1.normalizedPublicPlace)(await deps.places.findPublicByPoiId(poiId));
            if (!found)
                continue;
            const outcome = await deps.enricher.enrich(found);
            resolved.push(outcome.place);
            if (outcome.updated)
                toPersist.push(outcome.place);
        }
        if (toPersist.length > 0) {
            await deps.places.upsertMany(toPersist, new Date(now()).toISOString()).catch(() => undefined);
        }
        return { places: resolved };
    };
}
function main(event, _context, injected) {
    const sdk = (0, cloudbase_sdk_1.selectCloudBaseSdk)(injected);
    const database = sdk.init({ env: sdk.SYMBOL_CURRENT_ENV }).database();
    const places = (0, public_places_1.createCloudBasePublicPlaceStore)(database);
    const enricher = (0, place_enrichment_1.createPlaceEnricher)({
        getAiConfig: () => (0, ai_client_1.resolveAiConfig)(),
        consumeQuota: limit => (0, service_quota_1.consumeDailyQuota)(database, 'place_enrich', limit),
        createAiClient: config => (0, ai_client_1.createOpenAiCompatibleClient)({ config, timeoutMs: 8_000 }),
    });
    return createPlaceEnrichHandler({ places, enricher })(event);
}
