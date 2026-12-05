import { distanceMeters } from './geo'
import type { GeoPoint } from './types'

export interface PlaceEnrichment {
  signatureDishes: string[]
  flavorTags: string[]
  sceneTags: string[]
  oneLiner?: string
  enrichedAt: string
  sourceNote?: string
}

export interface PlacePhoto {
  url: string
  title?: string
}

export interface Place {
  poiId: string
  name: string
  location: GeoPoint
  address?: string
  district?: string
  businessArea?: string
  alias?: string
  floor?: string
  categories?: string[]
  rating?: number
  averageCost?: number
  tags?: string[]
  highlightTags?: string[]
  photos?: string[]
  photoItems?: PlacePhoto[]
  businessStatus?: string
  openingHours?: string
  weeklyOpeningHours?: string
  phone?: string
  tencentPoiId?: string
  fusedAt?: string
  detailRefreshedAt?: string
  enrichment?: PlaceEnrichment
}
export type FavoriteSource = 'search' | 'link' | 'recommendation' | 'share' | 'screenshot'
export type FavoriteStatus = 'want' | 'visited'
export type FavoriteVerdict = 'love' | 'ok' | 'avoid'
export type FavoriteFilter = 'all' | 'want' | 'love' | 'avoid' | 'visited'

export interface FavoriteMeta {
  status: FavoriteStatus
  verdict?: FavoriteVerdict
  note?: string
  recommendedDishes?: string[]
  sceneTags?: string[]
  createdAt?: string
  updatedAt?: string
  visitedAt?: string
}

export interface FavoriteEntry {
  place: Place
  meta: FavoriteMeta
}

export interface NearbyFavoriteEntry {
  place: Place
  meta: FavoriteMeta
  distanceMeters: number
}

export interface FavoriteUpdatePatch {
  status?: FavoriteStatus
  verdict?: FavoriteVerdict | null
  note?: string | null
  recommendedDishes?: string[]
  sceneTags?: string[]
}

export interface Favorite { poiId: string; note?: string; source: FavoriteSource; createdAt: string }
export interface NearbyFavorite { place: Place; distanceMeters: number }

export function matchesFavoriteFilter(meta: FavoriteMeta, filter: FavoriteFilter = 'all'): boolean {
  if (filter === 'all') return true
  if (filter === 'want') return meta.status === 'want'
  if (filter === 'visited') return meta.status === 'visited'
  if (filter === 'love') return meta.verdict === 'love'
  if (filter === 'avoid') return meta.verdict === 'avoid'
  return true
}

export function sortNearbyFavoriteEntries(
  entries: FavoriteEntry[],
  center: GeoPoint,
  radiusMeters: number,
  filter: FavoriteFilter = 'all',
): NearbyFavoriteEntry[] {
  return entries
    .filter(entry => matchesFavoriteFilter(entry.meta, filter))
    .map(entry => ({ ...entry, distanceMeters: distanceMeters(center, entry.place.location) }))
    .filter(item => item.distanceMeters <= radiusMeters)
    .sort((a, b) => a.distanceMeters - b.distanceMeters || a.place.poiId.localeCompare(b.place.poiId))
}

export function sortNearbyFavorites(places: Place[], center: GeoPoint, radiusMeters: number): NearbyFavorite[] {
  return places
    .map(place => ({ place, distanceMeters: distanceMeters(center, place.location) }))
    .filter(item => item.distanceMeters <= radiusMeters)
    .sort((a, b) => a.distanceMeters - b.distanceMeters || a.place.poiId.localeCompare(b.place.poiId))
}

export function planFavoriteBatch(selected: string[], existing: Set<string>) {
  const seen = new Set<string>()
  const toCreate: string[] = [], duplicateSelections: string[] = [], existingIds: string[] = []
  for (const poiId of selected) {
    if (seen.has(poiId)) { duplicateSelections.push(poiId); continue }
    seen.add(poiId)
    if (existing.has(poiId)) existingIds.push(poiId); else toCreate.push(poiId)
  }
  return { toCreate, existing: existingIds, duplicateSelections }
}
