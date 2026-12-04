"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseDailyBudgetLimit = parseDailyBudgetLimit;
exports.quotaDateKey = quotaDateKey;
exports.consumeDailyQuota = consumeDailyQuota;
const CHINA_OFFSET_MS = 8 * 60 * 60 * 1_000;
function parseDailyBudgetLimit(value, fallback = 200) {
    if (value === undefined || !value.trim())
        return fallback;
    const parsed = Number(value.trim());
    if (!Number.isInteger(parsed) || parsed < 0)
        return fallback;
    return parsed;
}
function quotaDateKey(nowMs) {
    return new Date(nowMs + CHINA_OFFSET_MS).toISOString().slice(0, 10);
}
function readQuotaCount(data) {
    const first = Array.isArray(data) ? data[0] : data;
    if (typeof first !== 'object' || first === null || Array.isArray(first))
        return 0;
    const record = first;
    const candidate = typeof record.data === 'object' && record.data !== null && !Array.isArray(record.data)
        ? record.data
        : record;
    return typeof candidate.count === 'number' && Number.isInteger(candidate.count) && candidate.count >= 0
        ? candidate.count
        : 0;
}
async function consumeDailyQuota(database, service, limit, now = Date.now) {
    if (!Number.isInteger(limit) || limit <= 0) {
        return { allowed: false, count: 0, limit: Math.max(0, limit) };
    }
    const currentTime = now();
    const dateKey = quotaDateKey(currentTime);
    const docId = `${service}_${dateKey}`;
    return database.runTransaction(async (transaction) => {
        const docRef = transaction.collection('service_quotas').doc(docId);
        const currentCount = readQuotaCount((await docRef.get()).data);
        if (currentCount >= limit) {
            return { allowed: false, count: currentCount, limit };
        }
        const nextCount = currentCount + 1;
        await docRef.set({
            service,
            date: dateKey,
            count: nextCount,
            updatedAt: new Date(currentTime).toISOString(),
        });
        return { allowed: true, count: nextCount, limit };
    });
}
