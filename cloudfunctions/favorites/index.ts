import {
  planFavoriteBatch,
  type FavoriteEntry,
  type FavoriteMeta,
  type FavoriteUpdatePatch,
} from '../../src/domain/favorites'
import { selectCloudBaseSdk, wxContextFromEnv } from '../shared/cloudbase-sdk'
import {
  createCloudBaseFavoritesRepository,
  type CloudBaseFavoritesDatabase,
  type FavoriteRepository,
} from './repository'

type Event =
  | { action: 'list' }
  | { action: 'listDetailed' }
  | { action: 'get'; poiId: string }
  | { action: 'update'; poiId: string; patch: FavoriteUpdatePatch }
  | { action: 'addBatch'; poiIds: string[] }
  | { action: 'remove'; poiId: string }

type EventResult<T extends Event> = T extends { action: 'list' }
  ? Awaited<ReturnType<FavoriteRepository['list']>>
  : T extends { action: 'listDetailed' }
    ? { entries: FavoriteEntry[]; unresolved: string[] }
    : T extends { action: 'get' }
      ? { favorite?: FavoriteMeta }
      : T extends { action: 'update'; poiId: infer PoiId }
        ? { poiId: PoiId; meta: FavoriteMeta }
        : T extends { action: 'remove'; poiId: infer PoiId }
          ? { removed: PoiId }
          : {
              created: string[]
              existing: string[]
              duplicateSelections: string[]
              failed: Array<{ poiId: string; code: string }>
            }

interface CloudBaseSdk {
  SYMBOL_CURRENT_ENV: unknown
  getCloudbaseContext(context: unknown): { OPENID?: string }
  init(options: { env: unknown }): {
    database(): CloudBaseFavoritesDatabase & {
      command: { in(poiIds: string[]): unknown }
    }
  }
}

export function createFavoritesHandler(deps: { getOpenId(): string | undefined; repo: FavoriteRepository }) {
  return async <T extends Event>(event: T): Promise<EventResult<T>> => {
    const openid = deps.getOpenId()
    if (!openid) throw new Error('UNAUTHENTICATED')

    if (event.action === 'list') return deps.repo.list(openid) as Promise<EventResult<T>>
    if (event.action === 'listDetailed') {
      if (deps.repo.listDetailed) return deps.repo.listDetailed(openid) as Promise<EventResult<T>>
      const legacy = await deps.repo.list(openid)
      return {
        entries: legacy.items.map(place => ({ place, meta: { status: 'want' } })),
        unresolved: legacy.unresolved,
      } as EventResult<T>
    }
    if (event.action === 'get') {
      const poiId = typeof event.poiId === 'string' ? event.poiId.trim() : ''
      if (!poiId) return { favorite: undefined } as EventResult<T>
      const favorite = deps.repo.get ? await deps.repo.get(openid, poiId) : undefined
      return { favorite } as EventResult<T>
    }
    if (event.action === 'update') {
      const poiId = typeof event.poiId === 'string' ? event.poiId.trim() : ''
      if (!poiId || !deps.repo.update) throw new Error('FAVORITE_NOT_FOUND')
      const meta = await deps.repo.update(openid, poiId, event.patch ?? {})
      return { poiId, meta } as EventResult<T>
    }
    if (event.action === 'remove') {
      await deps.repo.remove(openid, event.poiId)
      return { removed: event.poiId } as EventResult<T>
    }

    const existingSet = await deps.repo.findExisting(openid, event.poiIds)
    const plan = planFavoriteBatch(event.poiIds, existingSet)
    const inserted = await deps.repo.insert(openid, plan.toCreate)
    return {
      created: inserted.created,
      existing: [...plan.existing, ...inserted.existing],
      duplicateSelections: plan.duplicateSelections,
      failed: inserted.failed,
    } as EventResult<T>
  }
}

export const main = (event: Event, context: unknown, injected?: unknown) => {
  const cloudbase = selectCloudBaseSdk<CloudBaseSdk>(injected)
  const app = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
  const database = app.database()
  const handler = createFavoritesHandler({
    getOpenId: () => wxContextFromEnv().OPENID ?? cloudbase.getCloudbaseContext(context).OPENID,
    repo: createCloudBaseFavoritesRepository(database, poiIds => database.command.in(poiIds)),
  })
  return handler(event)
}
