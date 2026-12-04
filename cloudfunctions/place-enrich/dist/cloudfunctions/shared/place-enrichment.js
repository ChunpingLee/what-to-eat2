"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ENRICH_SOURCE_NOTE = exports.ENRICH_CACHE_TTL_MS = void 0;
exports.needsPlaceEnrichment = needsPlaceEnrichment;
exports.parsePlaceEnrichment = parsePlaceEnrichment;
exports.buildPlaceEnrichmentMessages = buildPlaceEnrichmentMessages;
exports.createPlaceEnricher = createPlaceEnricher;
exports.ENRICH_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1_000;
exports.ENRICH_SOURCE_NOTE = '基于公开门店特征整理';
const ENRICH_SYSTEM_PROMPT = [
    '你是餐饮公开门店特征整理助手，只输出合法 JSON，不输出多余说明。',
    '仅根据提供的餐厅公开基础信息（店名、品类、标签、商圈、人均、评分），整理合理的代表菜/品类常见点单方向、口味特征、适合用餐场景及客观一句话特点。',
    '严禁编造具体菜价、虚假评分、优惠活动或门店未体现的具体分店故事；没有依据的数组请留空 []，oneLiner 可省略。',
    'JSON 格式：',
    '{"signatureDishes":["菜名1","菜名2"],"flavorTags":["鲜香","微辣"],"sceneTags":["工作餐快吃","一人食"],"oneLiner":"一句话客观特点(不超过36字)"}',
].join('\n');
function record(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? value
        : undefined;
}
function cleanText(value, maxLength) {
    if (typeof value !== 'string')
        return undefined;
    const text = value.replace(/\s+/g, ' ').trim().slice(0, maxLength);
    return text || undefined;
}
function cleanTags(value, maxItems, maxLength) {
    if (!Array.isArray(value))
        return [];
    const seen = new Set();
    const result = [];
    for (const item of value) {
        const cleaned = cleanText(item, maxLength);
        if (!cleaned || seen.has(cleaned))
            continue;
        seen.add(cleaned);
        result.push(cleaned);
        if (result.length >= maxItems)
            break;
    }
    return result;
}
function needsPlaceEnrichment(place, nowMs = Date.now()) {
    const enrichedAt = place.enrichment?.enrichedAt;
    if (!enrichedAt)
        return true;
    const parsed = Date.parse(enrichedAt);
    if (!Number.isFinite(parsed))
        return true;
    return nowMs - parsed >= exports.ENRICH_CACHE_TTL_MS;
}
function parsePlaceEnrichment(raw, nowIso) {
    const obj = record(raw);
    if (!obj)
        return undefined;
    const signatureDishes = cleanTags(obj.signatureDishes, 5, 24);
    const flavorTags = cleanTags(obj.flavorTags, 4, 16);
    const sceneTags = cleanTags(obj.sceneTags, 4, 16);
    const oneLiner = cleanText(obj.oneLiner, 36);
    if (!signatureDishes.length && !flavorTags.length && !sceneTags.length && !oneLiner) {
        return undefined;
    }
    return {
        signatureDishes,
        flavorTags,
        sceneTags,
        ...(oneLiner ? { oneLiner } : {}),
        enrichedAt: nowIso,
        sourceNote: exports.ENRICH_SOURCE_NOTE,
    };
}
function buildPlaceEnrichmentMessages(place) {
    const facts = [
        `店名：${place.name}`,
        place.categories?.length ? `品类：${place.categories.join(' / ')}` : '',
        place.tags?.length ? `标签：${place.tags.join(' / ')}` : '',
        place.businessArea ? `商圈：${place.businessArea}` : '',
        place.averageCost !== undefined ? `参考人均：¥${place.averageCost}` : '',
        place.rating !== undefined ? `参考评分：${place.rating}` : '',
        place.openingHours ? `营业时间：${place.openingHours}` : '',
    ].filter(Boolean).join('\n');
    return [
        { role: 'system', content: ENRICH_SYSTEM_PROMPT },
        { role: 'user', content: facts },
    ];
}
function createPlaceEnricher(deps) {
    const now = deps.now ?? Date.now;
    return {
        async enrich(place) {
            const currentMs = now();
            if (!needsPlaceEnrichment(place, currentMs)) {
                return { place, updated: false };
            }
            const config = deps.getAiConfig();
            if (!config) {
                return { place, updated: false };
            }
            let quota;
            try {
                quota = await deps.consumeQuota(config.dailyBudgetLimit);
            }
            catch {
                return { place, updated: false };
            }
            if (!quota.allowed) {
                return { place, updated: false };
            }
            try {
                const client = deps.createAiClient(config);
                const raw = await client.completeJson({
                    model: config.textModel,
                    messages: buildPlaceEnrichmentMessages(place),
                    maxTokens: 350,
                });
                const enrichment = parsePlaceEnrichment(raw, new Date(currentMs).toISOString());
                if (!enrichment)
                    return { place, updated: false };
                return {
                    place: { ...place, enrichment },
                    updated: true,
                };
            }
            catch {
                return { place, updated: false };
            }
        },
    };
}
