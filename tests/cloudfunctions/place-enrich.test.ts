import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createPlaceEnrichHandler } from '../../cloudfunctions/place-enrich/index'
import {
  ENRICH_CACHE_TTL_MS,
  ENRICH_SOURCE_NOTE,
  createPlaceEnricher,
  needsPlaceEnrichment,
  parsePlaceEnrichment,
} from '../../cloudfunctions/shared/place-enrichment'
import {
  createCloudBasePublicPlaceStore,
  publicPlaceDocumentId,
} from '../../cloudfunctions/shared/public-places'
import type { Place } from '../../src/domain/favorites'

const center = { latitude: 31.23, longitude: 121.47 }

describe('place enrichment service and cache TTL', () => {
  it('parses bounded enrichment fields and skips empty AI responses', () => {
    const nowIso = '2026-12-04T00:00:00.000Z'
    expect(parsePlaceEnrichment({
      signatureDishes: ['吊龙', '吊龙', '胸口捞', '炸腐竹', '牛肉丸', '牛百叶', '多余菜'],
      flavorTags: ['鲜甜', '不辣'],
      sceneTags: ['朋友聚餐', '下班犒劳'],
      oneLiner: '鲜切潮汕牛肉配清甜牛骨汤底',
    }, nowIso)).toEqual({
      signatureDishes: ['吊龙', '胸口捞', '炸腐竹', '牛肉丸', '牛百叶'],
      flavorTags: ['鲜甜', '不辣'],
      sceneTags: ['朋友聚餐', '下班犒劳'],
      oneLiner: '鲜切潮汕牛肉配清甜牛骨汤底',
      enrichedAt: nowIso,
      sourceNote: ENRICH_SOURCE_NOTE,
    })

    expect(parsePlaceEnrichment({ signatureDishes: [], flavorTags: [], sceneTags: [] }, nowIso)).toBeUndefined()
  })

  it('checks the 14-day enrichment TTL accurately', () => {
    const base: Place = { poiId: 'p1', name: '潮汕火锅', location: center }
    const nowMs = 5_000_000_000
    expect(needsPlaceEnrichment(base, nowMs)).toBe(true)

    const enriched: Place = {
      ...base,
      enrichment: {
        signatureDishes: ['吊龙'],
        flavorTags: [],
        sceneTags: ['聚餐'],
        enrichedAt: new Date(nowMs - 1_000).toISOString(),
      },
    }
    expect(needsPlaceEnrichment(enriched, nowMs)).toBe(false)
    expect(needsPlaceEnrichment(enriched, nowMs + ENRICH_CACHE_TTL_MS)).toBe(true)
  })

  it('degrades silently when AI config is missing or daily quota is exceeded', async () => {
    const place: Place = { poiId: 'p1', name: '潮汕火锅', location: center }
    const noKey = createPlaceEnricher({
      getAiConfig: () => undefined,
      consumeQuota: vi.fn(),
      createAiClient: vi.fn(),
    })
    await expect(noKey.enrich(place)).resolves.toEqual({ place, updated: false })

    const overQuota = createPlaceEnricher({
      getAiConfig: () => ({
        apiBase: 'https://api.example.test/v1',
        apiKey: 'secret',
        visionModel: 'v1',
        textModel: 't1',
        dailyBudgetLimit: 10,
      }),
      consumeQuota: vi.fn().mockResolvedValue({ allowed: false, count: 10, limit: 10 }),
      createAiClient: vi.fn(),
    })
    await expect(overQuota.enrich(place)).resolves.toEqual({ place, updated: false })
  })
})

describe('place-enrich cloud function', () => {
  it('enriches at most 3 unique places in a single batched LLM request and persists updated records', async () => {
    const stored = new Map<string, Place>([
      ['p1', { poiId: 'p1', name: '门店1', location: center }],
      ['p2', { poiId: 'p2', name: '门店2', location: center }],
      ['p3', { poiId: 'p3', name: '门店3', location: center }],
      ['p4', { poiId: 'p4', name: '门店4', location: center }],
    ])
    const upsertMany = vi.fn(async (items: Place[]) => {
      for (const item of items) stored.set(item.poiId, item)
    })
    const consumeQuota = vi.fn().mockResolvedValue({ allowed: true, count: 1, limit: 50 })
    const completeJson = vi.fn().mockResolvedValue({
      items: [
        { poiId: 'p1', signatureDishes: ['招牌菜1'], flavorTags: ['鲜香'], sceneTags: ['快吃'], oneLiner: '口碑家常菜馆' },
        { poiId: 'p2', signatureDishes: ['招牌菜2'], flavorTags: ['麻辣'], sceneTags: ['聚餐'], oneLiner: '川渝风味馆' },
        { poiId: 'p3', signatureDishes: ['招牌菜3'], flavorTags: ['清甜'], sceneTags: ['一人食'], oneLiner: '粤式面点铺' },
      ],
    })
    const handler = createPlaceEnrichHandler({
      places: {
        findPublicByPoiId: async id => stored.get(id),
        upsertMany,
      },
      enricher: createPlaceEnricher({
        getAiConfig: () => ({
          apiBase: 'https://api.example.test/v1',
          apiKey: 'secret',
          visionModel: 'v1',
          textModel: 't1',
          dailyBudgetLimit: 50,
        }),
        consumeQuota,
        createAiClient: () => ({ completeJson }),
        now: () => 2_000_000_000,
      }),
      now: () => 2_000_000_000,
    })

    const result = await handler({ poiIds: ['p1', 'p1', 'p2', 'p3', 'p4'] })
    expect(result.places.map(item => item.poiId)).toEqual(['p1', 'p2', 'p3'])
    expect(completeJson).toHaveBeenCalledTimes(1)
    expect(completeJson).toHaveBeenCalledWith(expect.objectContaining({ maxTokens: 1500 }))
    expect(consumeQuota).toHaveBeenCalledTimes(1)
    expect(upsertMany).toHaveBeenCalledTimes(1)
    expect(stored.get('p1')?.enrichment?.signatureDishes).toEqual(['招牌菜1'])
    expect(stored.get('p2')?.enrichment?.signatureDishes).toEqual(['招牌菜2'])
    expect(stored.get('p3')?.enrichment?.signatureDishes).toEqual(['招牌菜3'])
  })

  it('uses single-place enrichment with maxTokens 1000 for 1 poiId and batches only un-enriched places when some are cached', async () => {
    const nowMs = 2_000_000_000
    const cachedEnrichment = {
      signatureDishes: ['已缓存菜'],
      flavorTags: ['鲜'],
      sceneTags: [],
      enrichedAt: new Date(nowMs - 1_000).toISOString(),
    }
    const stored = new Map<string, Place>([
      ['p1', { poiId: 'p1', name: '门店1', location: center }],
      ['p2', { poiId: 'p2', name: '门店2', location: center, enrichment: cachedEnrichment }],
      ['p3', { poiId: 'p3', name: '门店3', location: center }],
    ])
    const upsertMany = vi.fn().mockResolvedValue(undefined)
    const completeJson = vi.fn().mockResolvedValue({
      signatureDishes: ['单店招牌'],
      flavorTags: ['微辣'],
      sceneTags: ['夜宵'],
      oneLiner: '单店特点',
    })
    const handler = createPlaceEnrichHandler({
      places: {
        findPublicByPoiId: async id => stored.get(id),
        upsertMany,
      },
      enricher: createPlaceEnricher({
        getAiConfig: () => ({
          apiBase: 'https://api.example.test/v1',
          apiKey: 'secret',
          visionModel: 'v1',
          textModel: 't1',
          dailyBudgetLimit: 50,
        }),
        consumeQuota: vi.fn().mockResolvedValue({ allowed: true, count: 1, limit: 50 }),
        createAiClient: () => ({ completeJson }),
        now: () => nowMs,
      }),
      now: () => nowMs,
    })

    // Case 1: 1 un-enriched + 1 already-cached -> only 1 pending, runs single-place maxTokens 1000
    const twoItems = await handler({ poiIds: ['p2', 'p1'] })
    expect(twoItems.places.map(item => item.poiId)).toEqual(['p2', 'p1'])
    expect(twoItems.places[0].enrichment).toEqual(cachedEnrichment)
    expect(twoItems.places[1].enrichment?.signatureDishes).toEqual(['单店招牌'])
    expect(completeJson).toHaveBeenCalledTimes(1)
    expect(completeJson).toHaveBeenCalledWith(expect.objectContaining({ maxTokens: 1000 }))
    expect(upsertMany).toHaveBeenCalledTimes(1)
    expect(upsertMany.mock.calls[0][0].map((p: Place) => p.poiId)).toEqual(['p1'])

    // Case 2: 2 un-enriched + 1 already-cached -> batches only p1 and p3 in 1 LLM call, preserving ['p1', 'p2', 'p3'] order
    completeJson.mockClear()
    upsertMany.mockClear()
    completeJson.mockResolvedValueOnce({
      items: [
        { poiId: 'p3', signatureDishes: ['第三家'], flavorTags: [], sceneTags: [] },
        { poiId: 'p1', signatureDishes: ['第一家'], flavorTags: [], sceneTags: [] },
      ],
    })
    const threeItems = await handler({ poiIds: ['p1', 'p2', 'p3'] })
    expect(threeItems.places.map(item => item.poiId)).toEqual(['p1', 'p2', 'p3'])
    expect(threeItems.places[0].enrichment?.signatureDishes).toEqual(['第一家'])
    expect(threeItems.places[1].enrichment).toEqual(cachedEnrichment)
    expect(threeItems.places[2].enrichment?.signatureDishes).toEqual(['第三家'])
    expect(completeJson).toHaveBeenCalledTimes(1)
    expect(completeJson).toHaveBeenCalledWith(expect.objectContaining({ maxTokens: 1500 }))
    expect(upsertMany.mock.calls[0][0].map((p: Place) => p.poiId)).toEqual(['p1', 'p3'])
  })

  it('replaces expired enrichment when incoming upsert supplies fresh enrichment and preserves existing otherwise', async () => {
    const store = new Map<string, Record<string, unknown>>([
      [publicPlaceDocumentId('p1'), {
        poiId: 'p1',
        name: '门店1',
        location: center,
        enrichment: {
          signatureDishes: ['旧招牌'],
          flavorTags: ['微辣'],
          sceneTags: [],
          oneLiner: '旧特点',
          enrichedAt: '2026-01-01T00:00:00.000Z',
        },
      }],
    ])
    const database = {
      collection: () => ({
        doc: (id: string) => ({
          get: async () => ({ data: store.get(id) }),
          set: async (body: unknown) => { store.set(id, body as Record<string, unknown>) },
        }),
        where: () => ({ limit: () => ({ get: async () => ({ data: [] }) }) }),
      }),
    }
    const publicStore = createCloudBasePublicPlaceStore(database)

    await publicStore.upsertMany([{ poiId: 'p1', name: '门店1', location: center }], '2026-12-01T00:00:00.000Z')
    expect((store.get(publicPlaceDocumentId('p1'))?.enrichment as { oneLiner?: string })?.oneLiner).toBe('旧特点')

    await publicStore.upsertMany([{
      poiId: 'p1',
      name: '门店1',
      location: center,
      enrichment: {
        signatureDishes: ['新招牌'],
        flavorTags: ['鲜香'],
        sceneTags: ['聚餐'],
        oneLiner: '新特点',
        enrichedAt: '2026-12-04T00:00:00.000Z',
      },
    }], '2026-12-04T00:00:00.000Z')
    expect((store.get(publicPlaceDocumentId('p1'))?.enrichment as { oneLiner?: string })?.oneLiner).toBe('新特点')
    expect((store.get(publicPlaceDocumentId('p1'))?.enrichment as { signatureDishes?: string[] })?.signatureDishes).toEqual(['新招牌'])
  })

  it('ships a deployable CommonJS entrypoint', () => {
    const packageRoot = resolve(process.cwd(), 'cloudfunctions/place-enrich')
    const manifest = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8')) as { main: string }
    const entry = resolve(packageRoot, manifest.main)

    expect(existsSync(entry)).toBe(true)
    expect(require(entry).main).toBeTypeOf('function')
  })
})
