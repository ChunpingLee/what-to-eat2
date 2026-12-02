import { expect, it, vi } from 'vitest'
import { createHomeController } from '../../miniprogram/pages/home/controller'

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
