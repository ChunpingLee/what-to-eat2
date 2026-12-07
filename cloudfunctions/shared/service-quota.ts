export type QuotaServiceName = 'ai_import' | 'place_enrich' | 'ocr_import'

export interface QuotaConsumeResult {
  allowed: boolean
  count: number
  limit: number
}

interface QuotaDocument {
  service?: unknown
  date?: unknown
  count?: unknown
  updatedAt?: unknown
}

interface QuotaTransaction {
  collection(name: 'service_quotas'): {
    doc(id: string): {
      get(): Promise<{ data: unknown }>
      set(body: Record<string, unknown>): Promise<unknown>
    }
  }
}

export interface CloudBaseQuotaDatabase {
  runTransaction<T>(callback: (transaction: QuotaTransaction) => Promise<T>): Promise<T>
}

const CHINA_OFFSET_MS = 8 * 60 * 60 * 1_000

export function parseDailyBudgetLimit(value: string | undefined, fallback = 200): number {
  if (value === undefined || !value.trim()) return fallback
  const parsed = Number(value.trim())
  if (!Number.isInteger(parsed) || parsed < 0) return fallback
  return parsed
}

export function quotaDateKey(nowMs: number): string {
  return new Date(nowMs + CHINA_OFFSET_MS).toISOString().slice(0, 10)
}

function readQuotaCount(data: unknown): number {
  const first = Array.isArray(data) ? data[0] : data
  if (typeof first !== 'object' || first === null || Array.isArray(first)) return 0
  const record = first as QuotaDocument & { data?: unknown }
  const candidate = typeof record.data === 'object' && record.data !== null && !Array.isArray(record.data)
    ? record.data as QuotaDocument
    : record
  return typeof candidate.count === 'number' && Number.isInteger(candidate.count) && candidate.count >= 0
    ? candidate.count
    : 0
}

export async function consumeDailyQuota(
  database: CloudBaseQuotaDatabase,
  service: QuotaServiceName,
  limit: number,
  now: () => number = Date.now,
): Promise<QuotaConsumeResult> {
  if (!Number.isInteger(limit) || limit <= 0) {
    return { allowed: false, count: 0, limit: Math.max(0, limit) }
  }
  const currentTime = now()
  const dateKey = quotaDateKey(currentTime)
  const docId = `${service}_${dateKey}`
  return database.runTransaction(async transaction => {
    const docRef = transaction.collection('service_quotas').doc(docId)
    const currentCount = readQuotaCount((await docRef.get()).data)
    if (currentCount >= limit) {
      return { allowed: false, count: currentCount, limit }
    }
    const nextCount = currentCount + 1
    await docRef.set({
      service,
      date: dateKey,
      count: nextCount,
      updatedAt: new Date(currentTime).toISOString(),
    })
    return { allowed: true, count: nextCount, limit }
  })
}
