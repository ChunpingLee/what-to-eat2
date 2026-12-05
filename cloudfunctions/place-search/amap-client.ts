import type { Place, PlacePhoto } from '../../src/domain/favorites'
import { SafeError } from '../../src/shared/errors'
import type { GeoPoint } from '../../src/shared/types'
import { createHttpsJsonFetch } from '../shared/https-json'

export const AMAP_DETAIL_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1_000
const DETAIL_SHOW_FIELDS = 'business,photos,indoor'

export interface PlaceSearchQuery {
  keywords: string
  center?: GeoPoint
  city: string
  radiusMeters?: number
  /** 搜索模式：around（周边圆圈，默认）或 text（全城/跨城关键字搜索）。 */
  searchMode?: 'around' | 'text'
  /** 是否严格限制在 city 行政区内；默认 city 非空时为 true。 */
  cityLimit?: boolean
  /** 高德 POI 分类码（如 050000 餐饮服务）。提供后按分类检索，keywords 可为空。 */
  types?: string
  /** 高德周边搜索页码（1 基）。仅 >1 时发送，第 1 页走 API 默认值。 */
  page?: number
}

export interface AmapResponse { status?: unknown; pois?: unknown; info?: unknown; infocode?: unknown }
export interface AmapHttpQuery {
  key: string
  keywords: string
  searchMode?: 'around' | 'text' | 'detail'
  id?: string
  location?: string
  radius?: number
  region?: string
  cityLimit: boolean
  showFields: string
  pageSize?: number
  types?: string
  page?: number
}
export type AmapHttp = (query: AmapHttpQuery) => Promise<AmapResponse>

export interface PlaceSearchClient {
  search(query: PlaceSearchQuery): Promise<Place[]>
  getDetail?(poiId: string): Promise<Place | undefined>
}
export type AmapDiagnostic =
  | { event: 'AMAP_API_REJECTED'; status?: string; infocode?: string }
  | { event: 'AMAP_HTTP_FAILED'; errorName: string; errorCode?: string; source?: string }

export class AmapTimeoutError extends SafeError {
  constructor() { super('AMAP_TIMEOUT', 'Place search timed out') }
}

function trimmed(value: unknown) {
  const result = typeof value === 'string' ? value.trim() : undefined
  return result || undefined
}

function normalizePhotoUrl(value: unknown): string | undefined {
  const url = trimmed(value)
  return url ? url.replace(/^http:\/\//i, 'https://') : undefined
}

function numeric(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

function splitSemicolon(value: unknown) {
  const text = trimmed(value)
  const items = text?.split(';').map(item => item.trim()).filter(Boolean)
  return items && items.length > 0 ? items : undefined
}

function splitList(value: unknown): string[] | undefined {
  const text = trimmed(value)
  if (!text) return undefined
  const seen = new Set<string>()
  const items: string[] = []
  for (const part of text.split(/[;,，、|]+/)) {
    const clean = part.trim()
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    items.push(clean)
  }
  return items.length > 0 ? items : undefined
}

function mergeDistinctLists(...lists: Array<string[] | undefined>): string[] | undefined {
  const seen = new Set<string>()
  const merged: string[] = []
  for (const list of lists) {
    if (!list) continue
    for (const item of list) {
      if (seen.has(item)) continue
      seen.add(item)
      merged.push(item)
    }
  }
  return merged.length > 0 ? merged : undefined
}

function extractPhotoItems(rawPhotos: unknown): { photos?: string[]; photoItems?: PlacePhoto[] } {
  if (!Array.isArray(rawPhotos)) return {}
  const seen = new Set<string>()
  const photos: string[] = []
  const photoItems: PlacePhoto[] = []
  let hasTitle = false
  for (const raw of rawPhotos) {
    const item = record(raw)
    const url = normalizePhotoUrl(item?.url)
    if (!url || seen.has(url)) continue
    seen.add(url)
    const title = trimmed(item?.title)?.slice(0, 40)
    if (title) hasTitle = true
    photos.push(url)
    photoItems.push(title ? { url, title } : { url })
    if (photos.length >= 10) break
  }
  if (photos.length === 0) return {}
  return {
    photos,
    ...(hasTitle ? { photoItems } : {}),
  }
}

export function needsAmapDetailRefresh(place: Place, nowMs: number = Date.now()): boolean {
  if (place.detailRefreshedAt) {
    const parsed = Date.parse(place.detailRefreshedAt)
    if (Number.isFinite(parsed) && nowMs - parsed < AMAP_DETAIL_CACHE_TTL_MS) return false
  }
  return true
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function mapPoi(value: unknown): Place | undefined {
  const poi = record(value)
  const location = trimmed(poi?.location)
  const id = trimmed(poi?.id)
  const name = trimmed(poi?.name)
  if (!poi || !location || !id || !name) return undefined
  const [longitudeText, latitudeText] = location.split(',')
  const longitude = Number(longitudeText)
  const latitude = Number(latitudeText)
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) return undefined

  const business = record(poi.business)
  const indoor = record(poi.indoor) ?? record(business?.indoor)
  const { photos, photoItems } = extractPhotoItems(
    Array.isArray(poi.photos) && poi.photos.length > 0 ? poi.photos : business?.photos,
  )
  const address = trimmed(poi.address)
  const district = trimmed(poi.adname)
  const categories = splitSemicolon(poi.type)
  const businessArea = trimmed(business?.business_area)
  const alias = trimmed(business?.alias)
  const floor = trimmed(indoor?.truefloor) ?? trimmed(indoor?.floor)
  const rating = numeric(business?.rating)
  const averageCost = numeric(business?.cost)
  const tags = splitList(business?.tag)
  const highlightTags = mergeDistinctLists(splitList(business?.keytag), splitList(business?.rectag))
  const businessStatus = trimmed(business?.business_status) ?? trimmed(poi.business_status)
  const weeklyOpeningHours = trimmed(business?.opentime_week)
  const openingHours = trimmed(business?.opentime_today) ?? weeklyOpeningHours
  const phone = trimmed(business?.tel) ?? trimmed(poi.tel)
  return {
    poiId: id,
    name,
    location: { latitude, longitude },
    ...(address ? { address } : {}),
    ...(district ? { district } : {}),
    ...(categories ? { categories } : {}),
    ...(businessArea ? { businessArea } : {}),
    ...(alias ? { alias } : {}),
    ...(floor ? { floor } : {}),
    ...(rating === undefined ? {} : { rating }),
    ...(averageCost === undefined ? {} : { averageCost }),
    ...(tags ? { tags } : {}),
    ...(highlightTags ? { highlightTags } : {}),
    ...(photos && photos.length > 0 ? { photos } : {}),
    ...(photoItems && photoItems.length > 0 ? { photoItems } : {}),
    ...(businessStatus ? { businessStatus } : {}),
    ...(openingHours ? { openingHours } : {}),
    ...(weeklyOpeningHours ? { weeklyOpeningHours } : {}),
    ...(phone ? { phone } : {}),
  }
}

type FetchLike = (input: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>

function formatCoord(value: number): string {
  return String(Number(value.toFixed(6)))
}

export function createAmapHttp(
  fetcher: FetchLike = createHttpsJsonFetch(),
  diagnostic: (value: AmapDiagnostic) => void = value => console.error(value),
): AmapHttp {
  return async query => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8_000)
    try {
      const isDetailSearch = query.searchMode === 'detail'
      const isTextSearch = query.searchMode === 'text'
      const params = new URLSearchParams({
        key: query.key,
        show_fields: query.showFields,
      })
      if (isDetailSearch) {
        if (query.id?.trim()) params.set('id', query.id.trim())
      } else {
        if (!isTextSearch) {
          if (query.location) params.set('location', query.location)
          if (query.radius !== undefined) params.set('radius', String(query.radius))
        }
        if (query.keywords.trim()) params.set('keywords', query.keywords)
        if (query.types?.trim()) params.set('types', query.types.trim())
        if (query.region) {
          params.set('region', query.region)
          params.set('city_limit', String(query.cityLimit))
        }
        if (query.pageSize !== undefined) params.set('page_size', String(query.pageSize))
        // 注意：v5 接口翻页参数是 page_num（v3 的 page 会被忽略，导致每次都返回第 1 页）。
        if (query.page !== undefined && query.page > 1) params.set('page_num', String(query.page))
      }
      const path = isDetailSearch ? '/v5/place/detail' : (isTextSearch ? '/v5/place/text' : '/v5/place/around')
      const response = await fetcher(`https://restapi.amap.com${path}?${params}`, { signal: controller.signal })
      if (!response.ok) throw new SafeError('AMAP_UNAVAILABLE', 'Place search is temporarily unavailable')
      return await response.json() as AmapResponse
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw new AmapTimeoutError()
      if (error instanceof SafeError) throw error
      const record = typeof error === 'object' && error !== null ? error as Record<string, unknown> : undefined
      const source = error instanceof Error
        ? error.stack?.match(/\/var\/user\/[^?():\s]+:\d+:\d+/)?.[0]
        : undefined
      diagnostic({
        event: 'AMAP_HTTP_FAILED',
        errorName: error instanceof Error ? error.name.slice(0, 64) : typeof error,
        ...(typeof record?.code === 'string' ? { errorCode: record.code.slice(0, 64) } : {}),
        ...(source ? { source } : {}),
      })
      throw new SafeError('AMAP_UNAVAILABLE', 'Place search is temporarily unavailable')
    } finally {
      clearTimeout(timer)
    }
  }
}

export function createAmapClient({
  key = process.env.AMAP_WEB_KEY,
  http = createAmapHttp(),
  diagnostic = value => console.error(value),
}: { key?: string; http?: AmapHttp; diagnostic?: (value: AmapDiagnostic) => void } = {}): PlaceSearchClient {
  if (!key) throw new SafeError('AMAP_NOT_CONFIGURED', 'Place search is not configured')
  return {
    async search(query) {
      const region = query.city.trim()
      const searchMode = query.searchMode === 'text' ? 'text' : 'around'
      if (searchMode === 'around' && (!query.center || query.radiusMeters === undefined)) {
        throw new SafeError('INVALID_SEARCH_QUERY', 'Invalid place search query')
      }
      const response = await http({
        key,
        keywords: query.keywords.trim(),
        ...(searchMode === 'text' ? { searchMode: 'text' as const } : {}),
        ...(query.center ? { location: `${formatCoord(query.center.longitude)},${formatCoord(query.center.latitude)}` } : {}),
        ...(query.radiusMeters !== undefined ? { radius: query.radiusMeters } : {}),
        ...(region ? { region } : {}),
        cityLimit: region ? (query.cityLimit ?? true) : false,
        showFields: DETAIL_SHOW_FIELDS,
        pageSize: 25,
        ...(query.types?.trim() ? { types: query.types.trim() } : {}),
        ...(query.page !== undefined && query.page > 1 ? { page: query.page } : {}),
      })
      if (response.status !== '1' || !Array.isArray(response.pois)) {
        diagnostic({
          event: 'AMAP_API_REJECTED',
          ...(typeof response.status === 'string' ? { status: response.status.slice(0, 16) } : {}),
          ...(typeof response.infocode === 'string' ? { infocode: response.infocode.slice(0, 32) } : {}),
        })
        throw new SafeError('AMAP_UNAVAILABLE', 'Place search is temporarily unavailable')
      }
      return response.pois.flatMap(poi => {
        const mapped = mapPoi(poi)
        return mapped ? [mapped] : []
      })
    },
    async getDetail(poiId) {
      const cleanId = poiId.trim()
      if (!cleanId) return undefined
      try {
        const response = await http({
          key,
          keywords: '',
          searchMode: 'detail',
          id: cleanId,
          cityLimit: false,
          showFields: DETAIL_SHOW_FIELDS,
        })
        if (response.status !== '1' || !Array.isArray(response.pois) || response.pois.length === 0) {
          return undefined
        }
        return mapPoi(response.pois[0])
      } catch {
        return undefined
      }
    },
  }
}
