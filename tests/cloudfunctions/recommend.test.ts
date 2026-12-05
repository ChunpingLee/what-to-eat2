import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Place } from '../../src/domain/favorites'
import type { RecommendationRequest } from '../../src/domain/recommendation'
import {
  createRecommendFeedbackHandler,
  createRecommendHandler,
  createLazyRouteTimesClient,
  main as recommendMain,
  type RecommendationItem,
  type RecommendationSearchClient,
  type RouteTimesClient,
} from '../../cloudfunctions/recommend/index'
import { createAmapDistanceClient, createAmapDistanceHttp, type DistanceTimesClient } from '../../cloudfunctions/place-routes/amap-distance'
import { createAmapRouteHttp, createAmapRoutesClient } from '../../cloudfunctions/place-routes/amap-routes'
import { main as placeRoutesMain } from '../../cloudfunctions/place-routes/index'
import { createAmapClient, createAmapHttp } from '../../cloudfunctions/place-search/amap-client'
import {
  appendDisplayItems,
  applyEnrichedPlaces,
  buildDrawerCtaText,
  buildFilterSummary,
  buildRecommendationInput,
  countActiveFilters,
  createRecommendationController,
  createRecommendationSubmitter,
  cycleRadiusValue,
  cycleTravelMode,
  formatBudgetQuickLabel,
  nextBudgetPreset,
  nextRadiusValue,
  pickRandomItem,
  rotateBatchItems,
  shouldAutoRefreshFilters,
  toDisplayItem,
  widenSuggest,
} from '../../miniprogram/pages/recommend/index'
import { RECOMMEND_SCENES, defaultSceneForHour } from '../../src/domain/recommend-scenes'
import { FIXED_RESTAURANT_CATEGORIES } from '../../src/domain/restaurant-categories'

const unlimitedLimiter = { acquire: vi.fn().mockResolvedValue(undefined) }

const center = { latitude: 31.23, longitude: 121.47 }
const request: RecommendationRequest = {
  category: '火锅', random: false, center, radiusMeters: 5_000,
  travelMode: 'walking', maxMinutes: 20, budget: { max: 120 },
}

function place(index: number, overrides: Partial<Place> = {}): Place {
  return {
    poiId: `p${String(index).padStart(2, '0')}`,
    name: `火锅店 ${index}`,
    location: { latitude: center.latitude + index * 0.0001, longitude: center.longitude },
    categories: ['餐饮服务', '火锅'],
    rating: 4.5,
    averageCost: 80,
    businessStatus: '营业中',
    ...overrides,
  }
}

function dependencies(items: Place[], travelMinutes: Array<number | undefined> = items.map(() => 10)) {
  const searchClient: RecommendationSearchClient = {
    search: vi.fn().mockResolvedValue({ items, sourceUpdatedAt: '2026-08-17T00:00:00.000Z', stale: false }),
  }
  const distanceClient: DistanceTimesClient = { times: vi.fn().mockResolvedValue(travelMinutes) }
  const routeClient: RouteTimesClient = { times: vi.fn().mockResolvedValue(travelMinutes) }
  return { searchClient, routeClient, distanceClient }
}

describe('recommend cloud function', () => {
  it('batch-queries distance times for at most twenty candidates when maxMinutes is set', async () => {
    const places = Array.from({ length: 30 }, (_, index) => place(index + 1)).reverse()
    const deps = dependencies(places, Array.from({ length: 20 }, () => 10))

    await createRecommendHandler(deps)(request)

    // 第一次：选定方式（20 家窗口，用于 maxMinutes 过滤与排序）；第二次：并行预取另一方式（chips 用）。
    expect(deps.distanceClient.times).toHaveBeenCalledTimes(2)
    expect(deps.distanceClient.times).toHaveBeenNthCalledWith(1,
      center,
      Array.from({ length: 20 }, (_, index) => place(index + 1).location),
      'walking',
    )
    expect(deps.distanceClient.times).toHaveBeenNthCalledWith(2,
      center,
      Array.from({ length: 20 }, (_, index) => place(index + 1).location),
      'driving',
    )
    // 步行/驾车不再走逐条路径规划（含限流），仅骑行需要。
    expect(deps.routeClient.times).not.toHaveBeenCalled()
  })

  it('shrinks the time window to the result page when maxMinutes is unset', async () => {
    const places = Array.from({ length: 30 }, (_, index) => place(index + 1)).reverse()
    const deps = dependencies(places, Array.from({ length: 10 }, () => 10))

    const result = await createRecommendHandler(deps)({ ...request, maxMinutes: undefined })

    expect(deps.distanceClient.times).toHaveBeenCalledTimes(2)
    expect(deps.distanceClient.times).toHaveBeenNthCalledWith(1,
      center,
      Array.from({ length: 10 }, (_, index) => place(index + 1).location),
      'walking',
    )
    expect(deps.distanceClient.times).toHaveBeenNthCalledWith(2,
      center,
      Array.from({ length: 10 }, (_, index) => place(index + 1).location),
      'driving',
    )
    // 无 maxMinutes 时 travelMinutes 不参与打分与过滤，排序与窗口收敛前完全一致。
    expect(result.items.map(item => item.place.poiId))
      .toEqual(Array.from({ length: 10 }, (_, index) => `p${String(index + 1).padStart(2, '0')}`))
  })

  it('hard-filters radius, preference and budget before routing', async () => {
    const inRange = place(1)
    const deps = dependencies([
      inRange,
      place(2, { categories: ['餐饮服务', '烧烤'], name: '烧烤店' }),
      place(3, { averageCost: 121 }),
      place(4, { averageCost: undefined }),
      place(6, { location: { latitude: 32, longitude: 121.47 } }),
    ], [10])

    const result = await createRecommendHandler(deps)(request)

    expect(result.items.map(item => item.place.poiId)).toEqual([inRange.poiId])
    expect(deps.distanceClient.times).toHaveBeenCalledWith(center, [inRange.location], 'walking')
  })

  it('does not filter on undocumented or unprovenanced business status values', async () => {
    const deps = dependencies([
      place(1, { businessStatus: '暂停营业' }),
      place(2, { businessStatus: '0' }),
      place(3, { businessStatus: undefined }),
    ], [10, 10, 10])

    const result = await createRecommendHandler(deps)(request)

    expect(result.items.map(item => item.place.poiId)).toEqual(['p01', 'p02', 'p03'])
  })

  it.each(FIXED_RESTAURANT_CATEGORIES)('uses shared aliases and search keyword for $label', async category => {
    const alias = category.aliases.find(value => value !== category.label) ?? category.aliases[0]
    const candidate = place(1, { name: `${alias}示例店`, categories: ['餐饮服务', alias], tags: [] })
    const deps = dependencies([candidate], [10])

    const result = await createRecommendHandler(deps)({ ...request, category: category.id })

    expect(result.items.map(item => item.place.poiId)).toEqual(['p01'])
    expect(deps.searchClient.search).toHaveBeenCalledWith(expect.objectContaining({ keywords: category.searchKeyword }))
    expect(result.items[0].reasons.join('')).toContain(category.label)
  })

  it('applies max minutes only to successful route times and keeps partial failures as unavailable', async () => {
    const deps = dependencies([place(1), place(2), place(3)], [12, undefined, 25])

    const result = await createRecommendHandler(deps)(request)

    expect(result.items).toHaveLength(2)
    expect(result.items.find(item => item.place.poiId === 'p01')).toMatchObject({
      travelMinutes: 12, walkingMinutes: 12, travelTimeUnavailable: false,
    })
    expect(result.items.find(item => item.place.poiId === 'p02')).toMatchObject({
      travelTimeUnavailable: true,
    })
    expect(result.items.find(item => item.place.poiId === 'p02')).not.toHaveProperty('travelMinutes')
    expect(result.items.find(item => item.place.poiId === 'p02')).not.toHaveProperty('walkingMinutes')
    expect(result.items.map(item => item.place.poiId)).not.toContain('p03')
  })

  it('reuses the selected mode batch time and prefetches the other mode in parallel', async () => {
    const deps = dependencies([place(1), place(2), place(3)])
    vi.mocked(deps.distanceClient.times).mockImplementation(async (_origin, destinations, mode) =>
      destinations.map(() => (mode === 'driving' ? 8 : 24)))

    const result = await createRecommendHandler(deps)({ ...request, travelMode: 'driving' })

    expect(vi.mocked(deps.distanceClient.times).mock.calls.map(call => call[2])).toEqual(['driving', 'walking'])
    expect(result.items).toHaveLength(3)
    for (const item of result.items) {
      expect(item).toMatchObject({ travelMinutes: 8, drivingMinutes: 8, walkingMinutes: 24 })
    }
  })

  it('computes bicycling per-item while batching both walking and driving chips in parallel', async () => {
    const deps = dependencies([place(1)])
    vi.mocked(deps.routeClient.times).mockImplementation(async (_origin, destinations, mode) =>
      destinations.map(() => (mode === 'bicycling' ? 18 : 24)))
    vi.mocked(deps.distanceClient.times).mockImplementation(async (_origin, destinations, mode) =>
      destinations.map(() => (mode === 'driving' ? 8 : 24)))

    const result = await createRecommendHandler(deps)({
      ...request, travelMode: 'bicycling', maxMinutes: undefined,
    })

    expect(vi.mocked(deps.routeClient.times).mock.calls.map(call => call[2])).toEqual(['bicycling'])
    expect(vi.mocked(deps.distanceClient.times).mock.calls.map(call => call[2])).toEqual(['walking', 'driving'])
    expect(result.items[0]).toMatchObject({ travelMinutes: 18, walkingMinutes: 24, drivingMinutes: 8 })
  })

  it('keeps distance results and never claims the time limit passed when the distance service fails', async () => {
    const deps = dependencies([place(1), place(2)])
    vi.mocked(deps.distanceClient.times).mockRejectedValue(new Error('upstream timeout: secret response'))

    const result = await createRecommendHandler(deps)(request)

    expect(result.items).toHaveLength(2)
    expect(result.items[0]).toMatchObject({ travelTimeUnavailable: true })
    expect(result.items[0]).not.toHaveProperty('travelMinutes')
    expect(result.items[0]).not.toHaveProperty('walkingMinutes')
    expect(result.items[0]).not.toHaveProperty('drivingMinutes')
    // 选定方式与 chips 预取共用距离测量服务：两次尝试都在并行阶段发出，失败后不追加请求。
    expect(deps.distanceClient.times).toHaveBeenCalledTimes(2)
    expect(deps.routeClient.times).not.toHaveBeenCalled()
  })

  it('never constructs the per-item route client for walking or driving requests', async () => {
    const deps = dependencies([place(1)])
    let factoryCalls = 0
    deps.routeClient = createLazyRouteTimesClient(() => {
      factoryCalls += 1
      throw new Error('route key missing')
    })

    await expect(createRecommendHandler(deps)(request)).resolves.toMatchObject({
      items: [{ place: { poiId: 'p01' }, travelMinutes: 10 }],
    })
    expect(factoryCalls).toBe(0)
  })

  it('falls back to distance ranking but keeps chips when the bicycling route client fails to construct', async () => {
    const deps = dependencies([place(1)])
    deps.routeClient = createLazyRouteTimesClient(() => {
      throw new Error('route key missing')
    })

    await expect(createRecommendHandler(deps)({ ...request, travelMode: 'bicycling' })).resolves.toMatchObject({
      items: [{ place: { poiId: 'p01' }, travelTimeUnavailable: true, walkingMinutes: 10, drivingMinutes: 10 }],
    })
  })

  it.each([
    { count: 0, expected: 0 },
    { count: 2, expected: 2 },
    { count: 14, expected: 10 },
  ])('returns $expected results for $count eligible candidates', async ({ count, expected }) => {
    const candidates = Array.from({ length: count }, (_, index) => place(index + 1))
    const deps = dependencies(candidates, candidates.slice(0, 20).map(() => 10))

    const result = await createRecommendHandler(deps)(request)

    expect(result.items).toHaveLength(expected)
    if (count === 0) {
      expect(deps.routeClient.times).not.toHaveBeenCalled()
      expect(deps.distanceClient.times).not.toHaveBeenCalled()
    }
  })

  it('returns the same order for the same input, including random mode', async () => {
    const candidates = [place(3), place(1), place(2)]
    const deps = dependencies(candidates, [10, 10, 10])
    const handler = createRecommendHandler(deps)
    const randomRequest = { ...request, category: undefined, random: true }

    const first = await handler(randomRequest)
    const second = await handler(randomRequest)

    expect(second.items.map(item => item.place.poiId)).toEqual(first.items.map(item => item.place.poiId))
    expect(deps.searchClient.search).toHaveBeenCalledWith(expect.objectContaining({ keywords: '', types: '050000' }))
  })

  it('rejects requests that have no preference mode or use invalid filters before external calls', async () => {
    const deps = dependencies([])
    const handler = createRecommendHandler(deps)

    await expect(handler({ ...request, category: undefined, random: false })).rejects.toMatchObject({
      code: 'INVALID_RECOMMENDATION_REQUEST', message: '推荐条件无效',
    })
    await expect(handler({ ...request, radiusMeters: 0 })).rejects.toMatchObject({
      code: 'INVALID_RECOMMENDATION_REQUEST', message: '推荐条件无效',
    })
    expect(deps.searchClient.search).not.toHaveBeenCalled()
  })

  it('forwards the requested page to search and keeps page one implicit', async () => {
    const places = Array.from({ length: 12 }, (_, index) => place(index + 1))
    const deps = dependencies(places, Array.from({ length: 12 }, () => 10))
    const handler = createRecommendHandler(deps)

    await handler({ ...request, page: 1 })
    expect(deps.searchClient.search).toHaveBeenCalledTimes(1)
    expect(deps.searchClient.search).toHaveBeenLastCalledWith(expect.not.objectContaining({ page: expect.anything() }))

    // 翻页累积读取：第 3 页请求会依次取第 1、2、3 页（前页来自缓存）。
    await handler({ ...request, page: 3 })
    expect(deps.searchClient.search).toHaveBeenCalledTimes(4)
    expect(deps.searchClient.search).toHaveBeenNthCalledWith(3, expect.objectContaining({ page: 2 }))
    expect(deps.searchClient.search).toHaveBeenNthCalledWith(4, expect.objectContaining({ page: 3 }))
  })

  it('continues the global ranking on later pages instead of skipping to the next search page', async () => {
    const places = Array.from({ length: 25 }, (_, index) => place(index + 1))
    const deps = dependencies(places, Array.from({ length: 20 }, () => 10))
    const handler = createRecommendHandler(deps)

    const first = await handler(request)
    const second = await handler({ ...request, page: 2 })

    expect(first.items.map(item => item.place.poiId))
      .toEqual(Array.from({ length: 10 }, (_, index) => `p${String(index + 1).padStart(2, '0')}`))
    expect(second.items.map(item => item.place.poiId))
      .toEqual(Array.from({ length: 10 }, (_, index) => `p${String(index + 11).padStart(2, '0')}`))
  })

  it.each([
    { count: 25, hasMore: true },
    { count: 9, hasMore: false },
  ])('reports hasMore $hasMore for a search page of $count items', async ({ count, hasMore }) => {
    const places = Array.from({ length: count }, (_, index) => place(index + 1))
    const deps = dependencies(places, places.slice(0, 20).map(() => 10))

    const result = await createRecommendHandler(deps)(request)

    expect(result.hasMore).toBe(hasMore)
  })

  function budgetFilteredSearch(pages: Place[][]): RecommendationSearchClient {
    const meta = { sourceUpdatedAt: '2026-08-17T00:00:00.000Z', stale: false }
    return {
      search: vi.fn(async (query: { page?: number }) =>
        ({ ...meta, items: pages[(query.page ?? 1) - 1] ?? [] })),
    }
  }

  it('keeps fetching search pages until the filtered pool fills the result window', async () => {
    // 满页搜索结果被预算硬过滤到只剩少数可展示候选：窗口 [0,10) 靠追加搜索页凑满。
    const overBudget = { averageCost: 300 }
    const firstPage = Array.from({ length: 25 }, (_, index) => place(index + 1, index < 5 ? {} : overBudget))
    const secondPage = Array.from({ length: 25 }, (_, index) => place(index + 26, index < 5 ? {} : overBudget))
    const deps = dependencies([])
    deps.searchClient = budgetFilteredSearch([firstPage, secondPage])

    const result = await createRecommendHandler(deps)({ ...request, maxMinutes: undefined })

    expect(deps.searchClient.search).toHaveBeenCalledTimes(2)
    expect(deps.searchClient.search).toHaveBeenNthCalledWith(2, expect.objectContaining({ page: 2 }))
    expect(result.items).toHaveLength(10)
    expect(result.hasMore).toBe(true)
  })

  it('returns the remaining candidates and stops when the search source is exhausted', async () => {
    const overBudget = { averageCost: 300 }
    const firstPage = Array.from({ length: 25 }, (_, index) => place(index + 1, index < 6 ? {} : overBudget))
    const deps = dependencies([])
    deps.searchClient = budgetFilteredSearch([firstPage, [place(26)]])

    const result = await createRecommendHandler(deps)({ ...request, maxMinutes: undefined })

    expect(deps.searchClient.search).toHaveBeenCalledTimes(2)
    expect(result.items).toHaveLength(7)
    expect(result.hasMore).toBe(false)
  })

  it('stops reporting hasMore once the last requestable page is reached', async () => {
    const places = Array.from({ length: 95 }, (_, index) => place(index + 1))
    const deps = dependencies(places)

    const result = await createRecommendHandler(deps)({ ...request, page: 10 })

    expect(result.items).toHaveLength(5)
    expect(result.hasMore).toBe(false)
  })

  it.each([0, 1.5, 11])('rejects out-of-range page %s before external calls', async page => {
    const deps = dependencies([])

    await expect(createRecommendHandler(deps)({ ...request, page })).rejects.toMatchObject({
      code: 'INVALID_RECOMMENDATION_REQUEST', message: '推荐条件无效',
    })
    expect(deps.searchClient.search).not.toHaveBeenCalled()
  })

  it('rejects invalid excludePoiIds before external calls', async () => {
    const deps = dependencies([])
    const handler = createRecommendHandler(deps)

    await expect(handler({ ...request, excludePoiIds: [''] })).rejects.toMatchObject({
      code: 'INVALID_RECOMMENDATION_REQUEST',
    })
    await expect(handler({
      ...request,
      excludePoiIds: Array.from({ length: 201 }, (_, index) => `p${index}`),
    })).rejects.toMatchObject({
      code: 'INVALID_RECOMMENDATION_REQUEST',
    })
    expect(deps.searchClient.search).not.toHaveBeenCalled()
  })

  it('excludes already-shown poiIds via excludePoiIds and returns a full 10-item page without duplicates', async () => {
    const meta = { sourceUpdatedAt: '2026-08-17T00:00:00.000Z', stale: false }
    // 第 1 页 25 条，第 2 页夹杂与第 1 页重叠的门店以及评分更高的门店（模拟高德分页重叠/排名变动）。
    const page1 = Array.from({ length: 25 }, (_, index) => place(index + 1))
    const page2 = [
      ...Array.from({ length: 10 }, (_, index) => place(index + 1, { rating: 4.9 })),
      ...Array.from({ length: 15 }, (_, index) => place(index + 26, { rating: 4.8 })),
    ]
    const deps = dependencies([])
    deps.searchClient = {
      search: vi.fn(async (query: { page?: number }) => ({
        ...meta,
        items: (query.page ?? 1) === 2 ? page2 : page1,
      })),
    }
    vi.mocked(deps.distanceClient.times).mockImplementation(async (_origin, destinations) =>
      destinations.map(() => 10))
    const handler = createRecommendHandler(deps)

    const first = await handler({ ...request, page: 1 })
    expect(first.items).toHaveLength(10)
    const firstIds = first.items.map(item => item.place.poiId)

    const second = await handler({ ...request, page: 2, excludePoiIds: firstIds })
    expect(second.items).toHaveLength(10)
    const secondIds = second.items.map(item => item.place.poiId)
    expect(new Set(secondIds).size).toBe(10)
    for (const id of secondIds) expect(firstIds).not.toContain(id)
    expect(second.hasMore).toBe(true)
  })

  it('tops up additional candidate slices when maxMinutes filters out initial candidates', async () => {
    const meta = { sourceUpdatedAt: '2026-08-17T00:00:00.000Z', stale: false }
    // p01..p25 为第 1 搜索页，p26..p30 为第 2 搜索页；前 20 名中仅 p01..p03 满足 15 分钟路程，其余 17 家超时。
    const page1 = Array.from({ length: 25 }, (_, index) => place(index + 1))
    const page2 = Array.from({ length: 5 }, (_, index) => place(index + 26))
    const deps = dependencies([])
    deps.searchClient = {
      search: vi.fn(async (query: { page?: number }) => ({
        ...meta,
        items: (query.page ?? 1) === 2 ? page2 : page1,
      })),
    }
    // 根据候选纬度识别编号：仅 p01..p03 与 p21..p27 路程 10 分钟（共 10 家达标），其余 25 分钟超限。
    vi.mocked(deps.distanceClient.times).mockImplementation(async (_origin, destinations) =>
      destinations.map(dest => {
        const index = Math.round((dest.latitude - center.latitude) / 0.0001)
        return (index <= 3 || (index >= 21 && index <= 27)) ? 10 : 25
      }))

    const result = await createRecommendHandler(deps)({ ...request, maxMinutes: 15 })
    expect(result.items).toHaveLength(10)
    expect(result.items.map(item => item.place.poiId)).toEqual([
      'p01', 'p02', 'p03', 'p21', 'p22', 'p23', 'p24', 'p25', 'p26', 'p27',
    ])
  })

  it('rejects a malformed cloud event without a naked TypeError', async () => {
    const database = { collection: vi.fn(), runTransaction: vi.fn() }
    const sdk = {
      SYMBOL_CURRENT_ENV: Symbol('current'),
      init: () => ({ database: () => database }),
    }

    let thrown: unknown
    try { recommendMain(undefined as never, {}, sdk as never) } catch (error) { thrown = error }
    expect(thrown).toMatchObject({
      name: 'RecommendationRequestError', code: 'INVALID_RECOMMENDATION_REQUEST',
    })
  })
})

describe('Amap route client', () => {
  it('uses V5 cost for walking/driving and the V4 response contract for bicycling', async () => {
    const fetcher = vi.fn().mockImplementation(async (input: string) => {
      const path = new URL(input).pathname
      return path === '/v4/direction/bicycling'
        ? { ok: true, json: async () => ({ errcode: 0, data: { paths: [{ duration: 601 }] } }) }
        : { ok: true, json: async () => ({ status: '1', route: { paths: [{ cost: { duration: '601' } }] } }) }
    })
    const client = createAmapRoutesClient({ key: 'server-only', http: createAmapRouteHttp(fetcher as never), limiter: unlimitedLimiter })

    await expect(client.times(center, [place(1).location], 'walking')).resolves.toEqual([11])
    await expect(client.times(center, [place(1).location], 'bicycling')).resolves.toEqual([11])
    await expect(client.times(center, [place(1).location], 'driving')).resolves.toEqual([11])

    expect(fetcher.mock.calls.map(call => new URL(call[0] as string).pathname)).toEqual([
      '/v5/direction/walking', '/v4/direction/bicycling', '/v5/direction/driving',
    ])
    for (const [input] of [fetcher.mock.calls[0], fetcher.mock.calls[2]]) {
      const params = new URL(input as string).searchParams
      expect(params.get('key')).toBe('server-only')
      expect(params.get('origin')).toBe('121.47,31.23')
      expect(params.get('destination')).toBe('121.47,31.2301')
      expect(params.get('show_fields')).toBe('cost')
    }
    expect(new URL(fetcher.mock.calls[1][0] as string).searchParams.has('show_fields')).toBe(false)
  })

  it('wraps malformed place-routes events instead of leaking TypeError', async () => {
    const sdk = {
      SYMBOL_CURRENT_ENV: Symbol('current'),
      init: () => ({ database: () => ({ runTransaction: vi.fn() }) }),
    }

    await expect(placeRoutesMain(undefined as never, {}, sdk as never)).rejects.toMatchObject({
      name: 'AmapRoutesError', code: 'AMAP_ROUTES_UNAVAILABLE',
    })
  })

  it('represents one failed destination as unavailable without discarding successful routes', async () => {
    const http = vi.fn()
      .mockResolvedValueOnce({ status: '1', route: { paths: [{ cost: { duration: '60' } }] } })
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({ status: '1', route: { paths: [{ cost: { duration: '120' } }] } })
    const client = createAmapRoutesClient({ key: 'server-only', http, limiter: unlimitedLimiter })

    await expect(client.times(center, [place(1).location, place(2).location, place(3).location], 'walking'))
      .resolves.toEqual([1, undefined, 2])
  })

  it('throws a safe error without upstream details when every destination fails', async () => {
    const client = createAmapRoutesClient({
      key: 'server-only',
      http: vi.fn().mockResolvedValue({ status: '0', info: 'INVALID_USER_KEY', infocode: '10001' }),
      limiter: unlimitedLimiter,
    })

    await expect(client.times(center, [place(1).location], 'walking')).rejects.toMatchObject({
      code: 'AMAP_ROUTES_UNAVAILABLE', message: '路线时间暂时无法计算',
    })
    await expect(client.times(center, [place(1).location], 'walking')).rejects.not.toThrow('INVALID_USER_KEY')
  })
})

describe('Amap distance client', () => {
  it('batch-measures driving and walking times in the inverted origins/destination form', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({
      status: '1',
      results: [{ origin_id: '1', duration: '601' }, { origin_id: '2', duration: '120' }],
    }) })
    const client = createAmapDistanceClient({ key: 'server-only', http: createAmapDistanceHttp(fetcher as never) })

    await expect(client.times(center, [place(1).location, place(2).location], 'driving')).resolves.toEqual([11, 2])
    await expect(client.times(center, [place(1).location], 'walking')).resolves.toEqual([11])

    expect(fetcher.mock.calls.map(call => new URL(call[0] as string).pathname)).toEqual(['/v3/distance', '/v3/distance'])
    const driving = new URL(fetcher.mock.calls[0][0] as string).searchParams
    // 餐厅列表作为 origins、用户位置作为 destination（多起点 → 单终点的接口形态）。
    expect(driving.get('key')).toBe('server-only')
    expect(driving.get('origins')).toBe('121.47,31.2301|121.47,31.2302')
    expect(driving.get('destination')).toBe('121.47,31.23')
    expect(driving.get('type')).toBe('1')
    expect(new URL(fetcher.mock.calls[1][0] as string).searchParams.get('type')).toBe('3')
  })

  it('maps results back by origin_id and treats per-origin failures as unavailable', async () => {
    const client = createAmapDistanceClient({
      key: 'server-only',
      http: vi.fn().mockResolvedValue({
        status: '1',
        results: [
          { origin_id: '3', duration: 60 },
          { origin_id: '1', duration: '120' },
          { origin_id: '2', info: 'OUT_OF_SERVICE' },
        ],
      }),
    })

    await expect(client.times(center, [place(1).location, place(2).location, place(3).location], 'walking'))
      .resolves.toEqual([2, undefined, 1])
  })

  it('skips the HTTP call for an empty destination list', async () => {
    const http = vi.fn()
    const client = createAmapDistanceClient({ key: 'server-only', http })

    await expect(client.times(center, [], 'driving')).resolves.toEqual([])
    expect(http).not.toHaveBeenCalled()
  })

  it('rejects with a safe error when the API rejects the whole call', async () => {
    const client = createAmapDistanceClient({
      key: 'server-only',
      http: vi.fn().mockResolvedValue({ status: '0', info: 'INVALID_USER_KEY', infocode: '10001' }),
    })

    await expect(client.times(center, [place(1).location], 'driving')).rejects.toMatchObject({
      name: 'SafeError', code: 'AMAP_UNAVAILABLE', message: 'Place travel times are temporarily unavailable',
    })
    await expect(client.times(center, [place(1).location], 'driving')).rejects.not.toThrow('INVALID_USER_KEY')
  })

  it('rejects when every origin lacks a usable duration', async () => {
    const client = createAmapDistanceClient({
      key: 'server-only',
      http: vi.fn().mockResolvedValue({ status: '1', results: [{ origin_id: '1', info: 'OUT_OF_SERVICE' }] }),
    })

    await expect(client.times(center, [place(1).location], 'walking')).rejects.toMatchObject({
      code: 'AMAP_UNAVAILABLE',
    })
  })

  it('wraps transport failures without leaking the request URL or key', async () => {
    const fetcher = vi.fn()
      .mockRejectedValue(new Error('request failed for https://restapi.amap.com/v3/distance?key=secret'))
    const client = createAmapDistanceClient({ key: 'server-only', http: createAmapDistanceHttp(fetcher as never) })

    await expect(client.times(center, [place(1).location], 'driving')).rejects.toMatchObject({
      code: 'AMAP_UNAVAILABLE',
    })
    await expect(client.times(center, [place(1).location], 'driving')).rejects.not.toThrow('secret')
  })

  it('requires the Amap key at construction time', () => {
    vi.stubEnv('AMAP_WEB_KEY', '')
    try {
      expect(() => createAmapDistanceClient()).toThrow(
        expect.objectContaining({ name: 'SafeError', code: 'AMAP_NOT_CONFIGURED' }),
      )
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('recommendation place search adapter', () => {
  it('supports coordinate-only nearby search without sending an invalid empty region restriction', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ status: '1', pois: [] }) })
    const client = createAmapClient({ key: 'server-only', http: createAmapHttp(fetcher as never) })

    await client.search({ keywords: '餐饮服务', center, city: '', radiusMeters: 5_000 })

    const params = new URL(fetcher.mock.calls[0][0] as string).searchParams
    expect(params.has('region')).toBe(false)
    expect(params.has('city_limit')).toBe(false)
    expect(params.get('page_size')).toBe('25')
  })

  it('searches no-preference queries by restaurant typecode instead of fuzzy keywords', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ status: '1', pois: [] }) })
    const client = createAmapClient({ key: 'server-only', http: createAmapHttp(fetcher as never) })

    await client.search({ keywords: '', types: '050000', center, city: '', radiusMeters: 5_000 })

    const params = new URL(fetcher.mock.calls[0][0] as string).searchParams
    expect(params.has('keywords')).toBe(false)
    expect(params.get('types')).toBe('050000')
  })

  it('sends the v5 page_num parameter only for pages after the first', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ status: '1', pois: [] }) })
    const client = createAmapClient({ key: 'server-only', http: createAmapHttp(fetcher as never) })
    const baseQuery = { keywords: '火锅', center, city: '', radiusMeters: 5_000 }

    await client.search(baseQuery)
    await client.search({ ...baseQuery, page: 1 })
    await client.search({ ...baseQuery, page: 3 })

    const keys = fetcher.mock.calls.map(call => new URL(call[0] as string).searchParams)
    expect(keys[0].has('page_num')).toBe(false)
    expect(keys[1].has('page_num')).toBe(false)
    expect(keys[2].get('page_num')).toBe('3')
  })

  it('ships coordinate-only search and twenty-five candidates in the deployable place-search build', async () => {
    const compiledPath = resolve(process.cwd(), 'cloudfunctions/place-search/dist/cloudfunctions/place-search/amap-client.js')
    const compiled = require(compiledPath) as typeof import('../../cloudfunctions/place-search/amap-client')
    const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ status: '1', pois: [] }) })
    const client = compiled.createAmapClient({ key: 'server-only', http: compiled.createAmapHttp(fetcher as never) })

    await client.search({ keywords: '餐饮服务', center, city: '', radiusMeters: 5_000 })

    const params = new URL(fetcher.mock.calls[0][0] as string).searchParams
    expect(params.has('region')).toBe(false)
    expect(params.has('city_limit')).toBe(false)
    expect(params.get('page_size')).toBe('25')
  })
})

describe('recommendation page contract', () => {
  const root = join(__dirname, '../..')
  const read = (path: string) => readFileSync(join(root, path), 'utf8')

  it('exposes every recommendation filter, explicit unavailable-time state, favorite and navigation actions', () => {
    const page = read('miniprogram/pages/recommend/index.wxml')
    const script = read('miniprogram/pages/recommend/index.ts')
    const cloud = read('miniprogram/services/cloud.ts')

    expect(page).toContain('今天想吃什么')
    expect(page).toContain('或输入关键词')
    expect(page).toContain('随便')
    expect(page).toContain('预算')
    expect(script).toContain('[1_000, 3_000, 5_000, 10_000]')
    expect(script).toContain('`${value / 1_000} 公里`')
    expect(script).toContain("{ label: '步行', value: 'walking' }")
    expect(script).toContain("{ label: '骑行', value: 'bicycling' }")
    expect(script).toContain("{ label: '驾车', value: 'driving' }")
    expect(page).toContain('最长路程')
    expect(page).toContain('出行时间未计算')
    expect(page).toContain('travel-chip')
    expect(script).toContain('walkingMinutes')
    expect(script).toContain('drivingMinutes')
    expect(page).toContain('wx:for="{{item.reasons}}"')
    expect(page).toContain('bindtap="onAddFavorite"')
    expect(page).toContain('bindtap="onOpenLocation"')
    expect(page).toContain('bindtap="onManualLocation"')
    expect(page).toContain('wx:key="poiId"')
    expect(script).toContain('chooseManualLocation')
    expect(script).toContain('FIXED_RESTAURANT_CATEGORIES')
    expect(page).toContain('disabled="{{status === \'loading\'}}"')
    expect(cloud).toContain("name: 'recommend'")
    expect(page).toContain('bindtap="onRetryLoadMore"')
    expect(page).toContain('没有更多了')
    expect(script).toContain('onReachBottom')
    expect(page).toContain('bindtap="onWidenRadius"')
  })

  it('navigates to place-detail when tapping TOP1 or list recommendation cards while stopping button bubbling', () => {
    const page = read('miniprogram/pages/recommend/index.wxml')
    const script = read('miniprogram/pages/recommend/index.ts')

    expect(page).toContain('class="top1" hover-class="card-tap-hover" data-url="{{item.detailPath}}" bindtap="onOpenDetail"')
    expect(page).toContain('class="r-card" hover-class="card-tap-hover" data-url="{{item.detailPath}}" bindtap="onOpenDetail"')
    expect(page).toContain('class="top1-actions" hover-stop-propagation catchtap="onStopPropagation"')
    expect(page).toContain('class="r-actions" hover-stop-propagation catchtap="onStopPropagation"')
    expect(page).toContain('catchtap="onDismissItem"')
    expect(script).toContain('onOpenDetail')
    expect(script).toContain('wx.navigateTo')
  })

  it('keeps expressions legal for WXML and keeps the Amap key out of the mini-program package', () => {
    const page = read('miniprogram/pages/recommend/index.wxml')
    const clientBundle = [
      read('miniprogram/pages/recommend/index.ts'), page, read('miniprogram/services/cloud.ts'),
    ].join('\n')

    expect(page).not.toMatch(/\.(includes|map|filter|find)\s*\(/)
    expect(page).not.toMatch(/=>/)
    expect(clientBundle).not.toContain('AMAP_WEB_KEY')
    expect(clientBundle).not.toContain('restapi.amap.com')
  })
})

describe('recommendation page controller', () => {
  const result = {
    items: [], stale: false, sourceUpdatedAt: '2026-08-17T00:00:00.000Z',
  }
  const input = {
    category: '火锅', random: false, radiusMeters: 5_000,
    travelMode: 'walking' as const, maxMinutes: 30,
  }

  it('ignores an older recommendation response that completes after the latest intent', async () => {
    let resolveFirst!: (value: typeof result) => void
    let resolveSecond!: (value: typeof result) => void
    const first = new Promise<typeof result>(resolve => { resolveFirst = resolve })
    const second = new Promise<typeof result>(resolve => { resolveSecond = resolve })
    const recommend = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second)
    const controller = createRecommendationController({ recommendPlaces: recommend })

    const olderIntent = controller.beginIntent()
    const older = controller.locateAndRecommend(olderIntent, input, async () => center)
    await vi.waitFor(() => expect(recommend).toHaveBeenCalledTimes(1))
    const newerIntent = controller.beginIntent()
    const newer = controller.locateAndRecommend(newerIntent, { ...input, category: '烧烤' }, async () => center)
    await vi.waitFor(() => expect(recommend).toHaveBeenCalledTimes(2))
    resolveSecond(result)
    await expect(newer).resolves.toMatchObject({ status: 'success', result })
    resolveFirst(result)
    await expect(older).resolves.toBeUndefined()
  })

  it('ignores an older location failure after a newer request succeeds', async () => {
    let rejectOldLocation!: (error: Error) => void
    const oldLocation = new Promise<typeof center>((_resolve, reject) => { rejectOldLocation = reject })
    const recommend = vi.fn().mockResolvedValue(result)
    const controller = createRecommendationController({ recommendPlaces: recommend })

    const older = controller.locateAndRecommend(controller.beginIntent(), input, () => oldLocation)
    const newer = controller.locateAndRecommend(controller.beginIntent(), input, async () => center)
    await expect(newer).resolves.toMatchObject({ status: 'success' })
    rejectOldLocation(new Error('permission denied'))
    await expect(older).resolves.toBeUndefined()
  })

  it('snapshots the selected filters before asynchronous location starts', () => {
    const form = {
      preferenceMode: 'category' as const, category: '火锅', keywords: '', budgetMin: '', budgetMax: '120',
      maxMinutes: '30', radiusMeters: 5_000, travelMode: 'walking' as const,
    }
    const snapshot = buildRecommendationInput(form)
    form.category = '烧烤'
    form.budgetMax = '300'
    form.radiusMeters = 10_000

    expect(snapshot).toEqual({
      category: '火锅', random: false, budget: { min: undefined, max: 120 },
      maxMinutes: 30, radiusMeters: 5_000, travelMode: 'walking',
    })
  })

  it('maps the no-preference default to an all-restaurants request', () => {
    const input = buildRecommendationInput({
      preferenceMode: 'any', category: 'hotpot', keywords: '', budgetMin: '', budgetMax: '',
      maxMinutes: '', radiusMeters: 5_000, travelMode: 'driving',
    })

    expect(input).toEqual({ random: true, radiusMeters: 5_000, travelMode: 'driving' })
  })

  it('summarizes active filters for the collapsed filter bar', () => {
    const defaults = {
      preferenceMode: 'any' as const, category: 'hotpot', keywords: '', budgetMin: '', budgetMax: '',
      maxMinutes: '', radiusMeters: 5_000, travelMode: 'driving' as const,
    }
    expect(buildFilterSummary(defaults)).toBe('不限品类 · 5公里 · 驾车')
    expect(buildFilterSummary({ ...defaults, preferenceMode: 'category', maxMinutes: '30' })).toBe('火锅 · 5公里 · 驾车 · ≤30分钟')
    expect(buildFilterSummary({ ...defaults, preferenceMode: 'keywords', keywords: ' 潮汕牛肉火锅 ', budgetMin: '50', budgetMax: '100' }))
      .toBe('“潮汕牛肉火锅” · 5公里 · 驾车 · 人均50-100元')
    expect(buildFilterSummary({ ...defaults, preferenceMode: 'random', radiusMeters: 10_000, travelMode: 'walking' as const }))
      .toBe('随便吃 · 10公里 · 步行')
  })

  it('allows only one cloud invocation while a submit is pending', async () => {
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    const callCloud = vi.fn().mockReturnValue(pending)
    const submitter = createRecommendationSubmitter()

    const first = submitter.run(callCloud)
    const duplicate = submitter.run(callCloud)

    expect(callCloud).toHaveBeenCalledOnce()
    await expect(duplicate).resolves.toBeUndefined()
    finish()
    await first
    await submitter.run(callCloud)
    expect(callCloud).toHaveBeenCalledTimes(2)
  })

  it('returns the resolved center with a successful recommendation for later pages', async () => {
    const recommend = vi.fn().mockResolvedValue(result)
    const controller = createRecommendationController({ recommendPlaces: recommend })

    await expect(controller.locateAndRecommend(controller.beginIntent(), input, async () => center))
      .resolves.toMatchObject({ status: 'success', center })
  })

  it('suggests the next larger radius only when a short page ends the results', () => {
    expect(nextRadiusValue(1_000)).toBe(3_000)
    expect(nextRadiusValue(10_000)).toBe(0)
    // 不足整数页且无法再翻页 → 建议扩大半径。
    expect(widenSuggest(false, 6, 5_000)).toBe(10_000)
    expect(widenSuggest(false, 15, 3_000)).toBe(5_000)
    // 整数页收尾、还能翻页、空结果或已是最大半径 → 不建议。
    expect(widenSuggest(false, 20, 3_000)).toBe(0)
    expect(widenSuggest(true, 6, 5_000)).toBe(0)
    expect(widenSuggest(false, 0, 5_000)).toBe(0)
    expect(widenSuggest(false, 6, 10_000)).toBe(0)
  })

  it('appends the next page without duplicates and continues rank numbering', () => {
    const rankedItem = (index: number): RecommendationItem => ({
      place: place(index),
      distanceMeters: 300,
      travelMinutes: 8,
      travelTimeUnavailable: false,
      score: 80,
      reasons: ['距离近'],
    })
    const ctx = { maxMinutes: 30, radiusMeters: 5_000, travelMode: 'walking' as const }
    const existing = [rankedItem(1), rankedItem(2)].map((item, index) => toDisplayItem(item, index, ctx))

    const added = appendDisplayItems(existing, [rankedItem(2), rankedItem(3)], ctx)

    expect(added.map(item => item.place.poiId)).toEqual(['p03'])
    expect(added[0].rankIndex).toBe(2)
    expect(added[0].proximityLabel).toBe('路程 8 分钟')
  })
})

describe('M3 scenes, personal feedback, and 10s picker', () => {
  it('selects sensible default scenes by time of day', () => {
    expect(defaultSceneForHour(12)).toBe('quick_lunch')
    expect(defaultSceneForHour(19)).toBe('treat')
    expect(defaultSceneForHour(23)).toBe('late_night')
    expect(defaultSceneForHour(15)).toBe('blind_box')
  })

  it('excludes avoided and dismissed places, boosts love/want favorites, and supports from_favorites scene', async () => {
    const pAvoid = place(1, { name: '避雷火锅' })
    const pDismissed = place(2, { name: '今天不想吃火锅' })
    const pLove = place(3, { name: '红榜火锅' })
    const pPlain = place(4, { name: '普通火锅' })
    const deps = dependencies([pAvoid, pDismissed, pLove, pPlain], [10, 10])
    const handler = createRecommendHandler({
      ...deps,
      userContext: {
        loadPersonalContext: async () => ({
          favorites: [
            { place: pAvoid, meta: { status: 'visited', verdict: 'avoid' } },
            { place: pLove, meta: { status: 'visited', verdict: 'love' } },
          ],
          dismissedPoiIds: new Set(['p02']),
        }),
      },
    })

    const res = await handler(request)
    expect(res.items.map(item => item.place.poiId)).toEqual(['p03', 'p04'])
    expect(res.items[0].reasons).toContain('你的红榜心头好')

    const favOnly = await handler({
      scene: 'from_favorites',
      center,
      radiusMeters: 5_000,
      travelMode: 'walking',
    })
    expect(favOnly.items.map(item => item.place.poiId)).toEqual(['p03'])
  })

  it('records dismiss and pick feedback events under account lock', async () => {
    const writes: Array<{ collection: string; body: Record<string, unknown> }> = []
    const database = {
      runTransaction: async <T>(cb: (tx: unknown) => Promise<T>) => cb({
        collection: (name: string) => ({
          doc: () => ({
            get: async () => ({ data: name === 'users' ? [{ status: 'active' }] : undefined }),
            set: async (body: Record<string, unknown>) => {
              expect(body).not.toHaveProperty('_id')
              writes.push({ collection: name, body })
            },
            remove: async () => undefined,
          }),
        }),
      }),
    }
    const feedback = createRecommendFeedbackHandler({
      getOpenId: () => 'u1',
      database: database as never,
      now: () => 1_700_000_000_000,
    })

    await expect(feedback({ action: 'dismiss', poiId: 'p01', scene: 'treat' })).resolves.toEqual({ dismissed: 'p01' })
    await expect(feedback({ action: 'pick', poiId: 'p03', scene: 'treat' })).resolves.toEqual({ picked: 'p03' })
    expect(writes).toHaveLength(2)
    expect(writes[0].body).toMatchObject({ _openid: 'u1', poiId: 'p01', action: 'dismiss', scene: 'treat' })
    expect(writes[0].body.expiresAt).toBeTypeOf('string')
  })

  it('picks a random restaurant avoiding immediate repeat and applies enriched place summaries', () => {
    const ctx = { maxMinutes: 30, radiusMeters: 5_000, travelMode: 'walking' as const }
    const d1 = toDisplayItem({ place: place(1), distanceMeters: 100, travelMinutes: 3, travelTimeUnavailable: false, score: 80, reasons: [] }, 0, ctx)
    const d2 = toDisplayItem({ place: place(2), distanceMeters: 200, travelMinutes: 5, travelTimeUnavailable: false, score: 75, reasons: [] }, 1, ctx)

    expect(pickRandomItem([d1, d2], 'p01', () => 0)?.poiId).toBe('p02')

    const applied = applyEnrichedPlaces([d1, d2], [{
      ...place(1),
      enrichment: {
        signatureDishes: ['毛肚', '鲜鸭血'],
        flavorTags: ['麻辣'],
        sceneTags: ['朋友小聚'],
        oneLiner: '锅底香辣过瘾',
        enrichedAt: '2026-12-04T00:00:00.000Z',
      },
    }])
    expect(applied[0].oneLiner).toBe('锅底香辣过瘾')
    expect(applied[0].signatureDishes).toEqual(['毛肚', '鲜鸭血'])
    expect(applied[1].signatureDishes).toEqual([])
  })

  it.each(
    RECOMMEND_SCENES.filter(scene => !scene.fromFavorites),
  )('queries Amap by typecode without multi-word keywords for scene $id', async scene => {
    const plainPlace = place(1, { name: '街角小馆', categories: ['餐饮服务', '中餐厅'], tags: [] })
    const deps = dependencies([plainPlace], [10])

    const result = await createRecommendHandler(deps)({
      scene: scene.id,
      random: Boolean(scene.useRestaurantTypecode),
      center,
      radiusMeters: 5_000,
      travelMode: 'driving',
    })

    expect(deps.searchClient.search).toHaveBeenCalledWith(expect.objectContaining({
      keywords: '',
      types: scene.typecodes,
    }))
    expect(result.items.map(item => item.place.poiId)).toEqual(['p01'])
  })

  it('rotates top items to the end when switching batches', () => {
    const ctx = { maxMinutes: 30, radiusMeters: 5_000, travelMode: 'walking' as const }
    const items = [1, 2, 3, 4, 5].map((num, idx) =>
      toDisplayItem({ place: place(num), distanceMeters: 100 * num, travelTimeUnavailable: false, score: 80 - idx, reasons: [] }, idx, ctx))

    expect(rotateBatchItems(items, 3).map(item => item.poiId)).toEqual(['p04', 'p05', 'p01', 'p02', 'p03'])
  })

  it('validates filter readiness before auto-refreshing recommendations', () => {
    expect(shouldAutoRefreshFilters({ scene: 'treat', radiusMeters: 3_000, travelMode: 'walking' }, 'scene')).toBe(true)
    expect(shouldAutoRefreshFilters({ radiusMeters: 5_000, travelMode: 'driving', keywords: '' }, 'keywords')).toBe(false)
    expect(shouldAutoRefreshFilters({ radiusMeters: 5_000, travelMode: 'driving', keywords: '火锅' }, 'keywords')).toBe(true)
    expect(shouldAutoRefreshFilters({ radiusMeters: 5_000, travelMode: 'walking', maxMinutes: 0 }, 'scene')).toBe(false)
    expect(shouldAutoRefreshFilters({ radiusMeters: 5_000, travelMode: 'driving', budget: { min: 200, max: 100 } }, 'scene')).toBe(false)
    expect(shouldAutoRefreshFilters({ radiusMeters: 5_000, travelMode: 'driving', budget: { min: 50, max: 100 } }, 'scene')).toBe(true)
  })

  it('cycles quick radius, travel mode, and budget presets and tracks active filter badge & drawer CTA', () => {
    expect(cycleRadiusValue(1_000)).toBe(3_000)
    expect(cycleRadiusValue(3_000)).toBe(5_000)
    expect(cycleRadiusValue(5_000)).toBe(10_000)
    expect(cycleRadiusValue(10_000)).toBe(1_000)

    expect(cycleTravelMode('walking')).toBe('bicycling')
    expect(cycleTravelMode('bicycling')).toBe('driving')
    expect(cycleTravelMode('driving')).toBe('walking')

    expect(formatBudgetQuickLabel('', '')).toBe('预算不限')
    expect(formatBudgetQuickLabel('', '50')).toBe('¥50内')
    expect(formatBudgetQuickLabel('50', '100')).toBe('¥50-100')
    expect(formatBudgetQuickLabel('100', '')).toBe('¥100+')
    expect(formatBudgetQuickLabel('40', '80')).toBe('¥40-80')

    expect(nextBudgetPreset('', '').label).toBe('¥50内')
    expect(nextBudgetPreset('', '50').label).toBe('¥50-100')
    expect(nextBudgetPreset('50', '100').label).toBe('¥100+')
    expect(nextBudgetPreset('100', '').label).toBe('预算不限')
    expect(nextBudgetPreset('40', '80').label).toBe('预算不限')

    expect(countActiveFilters({
      preferenceMode: 'scene',
      category: 'hotpot',
      keywords: '',
      budgetMin: '',
      budgetMax: '',
      maxMinutes: '',
      radiusMeters: 5_000,
      travelMode: 'driving',
    })).toBe(0)

    expect(countActiveFilters({
      preferenceMode: 'category',
      category: 'hotpot',
      keywords: '',
      budgetMin: '30',
      budgetMax: '',
      maxMinutes: '25',
      radiusMeters: 3_000,
      travelMode: 'walking',
    })).toBe(3)

    expect(buildDrawerCtaText('loading', 0, false)).toBe('正在实时筛选…')
    expect(buildDrawerCtaText('ready', 10, true)).toBe('查看 10+ 家实时推荐')
    expect(buildDrawerCtaText('ready', 6, false)).toBe('查看 6 家实时推荐')
    expect(buildDrawerCtaText('empty', 0, false)).toBe('暂无匹配，调整条件试试')
    expect(buildDrawerCtaText('idle', 0, false)).toBe('查看推荐结果')
  })

  it('ships Plan A quick-filter bar and bottom drawer while keeping inputs free of reactive value bindings', () => {
    const page = readFileSync(join(__dirname, '../../miniprogram/pages/recommend/index.wxml'), 'utf8')

    expect(page).toContain('quick-bar')
    expect(page).toContain('drawer-sheet')
    expect(page).toContain('bindtap="onCycleRadius"')
    expect(page).toContain('bindtap="onCycleTravelMode"')
    expect(page).toContain('bindtap="onCycleBudgetPreset"')
    expect(page).toContain('bindtap="onResetFilters"')
    expect(page).toContain('onCloseFilters')
    expect(page).toContain('binderror="onPhotoError"')
    expect(page).not.toMatch(/<input[^>]*\bvalue=/)
  })

  it('upgrades http photo URLs to https and picks category cover emojis for no-photo items', () => {
    const ctx = { maxMinutes: 30, radiusMeters: 5_000, travelMode: 'walking' as const }
    const withHttpPhoto = toDisplayItem({
      place: place(1, { name: '老火锅', photos: ['http://store.is.autonavi.com/showpic/hotpot.jpg'] }),
      distanceMeters: 200,
      travelMinutes: 3,
      travelTimeUnavailable: false,
      score: 90,
      reasons: [],
    }, 0, ctx)
    expect(withHttpPhoto.photoUrl).toBe('https://store.is.autonavi.com/showpic/hotpot.jpg')
    expect(withHttpPhoto.coverEmoji).toBe('🍲')

    const noPhotoSushi = toDisplayItem({
      place: place(2, { name: '街角寿司', categories: ['日料'] }),
      distanceMeters: 300,
      travelMinutes: 5,
      travelTimeUnavailable: false,
      score: 85,
      reasons: [],
    }, 1, ctx)
    expect(noPhotoSushi.photoUrl).toBeUndefined()
    expect(noPhotoSushi.coverEmoji).toBe('🍣')
  })
})
