import type { FavoriteFilter } from '../shared/favorites'
import type { HomeCounts, HomeFavorite } from '../pages/home/controller'

export const HOME_SNAPSHOT_STORAGE_KEY = 'zui_xiang_chi_sha_home_snapshot_v1'
export const HOME_SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000

/** 仅缓存非敏感展示快照与统计计数，绝不保存定位经纬度。 */
export interface HomeSnapshot {
  version: 1
  savedAt: number
  radiusMeters: number
  statusFilter: FavoriteFilter
  items: HomeFavorite[]
  counts: HomeCounts
}

export interface KeyValueStorage {
  getStorageSync(key: string): unknown
  setStorageSync(key: string, data: unknown): void
  removeStorageSync(key: string): void
}

const VALID_FILTERS = new Set<FavoriteFilter>(['all', 'want', 'visited', 'love', 'avoid'])

function resolveStorage(custom?: KeyValueStorage): KeyValueStorage | undefined {
  if (custom) return custom
  if (typeof wx !== 'undefined' && typeof wx.getStorageSync === 'function') return wx
  return undefined
}

function isValidCounts(value: unknown): value is HomeCounts {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return ['all', 'want', 'visited', 'love', 'avoid'].every(
    key => typeof record[key] === 'number' && Number.isFinite(record[key]),
  )
}

function isValidHomeFavorite(value: unknown): value is HomeFavorite {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  if (typeof item.poiId !== 'string' || !item.poiId) return false
  if (typeof item.detailPath !== 'string' || !item.detailPath) return false
  if (!item.place || typeof item.place !== 'object') return false
  const place = item.place as Record<string, unknown>
  return typeof place.name === 'string' && place.name.length > 0
}

function safeRemove(storage: KeyValueStorage): void {
  try {
    storage.removeStorageSync(HOME_SNAPSHOT_STORAGE_KEY)
  } catch {
    // 忽略本地清理异常，避免影响主流程。
  }
}

/** 读取未过期且结构合法的首页展示快照；过期或损坏时自动清理。 */
export function readHomeSnapshot(
  storage?: KeyValueStorage,
  now = Date.now(),
): HomeSnapshot | undefined {
  const store = resolveStorage(storage)
  if (!store) return undefined
  let raw: unknown
  try {
    raw = store.getStorageSync(HOME_SNAPSHOT_STORAGE_KEY)
  } catch {
    return undefined
  }
  if (!raw || typeof raw !== 'object') return undefined
  const record = raw as Record<string, unknown>
  if (record.version !== 1) {
    safeRemove(store)
    return undefined
  }
  const savedAt = record.savedAt
  if (typeof savedAt !== 'number' || !Number.isFinite(savedAt)) {
    safeRemove(store)
    return undefined
  }
  const age = now - savedAt
  if (age < 0 || age > HOME_SNAPSHOT_TTL_MS) {
    safeRemove(store)
    return undefined
  }
  if (typeof record.radiusMeters !== 'number' || !Number.isFinite(record.radiusMeters)) {
    safeRemove(store)
    return undefined
  }
  if (typeof record.statusFilter !== 'string' || !VALID_FILTERS.has(record.statusFilter as FavoriteFilter)) {
    safeRemove(store)
    return undefined
  }
  if (!Array.isArray(record.items) || !record.items.every(isValidHomeFavorite)) {
    safeRemove(store)
    return undefined
  }
  if (!isValidCounts(record.counts)) {
    safeRemove(store)
    return undefined
  }
  return {
    version: 1,
    savedAt,
    radiusMeters: record.radiusMeters,
    statusFilter: record.statusFilter as FavoriteFilter,
    items: record.items,
    counts: record.counts,
  }
}

/** 保存首页轻量快照；持久化异常时静默降级，不阻断页面展示。 */
export function saveHomeSnapshot(
  input: Omit<HomeSnapshot, 'version' | 'savedAt'>,
  storage?: KeyValueStorage,
  now = Date.now(),
): void {
  const store = resolveStorage(storage)
  if (!store) return
  const snapshot: HomeSnapshot = {
    version: 1,
    savedAt: now,
    radiusMeters: input.radiusMeters,
    statusFilter: input.statusFilter,
    items: input.items,
    counts: input.counts,
  }
  try {
    store.setStorageSync(HOME_SNAPSHOT_STORAGE_KEY, snapshot)
  } catch {
    // Storage 配额不足或不可用时静默跳过。
  }
}

/** 在注销账号或清单彻底清空时移除首页本地快照。 */
export function clearHomeSnapshot(storage?: KeyValueStorage): void {
  const store = resolveStorage(storage)
  if (!store) return
  safeRemove(store)
}
