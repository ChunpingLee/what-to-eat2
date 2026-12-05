"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PublicPlacePersistenceError = void 0;
exports.publicPlaceDocumentId = publicPlaceDocumentId;
exports.normalizePhotoUrl = normalizePhotoUrl;
exports.normalizedPlaceEnrichment = normalizedPlaceEnrichment;
exports.normalizedPublicPlace = normalizedPublicPlace;
exports.mergePublicPlace = mergePublicPlace;
exports.publicPlaceFromDocumentData = publicPlaceFromDocumentData;
exports.createCloudBasePublicPlaceStore = createCloudBasePublicPlaceStore;
const node_crypto_1 = require("node:crypto");
class PublicPlacePersistenceError extends Error {
    failedCount;
    code = 'PUBLIC_PLACE_PERSIST_FAILED';
    constructor(failedCount) {
        super('PUBLIC_PLACE_PERSIST_FAILED');
        this.failedCount = failedCount;
        this.name = 'PublicPlacePersistenceError';
    }
}
exports.PublicPlacePersistenceError = PublicPlacePersistenceError;
function publicPlaceDocumentId(poiId) {
    return (0, node_crypto_1.createHash)('sha256').update(poiId).digest('hex');
}
function text(value) {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
function number(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
function textArray(value) {
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : undefined;
}
function normalizePhotoUrl(url) {
    const clean = url.trim();
    return clean ? clean.replace(/^http:\/\//i, 'https://') : '';
}
function cleanTagList(value) {
    if (!Array.isArray(value))
        return undefined;
    const seen = new Set();
    const result = [];
    for (const item of value) {
        if (typeof item !== 'string')
            continue;
        for (const part of item.split(/[;,，、|]+/)) {
            const clean = part.trim();
            if (!clean || seen.has(clean))
                continue;
            seen.add(clean);
            result.push(clean);
        }
    }
    return result.length > 0 ? result : undefined;
}
function photoItemArray(value) {
    if (!Array.isArray(value))
        return undefined;
    const seen = new Set();
    const result = [];
    let hasTitle = false;
    for (const raw of value) {
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
            continue;
        const item = raw;
        const rawUrl = typeof item.url === 'string' ? normalizePhotoUrl(item.url) : '';
        if (!rawUrl || seen.has(rawUrl))
            continue;
        seen.add(rawUrl);
        const title = text(item.title)?.slice(0, 40);
        if (title)
            hasTitle = true;
        result.push(title ? { url: rawUrl, title } : { url: rawUrl });
        if (result.length >= 10)
            break;
    }
    return result.length > 0 && hasTitle ? result : undefined;
}
function photoArray(value) {
    if (!Array.isArray(value))
        return undefined;
    const seen = new Set();
    const result = [];
    for (const item of value) {
        if (typeof item !== 'string')
            continue;
        const normalized = normalizePhotoUrl(item);
        if (!normalized || seen.has(normalized))
            continue;
        seen.add(normalized);
        result.push(normalized);
    }
    return result.length > 0 ? result : undefined;
}
function cleanLimitedTags(value, maxItems, maxLength) {
    if (!Array.isArray(value))
        return [];
    const seen = new Set();
    const result = [];
    for (const item of value) {
        if (typeof item !== 'string')
            continue;
        const trimmed = item.replace(/\s+/g, ' ').trim().slice(0, maxLength);
        if (!trimmed || seen.has(trimmed))
            continue;
        seen.add(trimmed);
        result.push(trimmed);
        if (result.length >= maxItems)
            break;
    }
    return result;
}
function normalizedPlaceEnrichment(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return undefined;
    const record = value;
    const enrichedAt = text(record.enrichedAt);
    if (!enrichedAt)
        return undefined;
    const signatureDishes = cleanLimitedTags(record.signatureDishes, 5, 24);
    const flavorTags = cleanLimitedTags(record.flavorTags, 4, 16);
    const sceneTags = cleanLimitedTags(record.sceneTags, 4, 16);
    const rawOneLiner = text(record.oneLiner);
    const oneLiner = rawOneLiner ? rawOneLiner.slice(0, 36) : undefined;
    const sourceNote = text(record.sourceNote);
    if (!signatureDishes.length && !flavorTags.length && !sceneTags.length && !oneLiner) {
        return undefined;
    }
    return {
        signatureDishes,
        flavorTags,
        sceneTags,
        ...(oneLiner ? { oneLiner } : {}),
        enrichedAt,
        ...(sourceNote ? { sourceNote } : {}),
    };
}
function normalizedPublicPlace(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return undefined;
    const record = value;
    const poiId = text(record.poiId);
    const name = text(record.name);
    const location = record.location;
    if (!poiId || !name || typeof location !== 'object' || location === null || Array.isArray(location))
        return undefined;
    const point = location;
    const latitude = number(point.latitude);
    const longitude = number(point.longitude);
    if (latitude === undefined || longitude === undefined)
        return undefined;
    const address = text(record.address);
    const district = text(record.district);
    const businessArea = text(record.businessArea);
    const alias = text(record.alias);
    const floor = text(record.floor);
    const categories = textArray(record.categories);
    const rating = number(record.rating);
    const averageCost = number(record.averageCost);
    const tags = cleanTagList(record.tags);
    const highlightTags = cleanTagList(record.highlightTags);
    const photos = photoArray(record.photos);
    const photoItems = photoItemArray(record.photoItems);
    const businessStatus = text(record.businessStatus);
    const openingHours = text(record.openingHours);
    const weeklyOpeningHours = text(record.weeklyOpeningHours);
    const phone = text(record.phone);
    const tencentPoiId = text(record.tencentPoiId);
    const fusedAt = text(record.fusedAt);
    const detailRefreshedAt = text(record.detailRefreshedAt);
    const enrichment = normalizedPlaceEnrichment(record.enrichment);
    return {
        poiId, name, location: { latitude, longitude },
        ...(address ? { address } : {}),
        ...(district ? { district } : {}),
        ...(businessArea ? { businessArea } : {}),
        ...(alias ? { alias } : {}),
        ...(floor ? { floor } : {}),
        ...(categories ? { categories } : {}),
        ...(rating === undefined ? {} : { rating }),
        ...(averageCost === undefined ? {} : { averageCost }),
        ...(tags ? { tags } : {}),
        ...(highlightTags ? { highlightTags } : {}),
        ...(photos ? { photos } : {}),
        ...(photoItems ? { photoItems } : {}),
        ...(businessStatus ? { businessStatus } : {}),
        ...(openingHours ? { openingHours } : {}),
        ...(weeklyOpeningHours ? { weeklyOpeningHours } : {}),
        ...(phone ? { phone } : {}),
        ...(tencentPoiId ? { tencentPoiId } : {}),
        ...(fusedAt ? { fusedAt } : {}),
        ...(detailRefreshedAt ? { detailRefreshedAt } : {}),
        ...(enrichment ? { enrichment } : {}),
    };
}
/** 仅补全 base 缺失的公开字段，同时记录融合时间戳、富化结果与关联 ID。 */
function mergePublicPlace(base, patch) {
    const mergedPhotos = base.photos && base.photos.length > 0 ? base.photos : patch.photos;
    const mergedPhotoItems = base.photoItems && base.photoItems.length > 0 ? base.photoItems : patch.photoItems;
    const mergedCategories = base.categories && base.categories.length > 0 ? base.categories : patch.categories;
    const mergedTags = base.tags && base.tags.length > 0 ? base.tags : patch.tags;
    const mergedHighlightTags = base.highlightTags && base.highlightTags.length > 0 ? base.highlightTags : patch.highlightTags;
    const enrichment = patch.enrichment ?? base.enrichment;
    return {
        ...base,
        ...(!base.address && patch.address ? { address: patch.address } : {}),
        ...(!base.district && patch.district ? { district: patch.district } : {}),
        ...(!base.businessArea && patch.businessArea ? { businessArea: patch.businessArea } : {}),
        ...(!base.alias && patch.alias ? { alias: patch.alias } : {}),
        ...(!base.floor && patch.floor ? { floor: patch.floor } : {}),
        ...(mergedCategories && mergedCategories.length > 0 ? { categories: mergedCategories } : {}),
        ...(base.rating === undefined && patch.rating !== undefined ? { rating: patch.rating } : {}),
        ...(base.averageCost === undefined && patch.averageCost !== undefined ? { averageCost: patch.averageCost } : {}),
        ...(mergedTags && mergedTags.length > 0 ? { tags: mergedTags } : {}),
        ...(mergedHighlightTags && mergedHighlightTags.length > 0 ? { highlightTags: mergedHighlightTags } : {}),
        ...(mergedPhotos && mergedPhotos.length > 0 ? { photos: mergedPhotos } : {}),
        ...(mergedPhotoItems && mergedPhotoItems.length > 0 ? { photoItems: mergedPhotoItems } : {}),
        ...(!base.businessStatus && patch.businessStatus ? { businessStatus: patch.businessStatus } : {}),
        ...(!base.openingHours && patch.openingHours ? { openingHours: patch.openingHours } : {}),
        ...(!base.weeklyOpeningHours && patch.weeklyOpeningHours ? { weeklyOpeningHours: patch.weeklyOpeningHours } : {}),
        ...(!base.phone && patch.phone ? { phone: patch.phone } : {}),
        ...(patch.tencentPoiId ?? base.tencentPoiId ? { tencentPoiId: patch.tencentPoiId ?? base.tencentPoiId } : {}),
        ...(patch.fusedAt ?? base.fusedAt ? { fusedAt: patch.fusedAt ?? base.fusedAt } : {}),
        ...(patch.detailRefreshedAt ?? base.detailRefreshedAt
            ? { detailRefreshedAt: patch.detailRefreshedAt ?? base.detailRefreshedAt }
            : {}),
        ...(enrichment ? { enrichment } : {}),
    };
}
function publicPlaceFromDocumentData(data) {
    const first = Array.isArray(data) ? data[0] : data;
    const direct = normalizedPublicPlace(first);
    if (direct)
        return direct;
    if (typeof first !== 'object' || first === null || Array.isArray(first))
        return undefined;
    return normalizedPublicPlace(first.data);
}
function createCloudBasePublicPlaceStore(database) {
    const places = database.collection('places');
    return {
        async upsertMany(items, sourceUpdatedAt) {
            const results = await Promise.allSettled(items.map(async (item) => {
                const place = normalizedPublicPlace(item);
                if (!place)
                    throw new Error('INVALID_PUBLIC_PLACE');
                const docRef = places.doc(publicPlaceDocumentId(place.poiId));
                let existing;
                try {
                    existing = publicPlaceFromDocumentData((await docRef.get()).data);
                }
                catch {
                    // Best-effort read so mock or transient read failures never block upsert.
                }
                const merged = existing ? mergePublicPlace(place, {
                    ...(existing.district ? { district: existing.district } : {}),
                    ...(existing.alias ? { alias: existing.alias } : {}),
                    ...(existing.floor ? { floor: existing.floor } : {}),
                    ...(existing.tags?.length ? { tags: existing.tags } : {}),
                    ...(existing.highlightTags?.length ? { highlightTags: existing.highlightTags } : {}),
                    ...(existing.photos?.length ? { photos: existing.photos } : {}),
                    ...(existing.photoItems?.length ? { photoItems: existing.photoItems } : {}),
                    ...(existing.openingHours ? { openingHours: existing.openingHours } : {}),
                    ...(existing.weeklyOpeningHours ? { weeklyOpeningHours: existing.weeklyOpeningHours } : {}),
                    ...(existing.phone ? { phone: existing.phone } : {}),
                    ...(existing.tencentPoiId ? { tencentPoiId: existing.tencentPoiId } : {}),
                    ...(existing.fusedAt ? { fusedAt: existing.fusedAt } : {}),
                    ...(existing.detailRefreshedAt ? { detailRefreshedAt: existing.detailRefreshedAt } : {}),
                    ...(existing.enrichment && !place.enrichment ? { enrichment: existing.enrichment } : {}),
                }) : place;
                await docRef.set({ ...merged, sourceUpdatedAt });
            }));
            const failedCount = results.filter(result => result.status === 'rejected').length;
            if (failedCount)
                throw new PublicPlacePersistenceError(failedCount);
        },
        async findPublicByPoiId(poiId) {
            try {
                const direct = await places.doc(publicPlaceDocumentId(poiId)).get();
                const place = publicPlaceFromDocumentData(direct.data);
                if (place)
                    return place;
            }
            catch {
                // Compatibility fallback supports records created before deterministic IDs.
            }
            const legacy = await places.where({ poiId }).limit(1).get();
            return publicPlaceFromDocumentData(legacy.data);
        },
    };
}
