"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseShareText = parseShareText;
exports.parseImportEntries = parseImportEntries;
const url_policy_1 = require("./url-policy");
const URL_CANDIDATE = /(?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+(?:\/[^\s"'<>【】「」（）`，。；、！？]*)?/g;
const BRACKETED_NAME = /[【「]([^】」]{2,40})[】」]/g;
const AMAP_LINK = /(?:surl|uri)\.amap\.com\//;
const LOOKS_LIKE_URL_OR_NUMBER = /https?:\/\/|[\w-]+\.[\w-]+\/|^[¥￥★☆\d]/;
const INLINE_DISH_MARKER = /(?:必点|推荐菜|招牌菜|招牌|点单)[:：]\s*(.+)$/;
const ONLY_DISH_LINE = /^(?:[-•·*📍\s]*)?(?:必点|推荐菜|招牌菜|招牌|点单)[:：]\s*(.+)$/;
const LINE_PREFIX = /^(?:\d{1,2}\s*[.、)）]\s*|[•·\-*📍🍽️🔥🌟✅👉]+\s*|(?:店名|餐厅|商家|店铺|推荐(?:餐厅|好店)?|收藏)[:：]\s*)+/;
const NOISE_LINE = /^(?:https?:\/\/|[\w-]+\.[\w-]+\/|[¥￥$]\s*\d+|★+|☆+|\d+(?:\.\d+)?分?$|人均\s*[¥￥]?\d+|[0-9.\s]+(?:km|m|公里|米)|.*(?:路|街|道|巷|弄|号|楼|室|商圈)$)/i;
const HEADER_PROMPT_LINE = /(?:推荐(?:这几家|以下|清单|好店)?|收藏清单|探店清单|种草清单|待吃清单|想吃清单|今日推荐|私藏餐厅)[:：]?$/;
const DISH_SPLIT = /[\s,，、/|｜·•;；]+/;
const MAX_IMPORT_ENTRIES = 8;
const MAX_DISHES_PER_ENTRY = 6;
/**
 * Meituan/Dianping shop pages are login-walled or spider-verified against server-side fetches,
 * but their share messages embed the shop name in brackets: 【店名】推荐语 http://dpurl.cn/xxx.
 * This extracts both parts from a pasted share message; the URL is normalized to https.
 */
function parseShareText(input) {
    const text = input.trim();
    if (!text)
        return undefined;
    let url;
    for (const candidate of text.match(URL_CANDIDATE) ?? []) {
        const trimmed = candidate.replace(/[).,;：；、！？]+$/, '');
        const normalized = trimmed.startsWith('http://')
            ? `https://${trimmed.slice('http://'.length)}`
            : trimmed.startsWith('https://') ? trimmed : `https://${trimmed}`;
        try {
            (0, url_policy_1.platformForUrl)(normalized);
            url = normalized;
            break;
        }
        catch { /* not a supported platform host; try the next candidate */ }
    }
    let name;
    for (const match of text.matchAll(BRACKETED_NAME)) {
        const candidate = match[1].trim();
        if (candidate && !/https?:\/\/|[\w-]+\.[\w-]+\//.test(candidate)) {
            name = candidate;
            break;
        }
    }
    // AMap share messages put the shop name on the first line without brackets:
    // "店名(分店)\n¥62/人·烤肉\n地址\nhttps://surl.amap.com/xxx".
    if (!name && AMAP_LINK.test(text)) {
        name = text.split('\n')
            .map(line => line.trim())
            .find(line => line.length >= 2 && line.length <= 40 && !LOOKS_LIKE_URL_OR_NUMBER.test(line));
    }
    if (!url && !name)
        return undefined;
    return { ...(url ? { url } : {}), ...(name ? { name } : {}) };
}
function splitDishes(raw) {
    const seen = new Set();
    const dishes = [];
    for (const part of raw.split(DISH_SPLIT)) {
        const clean = part.replace(/^[【「(（"']+|[】」)）"'。！!？?,，；;]+$/g, '').trim().slice(0, 24);
        if (clean.length < 2 || seen.has(clean))
            continue;
        if (/https?:\/\/|^\d+$/.test(clean))
            continue;
        seen.add(clean);
        dishes.push(clean);
        if (dishes.length >= MAX_DISHES_PER_ENTRY)
            break;
    }
    return dishes;
}
function cleanCandidateName(raw) {
    const withoutUrls = raw.replace(URL_CANDIDATE, ' ').replace(/\s+/g, ' ').trim();
    const withoutPrefix = withoutUrls.replace(LINE_PREFIX, '').trim();
    return withoutPrefix.replace(/[，,、；;：:\s]+$/, '').trim();
}
function isUsableShopName(name) {
    if (name.length < 2 || name.length > 40)
        return false;
    if (/[：:]$/.test(name))
        return false;
    if (NOISE_LINE.test(name))
        return false;
    if (HEADER_PROMPT_LINE.test(name))
        return false;
    if (/^\d{1,2}:\d{2}(?:\s*-\s*\d{1,2}:\d{2})?$/.test(name))
        return false;
    return true;
}
function collectBracketNames(text) {
    const result = [];
    for (const match of text.matchAll(BRACKETED_NAME)) {
        const candidate = match[1].trim();
        if (!candidate || /https?:\/\/|[\w-]+\.[\w-]+\//.test(candidate))
            continue;
        result.push(candidate);
    }
    return result;
}
function mergeEntry(entries, byKey, incoming) {
    const key = incoming.name.toLocaleLowerCase('zh-CN');
    const existing = byKey.get(key);
    if (existing) {
        for (const dish of incoming.recommendedDishes) {
            if (!existing.recommendedDishes.includes(dish) && existing.recommendedDishes.length < MAX_DISHES_PER_ENTRY) {
                existing.recommendedDishes.push(dish);
            }
        }
        if (!existing.url && incoming.url)
            existing.url = incoming.url;
        return;
    }
    if (entries.length >= MAX_IMPORT_ENTRIES)
        return;
    const normalized = {
        name: incoming.name,
        recommendedDishes: [...incoming.recommendedDishes].slice(0, MAX_DISHES_PER_ENTRY),
        ...(incoming.url ? { url: incoming.url } : {}),
    };
    byKey.set(key, normalized);
    entries.push(normalized);
}
/**
 * 纯规则解析任意文案/清单中的多家餐厅与必点菜（零大模型）：
 * 1) 支持大众点评/美团/高德单店分享卡（含附加 必点：... 行）；
 * 2) 支持多行序号/项目符号清单与多个 【店名】/「店名」批量解析；
 * 3) 支持直接输入纯店名或「店名 必点：菜1 菜2」。
 */
function parseImportEntries(input) {
    const text = input.trim();
    if (!text)
        return [];
    const entries = [];
    const byKey = new Map();
    const share = parseShareText(text);
    const allBrackets = collectBracketNames(text);
    const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    // 单条点评/美团/高德分享卡（含 URL 且不超过 1 个【】店名且非多店编号清单）：避免把分享卡的地址/商圈行误判为第 2 家店。
    const hasMultipleListItems = lines.filter(line => /^\d{1,2}\s*[.、)）]/.test(line)).length >= 2;
    if (share?.url && allBrackets.length <= 1 && !hasMultipleListItems) {
        if (share.name) {
            const dishes = [];
            for (const line of lines) {
                const dishMatch = line.match(INLINE_DISH_MARKER);
                if (dishMatch)
                    dishes.push(...splitDishes(dishMatch[1]));
            }
            mergeEntry(entries, byKey, { name: share.name, recommendedDishes: dishes, url: share.url });
        }
        return entries;
    }
    let lastEntry;
    for (const line of lines) {
        const onlyDish = line.match(ONLY_DISH_LINE);
        if (onlyDish) {
            const dishes = splitDishes(onlyDish[1]);
            if (lastEntry) {
                for (const dish of dishes) {
                    if (!lastEntry.recommendedDishes.includes(dish) && lastEntry.recommendedDishes.length < MAX_DISHES_PER_ENTRY) {
                        lastEntry.recommendedDishes.push(dish);
                    }
                }
            }
            continue;
        }
        const dishMatch = line.match(INLINE_DISH_MARKER);
        const dishes = dishMatch ? splitDishes(dishMatch[1]) : [];
        const beforeDishes = dishMatch ? line.slice(0, dishMatch.index).trim() : line;
        const lineBrackets = collectBracketNames(beforeDishes);
        if (lineBrackets.length > 0) {
            for (const bracketName of lineBrackets) {
                if (!isUsableShopName(bracketName))
                    continue;
                mergeEntry(entries, byKey, { name: bracketName, recommendedDishes: dishes });
                lastEntry = byKey.get(bracketName.toLocaleLowerCase('zh-CN'));
            }
            continue;
        }
        const cleaned = cleanCandidateName(beforeDishes);
        if (isUsableShopName(cleaned)) {
            mergeEntry(entries, byKey, { name: cleaned, recommendedDishes: dishes });
            lastEntry = byKey.get(cleaned.toLocaleLowerCase('zh-CN'));
        }
        else if (dishes.length > 0 && lastEntry) {
            for (const dish of dishes) {
                if (!lastEntry.recommendedDishes.includes(dish) && lastEntry.recommendedDishes.length < MAX_DISHES_PER_ENTRY) {
                    lastEntry.recommendedDishes.push(dish);
                }
            }
        }
    }
    return entries;
}
