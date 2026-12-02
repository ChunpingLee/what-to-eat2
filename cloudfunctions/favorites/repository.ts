import { createHash } from 'node:crypto'
import type {
  FavoriteEntry,
  FavoriteMeta,
  FavoriteStatus,
  FavoriteUpdatePatch,
  FavoriteVerdict,
  Place,
} from '../../src/domain/favorites'
import { publicPlaceDocumentId, publicPlaceFromDocumentData } from '../shared/public-places'
import {
  AccountDeletingError,
  ensureAccountWritable,
  type AccountTransaction,
} from '../shared/account-state'

export interface FavoriteInsertResult {
  created: string[]
  existing: string[]
  failed: Array<{ poiId: string; code: string }>
}

export interface FavoriteRepository {
  list(openid: string): Promise<{ items: Place[]; unresolved: string[] }>
  listDetailed?(openid: string): Promise<{ entries: FavoriteEntry[]; unresolved: string[] }>
  get?(openid: string, poiId: string): Promise<FavoriteMeta | undefined>
  update?(openid: string, poiId: string, patch: FavoriteUpdatePatch): Promise<FavoriteMeta>
  findExisting(openid: string, poiIds: string[]): Promise<Set<string>>
  insert(openid: string, poiIds: string[]): Promise<FavoriteInsertResult>
  remove(openid: string, poiId: string): Promise<void>
}

interface FavoriteDocumentRecord {
  _openid?: unknown
  poiId: string
  status?: unknown
  verdict?: unknown
  note?: unknown
  recommendedDishes?: unknown
  sceneTags?: unknown
  createdAt?: unknown
  updatedAt?: unknown
  visitedAt?: unknown
}

interface CloudBaseCollection {
  where(query: Record<string, unknown>): CloudBaseCollection
  get(): Promise<{ data: FavoriteDocumentRecord[] }>
  remove(): Promise<unknown>
}

export interface CloudBaseFavoritesDatabase {
  collection(name: 'favorites' | 'places'): CloudBaseCollection & {
    doc(id: string): { get(): Promise<{ data: unknown }> }
  }
  runTransaction<T>(callback: (transaction: AccountTransaction) => Promise<T>): Promise<T>
}

function favoriteDocuments(data: unknown): Array<Record<string, unknown>> {
  const values = Array.isArray(data) ? data : data === undefined || data === null ? [] : [data]
  return values.flatMap(value => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return []
    const record = value as Record<string, unknown>
    const candidate = typeof record.data === 'object' && record.data !== null && !Array.isArray(record.data)
      ? record.data as Record<string, unknown>
      : record
    return [candidate]
  })
}

function favoriteDocumentId(openid: string, poiId: string) {
  return createHash('sha256').update(`${openid}\0${poiId}`).digest('hex')
}

function safeErrorCode(error: unknown) {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string' && /^DATABASE_[A-Z_]+$/.test(code)) return code
  }
  return 'DATABASE_WRITE_FAILED'
}

const VALID_STATUSES: ReadonlySet<FavoriteStatus> = new Set(['want', 'visited'])
const VALID_VERDICTS: ReadonlySet<FavoriteVerdict> = new Set(['love', 'ok', 'avoid'])

function cleanTagList(values: unknown, maxItems: number, maxLength: number): string[] | undefined {
  if (!Array.isArray(values)) return undefined
  const seen = new Set<string>()
  const cleaned: string[] = []
  for (const raw of values) {
    if (typeof raw !== 'string') continue
    const text = raw.trim().slice(0, maxLength)
    if (!text || seen.has(text)) continue
    seen.add(text)
    cleaned.push(text)
    if (cleaned.length >= maxItems) break
  }
  return cleaned
}

function cleanNote(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim().slice(0, 200)
  return trimmed || undefined
}

function normalizeMeta(record: Record<string, unknown>): FavoriteMeta {
  const status: FavoriteStatus = record.status === 'visited' ? 'visited' : 'want'
  const verdict = typeof record.verdict === 'string' && VALID_VERDICTS.has(record.verdict as FavoriteVerdict)
    ? record.verdict as FavoriteVerdict
    : undefined
  const note = cleanNote(record.note)
  const recommendedDishes = cleanTagList(record.recommendedDishes, 10, 30)
  const sceneTags = cleanTagList(record.sceneTags, 6, 20)
  const createdAt = typeof record.createdAt === 'string' ? record.createdAt : undefined
  const updatedAt = typeof record.updatedAt === 'string' ? record.updatedAt : undefined
  const visitedAt = typeof record.visitedAt === 'string' ? record.visitedAt : undefined
  return {
    status,
    ...(verdict ? { verdict } : {}),
    ...(note ? { note } : {}),
    ...(recommendedDishes && recommendedDishes.length > 0 ? { recommendedDishes } : {}),
    ...(sceneTags && sceneTags.length > 0 ? { sceneTags } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(visitedAt ? { visitedAt } : {}),
  }
}

function buildUpdatedRecord(
  openid: string,
  poiId: string,
  existing: Record<string, unknown>,
  patch: FavoriteUpdatePatch,
  nowIso: string,
): { docBody: Record<string, unknown>; meta: FavoriteMeta } {
  const current = normalizeMeta(existing)
  let nextVerdict: FavoriteVerdict | undefined = current.verdict
  if (patch.verdict === null) {
    nextVerdict = undefined
  } else if (patch.verdict !== undefined && VALID_VERDICTS.has(patch.verdict)) {
    nextVerdict = patch.verdict
  }

  let nextStatus: FavoriteStatus = current.status
  if (patch.status !== undefined && VALID_STATUSES.has(patch.status)) {
    nextStatus = patch.status
  } else if (patch.verdict && VALID_VERDICTS.has(patch.verdict)) {
    nextStatus = 'visited'
  }

  let nextNote: string | undefined = current.note
  if (patch.note === null) {
    nextNote = undefined
  } else if (patch.note !== undefined) {
    nextNote = cleanNote(patch.note)
  }

  const nextDishes = patch.recommendedDishes !== undefined
    ? cleanTagList(patch.recommendedDishes, 10, 30)
    : current.recommendedDishes
  const nextScenes = patch.sceneTags !== undefined
    ? cleanTagList(patch.sceneTags, 6, 20)
    : current.sceneTags

  const createdAt = current.createdAt ?? nowIso
  const visitedAt = nextStatus === 'visited'
    ? (current.visitedAt ?? nowIso)
    : undefined

  const meta: FavoriteMeta = {
    status: nextStatus,
    ...(nextVerdict ? { verdict: nextVerdict } : {}),
    ...(nextNote ? { note: nextNote } : {}),
    ...(nextDishes && nextDishes.length > 0 ? { recommendedDishes: nextDishes } : {}),
    ...(nextScenes && nextScenes.length > 0 ? { sceneTags: nextScenes } : {}),
    createdAt,
    updatedAt: nowIso,
    ...(visitedAt ? { visitedAt } : {}),
  }

  return {
    docBody: {
      poiId,
      _openid: openid,
      ...meta,
    },
    meta,
  }
}

export function createCloudBaseFavoritesRepository(
  database: CloudBaseFavoritesDatabase,
  inQuery: (poiIds: string[]) => unknown = poiIds => ({ $in: poiIds }),
  now: () => Date = () => new Date(),
): FavoriteRepository {
  const favorites = database.collection('favorites')
  const places = database.collection('places')

  async function resolveRecords(openid: string) {
    const result = await favorites.where({ _openid: openid }).get()
    const records = [...result.data].sort((left, right) => {
      const leftCreated = typeof left.createdAt === 'string' ? left.createdAt : ''
      const rightCreated = typeof right.createdAt === 'string' ? right.createdAt : ''
      return leftCreated.localeCompare(rightCreated) || left.poiId.localeCompare(right.poiId)
    })
    return Promise.all(records.map(async record => {
      const found = await places.doc(publicPlaceDocumentId(record.poiId)).get()
      return {
        poiId: record.poiId,
        place: publicPlaceFromDocumentData(found.data),
        meta: normalizeMeta(record as unknown as Record<string, unknown>),
      }
    }))
  }

  return {
    async list(openid) {
      const resolved = await resolveRecords(openid)
      return {
        items: resolved.flatMap(item => item.place ? [item.place] : []),
        unresolved: resolved.flatMap(item => item.place ? [] : [item.poiId]),
      }
    },
    async listDetailed(openid) {
      const resolved = await resolveRecords(openid)
      return {
        entries: resolved.flatMap(item => item.place ? [{ place: item.place, meta: item.meta }] : []),
        unresolved: resolved.flatMap(item => item.place ? [] : [item.poiId]),
      }
    },
    async get(openid, poiId) {
      const found = await favorites.doc(favoriteDocumentId(openid, poiId)).get()
      const matched = favoriteDocuments(found.data).find(doc =>
        doc.poiId === poiId && (!doc._openid || doc._openid === openid))
      return matched ? normalizeMeta(matched) : undefined
    },
    async update(openid, poiId, patch) {
      return database.runTransaction(async transaction => {
        const nowIso = now().toISOString()
        await ensureAccountWritable(transaction, openid, nowIso)
        const favorite = transaction.collection('favorites').doc(favoriteDocumentId(openid, poiId))
        const found = await favorite.get()
        const existing = favoriteDocuments(found.data).find(doc =>
          doc.poiId === poiId && (!doc._openid || doc._openid === openid))
        if (!existing) throw new Error('FAVORITE_NOT_FOUND')
        const { docBody, meta } = buildUpdatedRecord(openid, poiId, existing, patch, nowIso)
        await favorite.set(docBody)
        return meta
      })
    },
    async findExisting(openid, poiIds) {
      if (poiIds.length === 0) return new Set()
      const result = await favorites.where({ _openid: openid, poiId: inQuery(poiIds) }).get()
      return new Set(result.data.map(record => record.poiId))
    },
    async insert(openid, poiIds) {
      const outcomes = await Promise.allSettled(poiIds.map(poiId => database.runTransaction(async transaction => {
        const createdAt = now().toISOString()
        await ensureAccountWritable(transaction, openid, createdAt)
        const id = favoriteDocumentId(openid, poiId)
        const favorite = transaction.collection('favorites').doc(id)
        const found = await favorite.get()
        if (favoriteDocuments(found.data).some(value => value.poiId === poiId)) return { poiId, status: 'existing' as const }
        await favorite.set({ poiId, _openid: openid, createdAt })
        return { poiId, status: 'created' as const }
      })))
      const deleting = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected'
        && outcome.reason instanceof AccountDeletingError)
      if (deleting) throw deleting.reason
      for (const outcome of outcomes) {
        if (outcome.status !== 'rejected') continue
        const reason = outcome.reason as { code?: unknown; message?: unknown; name?: unknown }
        console.error({
          event: 'FAVORITE_INSERT_REJECTED',
          reasonCode: typeof reason.code === 'string' ? reason.code : undefined,
          reasonName: typeof reason.name === 'string' ? reason.name : undefined,
          reasonMessage: typeof reason.message === 'string' ? reason.message.slice(0, 200) : undefined,
        })
      }
      const successful = outcomes.flatMap(outcome => outcome.status === 'fulfilled' ? [outcome.value] : [])
      return {
        created: successful.filter(outcome => outcome.status === 'created').map(outcome => outcome.poiId),
        existing: successful.filter(outcome => outcome.status === 'existing').map(outcome => outcome.poiId),
        failed: outcomes.flatMap((outcome, index) => outcome.status === 'rejected'
          ? [{ poiId: poiIds[index], code: safeErrorCode(outcome.reason) }]
          : []),
      }
    },
    async remove(openid, poiId) {
      await database.runTransaction(async transaction => {
        await ensureAccountWritable(transaction, openid, now().toISOString())
        await transaction.collection('favorites').doc(favoriteDocumentId(openid, poiId)).remove()
      })
    },
  }
}
