import type { Place } from '../../src/domain/favorites'
import { createOpenAiCompatibleClient, resolveAiConfig } from '../shared/ai-client'
import { selectCloudBaseSdk } from '../shared/cloudbase-sdk'
import { createPlaceEnricher, type PlaceEnricher } from '../shared/place-enrichment'
import {
  createCloudBasePublicPlaceStore,
  normalizedPublicPlace,
  type PublicPlaceStore,
  type PublicPlacesDatabase,
} from '../shared/public-places'
import { consumeDailyQuota, type CloudBaseQuotaDatabase } from '../shared/service-quota'

const MAX_ENRICH_BATCH = 3

export interface PlaceEnrichEvent {
  poiId?: unknown
  poiIds?: unknown
}

function requestedPoiIds(event: PlaceEnrichEvent | undefined): string[] {
  const rawIds: unknown[] = []
  if (typeof event?.poiId === 'string') rawIds.push(event.poiId)
  if (Array.isArray(event?.poiIds)) rawIds.push(...event.poiIds)
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of rawIds) {
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
    if (result.length >= MAX_ENRICH_BATCH) break
  }
  return result
}

export function createPlaceEnrichHandler(deps: {
  places: Pick<PublicPlaceStore, 'findPublicByPoiId' | 'upsertMany'>
  enricher: PlaceEnricher
  now?: () => number
}) {
  const now = deps.now ?? Date.now
  return async (event: PlaceEnrichEvent): Promise<{ places: Place[] }> => {
    const poiIds = requestedPoiIds(event)
    if (poiIds.length === 0) return { places: [] }

    const resolved: Place[] = []
    const toPersist: Place[] = []
    for (const poiId of poiIds) {
      const found = normalizedPublicPlace(await deps.places.findPublicByPoiId(poiId))
      if (!found) continue
      const outcome = await deps.enricher.enrich(found)
      resolved.push(outcome.place)
      if (outcome.updated) toPersist.push(outcome.place)
    }

    if (toPersist.length > 0) {
      await deps.places.upsertMany(toPersist, new Date(now()).toISOString()).catch(() => undefined)
    }
    return { places: resolved }
  }
}

interface CloudBaseSdk {
  SYMBOL_CURRENT_ENV: unknown
  init(options: { env: unknown }): {
    database(): PublicPlacesDatabase & CloudBaseQuotaDatabase
  }
}

export function main(
  event: PlaceEnrichEvent,
  _context: unknown,
  injected?: unknown,
) {
  const sdk = selectCloudBaseSdk<CloudBaseSdk>(injected)
  const database = sdk.init({ env: sdk.SYMBOL_CURRENT_ENV }).database()
  const places = createCloudBasePublicPlaceStore(database)
  const enricher = createPlaceEnricher({
    getAiConfig: () => resolveAiConfig(),
    consumeQuota: limit => consumeDailyQuota(database, 'place_enrich', limit),
    createAiClient: config => createOpenAiCompatibleClient({ config, timeoutMs: 8_000 }),
  })
  return createPlaceEnrichHandler({ places, enricher })(event)
}
