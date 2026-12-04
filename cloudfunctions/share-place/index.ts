import type { Place } from '../../src/domain/favorites'
import { validateSharePoiId } from '../../src/domain/share'
import { selectCloudBaseSdk } from '../shared/cloudbase-sdk'
import {
  createCloudBasePublicPlaceStore,
  normalizedPlaceEnrichment,
  normalizePhotoUrl,
  type PublicPlacesDatabase,
} from '../shared/public-places'

export interface SharePayload {
  v: 1
  poiId: string
}

export interface PublicPlaceRepository {
  findPublicByPoiId(poiId: string): Promise<unknown>
}

interface CloudBaseSdk {
  SYMBOL_CURRENT_ENV: unknown
  init(options: { env: unknown }): { database(): PublicPlacesDatabase }
}

/** Builds the complete data payload allowed to leave one user's private list. */
export function createSharePayload(input: { poiId: string }): SharePayload {
  return { v: 1, poiId: validateSharePoiId(input?.poiId) }
}

function optionalText(record: Record<string, unknown>, key: string) {
  const value = record[key]
  return typeof value === 'string' && value.trim() ? value : undefined
}

function optionalNumber(record: Record<string, unknown>, key: string) {
  const value = record[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function optionalTextArray(record: Record<string, unknown>, key: string) {
  const value = record[key]
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined
}

/** Explicit projection prevents future private/cache fields from leaking in a share response. */
function publicPlace(value: unknown): Place | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const location = record.location
  if (typeof record.poiId !== 'string' || typeof record.name !== 'string'
    || typeof location !== 'object' || location === null || Array.isArray(location)) return undefined
  const point = location as Record<string, unknown>
  if (typeof point.latitude !== 'number' || !Number.isFinite(point.latitude)
    || typeof point.longitude !== 'number' || !Number.isFinite(point.longitude)) return undefined

  const projected: Place = {
    poiId: validateSharePoiId(record.poiId),
    name: record.name,
    location: { latitude: point.latitude, longitude: point.longitude },
  }
  const address = optionalText(record, 'address')
  const businessArea = optionalText(record, 'businessArea')
  const categories = optionalTextArray(record, 'categories')
  const rating = optionalNumber(record, 'rating')
  const averageCost = optionalNumber(record, 'averageCost')
  const tags = optionalTextArray(record, 'tags')
  const photos = optionalTextArray(record, 'photos')?.map(normalizePhotoUrl).filter(Boolean)
  const businessStatus = optionalText(record, 'businessStatus')
  const openingHours = optionalText(record, 'openingHours')
  const phone = optionalText(record, 'phone')
  const enrichment = normalizedPlaceEnrichment(record.enrichment)
  return {
    ...projected,
    ...(address ? { address } : {}),
    ...(businessArea ? { businessArea } : {}),
    ...(categories ? { categories } : {}),
    ...(rating === undefined ? {} : { rating }),
    ...(averageCost === undefined ? {} : { averageCost }),
    ...(tags ? { tags } : {}),
    ...(photos && photos.length > 0 ? { photos } : {}),
    ...(businessStatus ? { businessStatus } : {}),
    ...(openingHours ? { openingHours } : {}),
    ...(phone ? { phone } : {}),
    ...(enrichment ? { enrichment } : {}),
  }
}

export function createSharePlaceHandler(deps: { repo: PublicPlaceRepository }) {
  return async (event: SharePayload) => {
    if (event?.v !== 1) throw new Error('INVALID_SHARE_PAYLOAD')
    const poiId = validateSharePoiId(event.poiId)
    const place = publicPlace(await deps.repo.findPublicByPoiId(poiId))
    if (!place) throw new Error('PLACE_NOT_FOUND')
    return { place }
  }
}

export function main(
  event: SharePayload,
  _context: unknown,
  injected?: unknown,
) {
  const sdk = selectCloudBaseSdk<CloudBaseSdk>(injected)
  const app = sdk.init({ env: sdk.SYMBOL_CURRENT_ENV })
  return createSharePlaceHandler({ repo: createCloudBasePublicPlaceStore(app.database()) })(event)
}
