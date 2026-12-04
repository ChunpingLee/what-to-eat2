"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FUSION_CACHE_TTL_MS = void 0;
exports.reverseGeocode = reverseGeocode;
exports.matchTencentCandidate = matchTencentCandidate;
exports.needsTencentFusion = needsTencentFusion;
exports.createTencentPoiFuser = createTencentPoiFuser;
const geo_1 = require("../../src/domain/geo");
const https_json_1 = require("./https-json");
const public_places_1 = require("./public-places");
exports.FUSION_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1_000;
const LBS_REQUEST_TIMEOUT_MS = 5_000;
const MAX_MATCH_DISTANCE_METERS = 150;
const MIN_DICE_SIMILARITY = 0.6;
function record(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? value
        : undefined;
}
function trimmed(value) {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
function validPoint(point) {
    const candidate = record(point);
    return Boolean(candidate
        && typeof candidate.latitude === 'number' && Number.isFinite(candidate.latitude)
        && candidate.latitude >= -90 && candidate.latitude <= 90
        && typeof candidate.longitude === 'number' && Number.isFinite(candidate.longitude)
        && candidate.longitude >= -180 && candidate.longitude <= 180);
}
async function fetchJsonWithTimeout(fetcher, url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LBS_REQUEST_TIMEOUT_MS);
    try {
        const response = await fetcher(url, { signal: controller.signal });
        if (!response.ok)
            return undefined;
        return await response.json();
    }
    catch {
        return undefined;
    }
    finally {
        clearTimeout(timer);
    }
}
function normalizeCityName(value) {
    const text = trimmed(value);
    if (!text)
        return undefined;
    return text;
}
/** 逆地理编码：优先腾讯位置服务（QQMAP_WEB_KEY），缺失或失败时降级高德（AMAP_WEB_KEY）。 */
async function reverseGeocode(center, deps = {}) {
    if (!validPoint(center))
        return undefined;
    const qqmapKey = deps.qqmapKey ?? process.env.QQMAP_WEB_KEY;
    const amapKey = deps.amapKey ?? process.env.AMAP_WEB_KEY;
    const fetcher = deps.fetcher ?? (0, https_json_1.createHttpsJsonFetch)();
    if (qqmapKey?.trim()) {
        const params = new URLSearchParams({
            location: `${center.latitude},${center.longitude}`,
            key: qqmapKey.trim(),
            get_poi: '0',
        });
        const body = record(await fetchJsonWithTimeout(fetcher, `https://apis.map.qq.com/ws/geocoder/v1/?${params}`));
        if (body?.status === 0) {
            const result = record(body.result);
            const adInfo = record(result?.ad_info);
            const formatted = record(result?.formatted_addresses);
            const city = normalizeCityName(adInfo?.city) ?? normalizeCityName(adInfo?.province);
            if (city) {
                const district = trimmed(adInfo?.district);
                const formattedAddress = trimmed(formatted?.recommend) ?? trimmed(result?.address);
                return {
                    city,
                    ...(district ? { district } : {}),
                    ...(formattedAddress ? { formattedAddress } : {}),
                    source: 'qqmap',
                };
            }
        }
    }
    if (amapKey?.trim()) {
        const params = new URLSearchParams({
            location: `${center.longitude},${center.latitude}`,
            key: amapKey.trim(),
            extensions: 'base',
        });
        const body = record(await fetchJsonWithTimeout(fetcher, `https://restapi.amap.com/v3/geocode/regeo?${params}`));
        if (body?.status === '1') {
            const regeocode = record(body.regeocode);
            const addressComponent = record(regeocode?.addressComponent);
            // 高德在直辖市（北京/上海/天津/重庆）下 city 常返回空数组 []，此时回落 province。
            const city = normalizeCityName(addressComponent?.city) ?? normalizeCityName(addressComponent?.province);
            if (city) {
                const district = trimmed(addressComponent?.district);
                const formattedAddress = trimmed(regeocode?.formatted_address);
                return {
                    city,
                    ...(district ? { district } : {}),
                    ...(formattedAddress ? { formattedAddress } : {}),
                    source: 'amap',
                };
            }
        }
    }
    return undefined;
}
function normalizePlaceName(name) {
    return name
        .trim()
        .toLocaleLowerCase('zh-CN')
        .replace(/[\s\-_·•,，.。!！?？:：;；/／\\|｜()（）【】「」"'`~～]/g, '');
}
function bigrams(value) {
    const grams = [];
    for (let index = 0; index < value.length - 1; index += 1) {
        grams.push(value.slice(index, index + 2));
    }
    return grams;
}
function diceSimilarity(left, right) {
    if (!left || !right)
        return 0;
    if (left === right)
        return 1;
    if (left.length < 2 || right.length < 2)
        return left === right ? 1 : 0;
    if (left.includes(right) || right.includes(left)) {
        const shorter = Math.min(left.length, right.length);
        if (shorter >= 2)
            return 0.9;
    }
    const leftCounts = new Map();
    for (const gram of bigrams(left)) {
        leftCounts.set(gram, (leftCounts.get(gram) ?? 0) + 1);
    }
    let matches = 0;
    const rightGrams = bigrams(right);
    for (const gram of rightGrams) {
        const remaining = leftCounts.get(gram) ?? 0;
        if (remaining > 0) {
            matches += 1;
            leftCounts.set(gram, remaining - 1);
        }
    }
    return (2 * matches) / (left.length - 1 + rightGrams.length);
}
function matchTencentCandidate(place, candidates) {
    const targetName = normalizePlaceName(place.name);
    if (!targetName)
        return undefined;
    const scored = candidates.flatMap(candidate => {
        const distance = (0, geo_1.distanceMeters)(place.location, candidate.location);
        if (distance > MAX_MATCH_DISTANCE_METERS)
            return [];
        const candidateName = normalizePlaceName(candidate.title);
        const similarity = diceSimilarity(targetName, candidateName);
        if (similarity < MIN_DICE_SIMILARITY)
            return [];
        return [{ candidate, similarity, distance }];
    });
    scored.sort((a, b) => b.similarity - a.similarity || a.distance - b.distance);
    return scored[0]?.candidate;
}
function needsTencentFusion(place, nowMs = Date.now()) {
    if (place.fusedAt) {
        const parsed = Date.parse(place.fusedAt);
        if (Number.isFinite(parsed) && nowMs - parsed < exports.FUSION_CACHE_TTL_MS)
            return false;
    }
    return !place.openingHours || !place.phone || !place.address || !place.categories?.length;
}
function extractOpeningHours(value) {
    const direct = trimmed(value);
    if (direct)
        return direct;
    const obj = record(value);
    if (!obj)
        return undefined;
    return trimmed(obj.text) ?? trimmed(obj.desc) ?? trimmed(obj.detail);
}
function mapTencentCandidate(value) {
    const item = record(value);
    const id = trimmed(item?.id);
    const title = trimmed(item?.title);
    const loc = record(item?.location);
    const latitude = typeof loc?.lat === 'number' && Number.isFinite(loc.lat) ? loc.lat : undefined;
    const longitude = typeof loc?.lng === 'number' && Number.isFinite(loc.lng) ? loc.lng : undefined;
    if (!id || !title || latitude === undefined || longitude === undefined)
        return undefined;
    return {
        id,
        title,
        location: { latitude, longitude },
        ...(trimmed(item?.address) ? { address: trimmed(item?.address) } : {}),
        ...(trimmed(item?.tel) ? { tel: trimmed(item?.tel) } : {}),
        ...(trimmed(item?.category) ? { category: trimmed(item?.category) } : {}),
        ...(extractOpeningHours(item?.opening_hours) ? { openingHours: extractOpeningHours(item?.opening_hours) } : {}),
    };
}
function createTencentPoiFuser({ key = process.env.QQMAP_WEB_KEY, fetcher = (0, https_json_1.createHttpsJsonFetch)(), now = Date.now, } = {}) {
    const apiKey = key?.trim();
    return {
        async fuse(place) {
            if (!apiKey || !needsTencentFusion(place, now()))
                return place;
            const params = new URLSearchParams({
                keyword: place.name.trim(),
                boundary: `nearby(${place.location.latitude},${place.location.longitude},${MAX_MATCH_DISTANCE_METERS},0)`,
                page_size: '5',
                key: apiKey,
            });
            const body = record(await fetchJsonWithTimeout(fetcher, `https://apis.map.qq.com/ws/place/v1/search?${params}`));
            if (body?.status !== 0 || !Array.isArray(body.data))
                return place;
            const candidates = body.data.flatMap(raw => {
                const mapped = mapTencentCandidate(raw);
                return mapped ? [mapped] : [];
            });
            const matched = matchTencentCandidate(place, candidates);
            if (!matched)
                return place;
            const categories = matched.category
                ?.split(':')
                .map(part => part.trim())
                .filter(Boolean);
            const fusedAt = new Date(now()).toISOString();
            return (0, public_places_1.mergePublicPlace)(place, {
                ...(matched.address ? { address: matched.address } : {}),
                ...(matched.tel ? { phone: matched.tel } : {}),
                ...(matched.openingHours ? { openingHours: matched.openingHours } : {}),
                ...(categories && categories.length > 0 ? { categories } : {}),
                tencentPoiId: matched.id,
                fusedAt,
            });
        },
    };
}
