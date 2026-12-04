import { describe, expect, it, vi } from 'vitest'
import {
  createHomeController,
  cycleHomeRadius,
  formatHomeRadiusLabel,
  type HomeFavorite,
} from '../../miniprogram/pages/home/controller'
import {
  HOME_SNAPSHOT_STORAGE_KEY,
  HOME_SNAPSHOT_TTL_MS,
  clearHomeSnapshot,
  readHomeSnapshot,
  saveHomeSnapshot,
  type KeyValueStorage,
} from '../../miniprogram/services/home-cache'

it('sorts returned favorites and exposes empty recommendation fallback', async () => {
  const api = { listFavorites: vi.fn().mockResolvedValue([]) }
  const controller = createHomeController(api)

  await expect(controller.load({ latitude: 31.23, longitude: 121.47 }, 5_000))
    .resolves.toMatchObject({ status: 'empty', showRecommend: true })
})

it('keeps the last successful items when refresh fails', async () => {
  const nearby = {
    poiId: 'near', name: '近店', location: { latitude: 31.231, longitude: 121.47 }, address: '近路', categories: ['餐饮'],
  }
  const api = { listFavorites: vi.fn().mockResolvedValueOnce([nearby]).mockRejectedValueOnce(new Error('network')) }
  const controller = createHomeController(api)

  await controller.load({ latitude: 31.23, longitude: 121.47 }, 5_000)

  await expect(controller.load({ latitude: 31.23, longitude: 121.47 }, 5_000))
    .resolves.toMatchObject({ status: 'error', items: [{ place: nearby }], showRecommend: true })
})

it('adds a direct POI id to every favorite card for stable rendering keys', async () => {
  const api = {
    listFavorites: vi.fn().mockResolvedValue([
      { poiId: 'near', name: '近店', location: { latitude: 31.231, longitude: 121.47 }, address: '近路', categories: ['餐饮'] },
    ]),
  }
  const controller = createHomeController(api)

  await expect(controller.load({ latitude: 31.23, longitude: 121.47 }, 5_000))
    .resolves.toMatchObject({
      items: [{ poiId: 'near', detailPath: '/pages/place-detail/index?v=1&poiId=near' }],
    })
})

it('pre-encodes the complete detail path instead of exposing a raw POI id to WXML', async () => {
  const poiId = 'poi/1 ?%&#'
  const api = {
    listFavorites: vi.fn().mockResolvedValue([
      { poiId, name: '特殊分店', location: { latitude: 31.231, longitude: 121.47 } },
    ]),
  }
  const controller = createHomeController(api)

  await expect(controller.load({ latitude: 31.23, longitude: 121.47 }, 5_000)).resolves.toMatchObject({
    items: [{ detailPath: '/pages/place-detail/index?v=1&poiId=poi%2F1%20%3F%25%26%23' }],
  })
})

it('keeps out-of-range favorites when the radius is set to all (0), still sorted by distance', async () => {
  const center = { latitude: 31.23, longitude: 121.47 }
  const api = {
    listFavorites: vi.fn().mockResolvedValue([
      { poiId: 'far', name: '远店', location: { latitude: 31.30, longitude: 121.47 } },
      { poiId: 'near', name: '近店', location: { latitude: 31.231, longitude: 121.47 } },
    ]),
  }
  const controller = createHomeController(api)

  await expect(controller.load(center, 0)).resolves.toMatchObject({
    status: 'ready',
    items: [{ poiId: 'near' }, { poiId: 'far' }],
  })
})

it('filters detailed favorite entries by status/verdict, computes counts, and builds map markers', async () => {
  const center = { latitude: 31.23, longitude: 121.47 }
  const entries = [
    {
      place: { poiId: 'p-love', name: '红榜店', location: { latitude: 31.232, longitude: 121.47 } },
      meta: { status: 'visited' as const, verdict: 'love' as const, recommendedDishes: ['吊龙', '牛丸'], note: '必去' },
    },
    {
      place: { poiId: 'p-want', name: '想去店', location: { latitude: 31.231, longitude: 121.47 } },
      meta: { status: 'want' as const },
    },
    {
      place: { poiId: 'p-avoid', name: '避雷店', location: { latitude: 31.233, longitude: 121.47 } },
      meta: { status: 'visited' as const, verdict: 'avoid' as const },
    },
  ]
  const controller = createHomeController({ listFavoriteEntries: vi.fn().mockResolvedValue(entries) })

  const all = await controller.load(center, 5_000, 'all')
  expect(all).toMatchObject({
    status: 'ready',
    counts: { all: 3, want: 1, visited: 2, love: 1, avoid: 1 },
    items: [{ poiId: 'p-want' }, { poiId: 'p-love', dishesPreview: '吊龙 · 牛丸', notePreview: '必去' }, { poiId: 'p-avoid' }],
  })
  expect(all.markers).toHaveLength(3)
  expect(all.markers[0].callout.display).toBe('ALWAYS')

  const loveOnly = await controller.load(center, 5_000, 'love')
  expect(loveOnly).toMatchObject({
    status: 'ready',
    counts: { all: 3, want: 1, visited: 2, love: 1, avoid: 1 },
    items: [{ poiId: 'p-love', verdictBadge: '红榜' }],
  })
})

describe('home lightweight local snapshot cache', () => {
  function memoryStorage(): KeyValueStorage & { map: Map<string, unknown> } {
    const map = new Map<string, unknown>()
    return {
      map,
      getStorageSync: (key: string) => map.get(key),
      setStorageSync: (key: string, data: unknown) => { map.set(key, data) },
      removeStorageSync: (key: string) => { map.delete(key) },
    }
  }

  const sampleItem: HomeFavorite = {
    place: { poiId: 'p1', name: '缓存测试餐厅', location: { latitude: 31.23, longitude: 121.47 } },
    meta: { status: 'want' },
    distanceMeters: 220,
    poiId: 'p1',
    detailPath: '/pages/place-detail/index?v=1&poiId=p1',
    emoji: '🍲',
    distanceLabel: '220 米',
    statusLabel: '想去吃',
    verdictBadge: '想吃',
    dishesPreview: '',
    notePreview: '',
  }

  it('saves and reads a valid snapshot without persisting user GPS center', () => {
    const store = memoryStorage()
    const counts = { all: 1, want: 1, visited: 0, love: 0, avoid: 0 }

    saveHomeSnapshot({ radiusMeters: 3_000, statusFilter: 'want', items: [sampleItem], counts }, store, 1_000)

    const raw = store.map.get(HOME_SNAPSHOT_STORAGE_KEY) as Record<string, unknown>
    expect(raw).not.toHaveProperty('center')
    expect(readHomeSnapshot(store, 1_000 + 60_000)).toEqual({
      version: 1,
      savedAt: 1_000,
      radiusMeters: 3_000,
      statusFilter: 'want',
      items: [sampleItem],
      counts,
    })
  })

  it('invalidates and removes expired or corrupt snapshots and clears on demand', () => {
    const store = memoryStorage()
    const counts = { all: 1, want: 1, visited: 0, love: 0, avoid: 0 }

    saveHomeSnapshot({ radiusMeters: 0, statusFilter: 'all', items: [sampleItem], counts }, store, 1_000)
    expect(readHomeSnapshot(store, 1_000 + HOME_SNAPSHOT_TTL_MS + 1)).toBeUndefined()
    expect(store.map.has(HOME_SNAPSHOT_STORAGE_KEY)).toBe(false)

    store.setStorageSync(HOME_SNAPSHOT_STORAGE_KEY, { version: 99, bad: true })
    expect(readHomeSnapshot(store, 1_000)).toBeUndefined()
    expect(store.map.has(HOME_SNAPSHOT_STORAGE_KEY)).toBe(false)

    saveHomeSnapshot({ radiusMeters: 0, statusFilter: 'all', items: [sampleItem], counts }, store, 1_000)
    clearHomeSnapshot(store)
    expect(store.map.has(HOME_SNAPSHOT_STORAGE_KEY)).toBe(false)
  })

  it('formats and cycles single-pill home radius presets', () => {
    expect(formatHomeRadiusLabel(0)).toBe('全部范围')
    expect(formatHomeRadiusLabel(3_000)).toBe('3km内')

    expect(cycleHomeRadius(0)).toBe(1_000)
    expect(cycleHomeRadius(1_000)).toBe(3_000)
    expect(cycleHomeRadius(3_000)).toBe(5_000)
    expect(cycleHomeRadius(5_000)).toBe(10_000)
    expect(cycleHomeRadius(10_000)).toBe(0)
  })

  it('normalizes http favorite photos to https and omits photoUrl when absent', async () => {
    const center = { latitude: 31.23, longitude: 121.47 }
    const entries = [
      {
        place: {
          poiId: 'p-http',
          name: '老火锅',
          location: { latitude: 31.231, longitude: 121.47 },
          photos: ['http://store.is.autonavi.com/showpic/hp1.jpg'],
        },
        meta: { status: 'want' as const },
      },
      {
        place: { poiId: 'p-none', name: '巷子面馆', location: { latitude: 31.232, longitude: 121.47 } },
        meta: { status: 'want' as const },
      },
    ]
    const controller = createHomeController({ listFavoriteEntries: vi.fn().mockResolvedValue(entries) })
    const res = await controller.load(center, 5_000, 'all')

    expect(res).toMatchObject({
      status: 'ready',
      items: [
        { poiId: 'p-http', photoUrl: 'https://store.is.autonavi.com/showpic/hp1.jpg', emoji: '🍲' },
        { poiId: 'p-none', emoji: '🍜' },
      ],
    })
    expect(res.items[1].photoUrl).toBeUndefined()
  })
})
