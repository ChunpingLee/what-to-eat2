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
  it('enriches at most 3 unique places and persists updated records', async () => {
    const stored = new Map<string, Place>([
      ['p1', { poiId: 'p1', name: '门店1', location: center }],
      ['p2', { poiId: 'p2', name: '门店2', location: center }],
      ['p3', { poiId: 'p3', name: '门店3', location: center }],
      ['p4', { poiId: 'p4', name: '门店4', location: center }],
    ])
    const upsertMany = vi.fn(async (items: Place[]) => {
      for (const item of items) stored.set(item.poiId, item)
    })
    const completeJson = vi.fn().mockResolvedValue({
      signatureDishes: ['招牌菜'],
      flavorTags: ['鲜香'],
      sceneTags: ['快吃'],
      oneLiner: '口碑家常菜馆',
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
        now: () => 2_000_000_000,
      }),
      now: () => 2_000_000_000,
    })

    const result = await handler({ poiIds: ['p1', 'p1', 'p2', 'p3', 'p4'] })
    expect(result.places.map(item => item.poiId)).toEqual(['p1', 'p2', 'p3'])
    expect(completeJson).toHaveBeenCalledTimes(3)
    expect(upsertMany).toHaveBeenCalledTimes(1)
    expect(stored.get('p1')?.enrichment?.signatureDishes).toEqual(['招牌菜'])
  })

  it('ships a deployable CommonJS entrypoint', () => {
    const packageRoot = resolve(process.cwd(), 'cloudfunctions/place-enrich')
    const manifest = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8')) as { main: string }
    const entry = resolve(packageRoot, manifest.main)

    expect(existsSync(entry)).toBe(true)
    expect(require(entry).main).toBeTypeOf('function')
  })
})
