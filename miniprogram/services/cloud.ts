import type {
  FavoriteEntry,
  FavoriteMeta,
  FavoriteUpdatePatch,
  Place,
} from '../shared/favorites'
import type { GeoPoint } from '../shared/types'
import type { RecommendationRequest } from '../../src/domain/recommendation'
import type { RecommendationResult } from '../../cloudfunctions/recommend/index'
import type {
  AiImportMatchedItem,
  AiImportResult,
  ExtractedShop,
} from '../../cloudfunctions/ai-import/index'

export type { AiImportMatchedItem, AiImportResult, ExtractedShop }

interface FavoritesListResult {
  items: Place[]
  unresolved: string[]
}

interface FavoritesDetailedListResult {
  entries: FavoriteEntry[]
  unresolved: string[]
}

export async function listFavorites(): Promise<Place[]> {
  const response = await wx.cloud.callFunction<FavoritesListResult>({
    name: 'favorites',
    data: { action: 'list' },
  })
  return response.result.items
}

export async function listFavoriteEntries(): Promise<FavoriteEntry[]> {
  const response = await wx.cloud.callFunction<FavoritesDetailedListResult>({
    name: 'favorites',
    data: { action: 'listDetailed' },
  })
  return response.result.entries
}

export async function getFavoriteMeta(poiId: string): Promise<FavoriteMeta | undefined> {
  const response = await wx.cloud.callFunction<{ favorite?: FavoriteMeta }>({
    name: 'favorites',
    data: { action: 'get', poiId },
  })
  return response.result.favorite
}

export async function updateFavorite(poiId: string, patch: FavoriteUpdatePatch): Promise<FavoriteMeta> {
  const response = await wx.cloud.callFunction<{ poiId: string; meta: FavoriteMeta }>({
    name: 'favorites',
    data: { action: 'update', poiId, patch },
  })
  return response.result.meta
}

export async function removeFavorite(poiId: string): Promise<{ removed: string }> {
  const response = await wx.cloud.callFunction<{ removed: string }>({
    name: 'favorites',
    data: { action: 'remove', poiId },
  })
  return response.result
}

export interface PlaceSearchResult {
  items: Place[]
  sourceUpdatedAt: string
  stale: boolean
}

export interface FavoriteBatchResult {
  created: string[]
  existing: string[]
  duplicateSelections: string[]
  failed: Array<{ poiId: string; code: string }>
}

export type LinkImportResult =
  | { status: 'matched'; candidates: Place[] }
  | { status: 'search'; keywords: string }
  | { status: 'manual' }

export interface ParsedImportEntry {
  name: string
  recommendedDishes: string[]
  url?: string
}

export interface RuleImportMatchedItem {
  shop: ParsedImportEntry
  candidates: Place[]
}

export type RuleTextImportResult =
  | { status: 'matched'; groups: RuleImportMatchedItem[] }
  | { status: 'search'; keywords: string; recommendedDishes?: string[] }
  | { status: 'manual'; message?: string }

export type ImageOcrResult =
  | { status: 'ok'; lines: string[]; fullText: string }
  | { status: 'empty'; message: string }
  | { status: 'quota_exceeded'; message: string }
  | { status: 'unavailable'; reason: string; message: string }

export async function searchPlaces(query: {
  keywords: string
  center?: GeoPoint
  city: string
  radiusMeters?: number
  searchMode?: 'around' | 'text'
  cityLimit?: boolean
}): Promise<PlaceSearchResult> {
  const response = await wx.cloud.callFunction<PlaceSearchResult>({
    name: 'place-search',
    data: query,
  })
  return response.result
}

export interface ReverseGeocodeCityResult {
  city: string
  district?: string
  formattedAddress?: string
  source?: 'qqmap' | 'amap'
}

export async function reverseGeocodeCity(center: GeoPoint): Promise<ReverseGeocodeCityResult> {
  const response = await wx.cloud.callFunction<ReverseGeocodeCityResult>({
    name: 'place-search',
    data: { action: 'regeo', center },
  })
  return response.result
}

export async function fusePublicPlace(poiId: string): Promise<Place | undefined> {
  const response = await wx.cloud.callFunction<{ place?: Place }>({
    name: 'place-search',
    data: { action: 'fuse', poiId },
  })
  return response.result.place
}

export async function addFavoriteBatch(poiIds: string[]): Promise<FavoriteBatchResult> {
  const response = await wx.cloud.callFunction<FavoriteBatchResult>({
    name: 'favorites',
    data: { action: 'addBatch', poiIds },
  })
  return response.result
}

export async function importSharedLink(input: {
  url: string
  center?: GeoPoint
  city?: string
}): Promise<LinkImportResult> {
  const response = await wx.cloud.callFunction<LinkImportResult>({
    name: 'link-import',
    data: input,
  })
  return response.result
}

export async function parseImportText(input: {
  text: string
  center?: GeoPoint
  city?: string
}): Promise<RuleTextImportResult> {
  const response = await wx.cloud.callFunction<RuleTextImportResult>({
    name: 'link-import',
    data: { action: 'parseText', ...input },
  })
  return response.result
}

export async function extractImageOcr(input: {
  fileId: string
}): Promise<ImageOcrResult> {
  const response = await wx.cloud.callFunction<ImageOcrResult>({
    name: 'link-import',
    data: { action: 'ocr', ...input },
  })
  return response.result
}

export async function uploadTempImportImage(filePath: string): Promise<string> {
  const randomSuffix = Math.random().toString(36).slice(2, 8)
  const cloudPath = `tmp-imports/${Date.now()}-${randomSuffix}.jpg`
  const result = await wx.cloud.uploadFile({ cloudPath, filePath })
  return result.fileID
}

export async function importByAi(input: {
  mode: 'text' | 'image'
  text?: string
  fileId?: string
  center?: GeoPoint
  city?: string
}): Promise<AiImportResult> {
  const response = await wx.cloud.callFunction<AiImportResult>({
    name: 'ai-import',
    data: input,
  })
  return response.result
}

export async function recommendPlaces(request: RecommendationRequest): Promise<RecommendationResult> {
  const response = await wx.cloud.callFunction<RecommendationResult>({
    name: 'recommend',
    data: request,
  })
  return response.result
}

export async function dismissRecommendation(poiId: string, scene?: string): Promise<{ dismissed: string }> {
  const response = await wx.cloud.callFunction<{ dismissed: string }>({
    name: 'recommend',
    data: { action: 'dismiss', poiId, ...(scene ? { scene } : {}) },
  })
  return response.result
}

export async function pickRecommendation(poiId: string, scene?: string): Promise<{ picked: string }> {
  const response = await wx.cloud.callFunction<{ picked: string }>({
    name: 'recommend',
    data: { action: 'pick', poiId, ...(scene ? { scene } : {}) },
  })
  return response.result
}

export async function enrichPublicPlaces(poiIds: string[]): Promise<Place[]> {
  if (poiIds.length === 0) return []
  const response = await wx.cloud.callFunction<{ places: Place[] }>({
    name: 'place-enrich',
    data: { poiIds },
  })
  return response.result.places
}

export async function resolveSharedPlace(payload: { v: 1; poiId: string }): Promise<Place> {
  const response = await wx.cloud.callFunction<{ place: Place }>({
    name: 'share-place',
    data: payload,
  })
  return response.result.place
}

export async function deleteAccount(): Promise<{ deleted: Record<string, number> }> {
  const response = await wx.cloud.callFunction<{ deleted: Record<string, number> }>({
    name: 'delete-account',
    data: {},
  })
  return response.result
}
