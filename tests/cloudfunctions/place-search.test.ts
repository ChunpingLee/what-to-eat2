import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  AMAP_DETAIL_CACHE_TTL_MS,
  AmapTimeoutError,
  createAmapClient,
  createAmapHttp,
  needsAmapDetailRefresh,
} from '../../cloudfunctions/place-search/amap-client'
import { cacheKeyFor, createCloudBaseSearchCache, createPlaceSearchService, createMemorySearchCache } from '../../cloudfunctions/place-search/cache'
import { main as placeSearchMain } from '../../cloudfunctions/place-search/index'
import {
  createCloudBasePublicPlaceStore,
  publicPlaceDocumentId,
} from '../../cloudfunctions/shared/public-places'
import { createSharePlaceHandler } from '../../cloudfunctions/share-place/index'

const query = {
  keywords: ' 店 ',
  center: { latitude: 31.23, longitude: 121.47 },
  city: ' 上海 ',
  radiusMeters: 5_000,
}
const DeployedSafeError = require('../../cloudfunctions/place-search/dist/src/shared/errors.js').SafeError as typeof Error

describe('place search cloud function', () => {
  it('initializes the deployed search function against the explicit CloudBase environment', async () => {
    const init = vi.fn().mockReturnValue({ database: () => ({
      collection: () => ({
        doc: () => ({ get: async () => ({ data: undefined }), set: async () => undefined }),
        where: () => ({ limit: () => ({ get: async () => ({ data: [] }) }) }),
      }),
    }) })
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    await placeSearchMain({} as never, {}, { SYMBOL_CURRENT_ENV: Symbol('unsupported'), init } as never).catch(() => undefined)
    errorLog.mockRestore()

    expect(init).toHaveBeenCalledWith({ env: 'cloud1-d9gwjmdaj73a7dc0d' })
  })

  it.each([
    {
      expectedStage: 'SDK_INIT',
      sdk: { SYMBOL_CURRENT_ENV: Symbol('current'), init: () => { throw new TypeError('private sdk detail') } },
      event: query,
      expectedCode: 'AMAP_UNAVAILABLE',
    },
    {
      expectedStage: 'DATABASE_INIT',
      sdk: {
        SYMBOL_CURRENT_ENV: Symbol('current'),
        init: () => ({ database: () => { throw new TypeError('private database detail') } }),
      },
      event: query,
      expectedCode: 'AMAP_UNAVAILABLE',
    },
    {
      expectedStage: 'ADAPTER_INIT',
      sdk: {
        SYMBOL_CURRENT_ENV: Symbol('current'),
        init: () => ({ database: () => ({ collection: () => { throw new TypeError('private adapter detail') } }) }),
      },
      event: query,
      expectedCode: 'AMAP_UNAVAILABLE',
    },
    {
      expectedStage: 'SERVICE_CALL',
      sdk: {
        SYMBOL_CURRENT_ENV: Symbol('current'),
        init: () => ({ database: () => ({
          collection: () => ({
            doc: () => ({ get: async () => ({ data: [] }), set: async () => undefined }),
            where: () => ({ limit: () => ({ get: async () => ({ data: [] }) }) }),
          }),
        }) }),
      },
      event: {},
      expectedCode: 'INVALID_SEARCH_QUERY',
    },
  ])('puts its build id and $expectedStage in the final safe error', async ({ expectedStage, sdk, event, expectedCode }) => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.stubEnv('AMAP_WEB_KEY', 'server-only')
    let thrown: unknown
    try {
      await placeSearchMain(event as never, {}, sdk as never)
    } catch (error) {
      thrown = error
    } finally {
      errorLog.mockRestore()
      vi.unstubAllEnvs()
    }

    expect(thrown).toMatchObject({ name: 'SafeError', code: expectedCode })
    expect(thrown).toBeInstanceOf(DeployedSafeError)
    const safe = thrown as Error
    expect(safe.message).toContain('place-search-20260818-shared-sdk-v6')
    expect(safe.message).toContain(expectedStage)
    expect(safe.stack).toContain(expectedStage)
    expect(`${safe.message}\n${safe.stack}`).not.toContain('private')
  })

  it('logs the unexpected module error code and detail for infrastructure failures without leaking them into the thrown error', async () => {
    const moduleError = Object.assign(
      new Error("Cannot find module '@cloudbase/node-sdk'"),
      { code: 'MODULE_NOT_FOUND' },
    )
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let thrown: unknown
    try {
      await placeSearchMain(query as never, {}, {
        SYMBOL_CURRENT_ENV: Symbol('current'),
        init: () => { throw moduleError },
      } as never)
    } catch (error) {
      thrown = error
    }
    const loggedCalls = [...errorLog.mock.calls]
    errorLog.mockRestore()

    const logged = loggedCalls[0]?.[0] as Record<string, unknown>
    expect(logged).toMatchObject({
      event: 'PLACE_SEARCH_FAILED',
      entryStage: 'SDK_INIT',
      errorCode: 'AMAP_UNAVAILABLE',
      platformErrorCode: 'MODULE_NOT_FOUND',
      unexpectedErrorName: 'Error',
      unexpectedErrorDetail: "Cannot find module '@cloudbase/node-sdk'",
    })
    const safe = thrown as Error
    expect(safe).toMatchObject({ name: 'SafeError', code: 'AMAP_UNAVAILABLE' })
    expect(`${safe.message}\n${safe.stack}`).not.toContain('Cannot find module')
  })

  it('uses the CloudBase server root document contract and reads object, array, and legacy cache shapes', async () => {
    const entry = {
      key: 'cache-key', cachedAt: 1_000,
      result: { items: [], sourceUpdatedAt: new Date(1_000).toISOString() },
    }
    let stored: unknown
    let returned: unknown = entry
    const cache = createCloudBaseSearchCache({
      collection: () => ({
        doc: () => ({
          get: async () => ({ data: returned }),
          set: async (body: typeof entry) => { stored = body },
        }),
      }),
    } as never)

    await cache.set(entry)
    expect(stored).toEqual(entry)
    await expect(cache.get(entry.key)).resolves.toEqual(entry)
    returned = [entry]
    await expect(cache.get(entry.key)).resolves.toEqual(entry)
    returned = { data: entry }
    await expect(cache.get(entry.key)).resolves.toEqual(entry)
  })

  it('rejects malformed cloud events as a safe validation error instead of TypeError', async () => {
    const service = createPlaceSearchService({
      client: { search: vi.fn() },
      cache: createMemorySearchCache(),
    })

    await expect(service.searchPlaces({} as typeof query)).rejects.toMatchObject({
      name: 'SafeError', code: 'INVALID_SEARCH_QUERY', message: 'Invalid place search query',
    })
  })

  it('accepts keyword-free typecode searches and caches them apart from keyword searches', async () => {
    const client = { search: vi.fn().mockResolvedValue([]) }
    const service = createPlaceSearchService({ client, cache: createMemorySearchCache() })
    const typeQuery = { ...query, keywords: '', types: '050000', city: '' }

    await expect(service.searchPlaces(typeQuery)).resolves.toMatchObject({ items: [], stale: false })
    expect(client.search).toHaveBeenCalledWith(expect.objectContaining({ types: '050000' }))

    const keywordQuery = { ...query, keywords: '餐饮服务', city: '' }
    expect(cacheKeyFor(typeQuery)).not.toBe(cacheKeyFor(keywordQuery))

    const rejecting = createPlaceSearchService({ client, cache: createMemorySearchCache() })
    await expect(rejecting.searchPlaces({ ...typeQuery, types: ' ' })).rejects.toMatchObject({ code: 'INVALID_SEARCH_QUERY' })
  })

  it('marks a cache read failure with a safe diagnostic stage', async () => {
    const service = createPlaceSearchService({
      client: { search: vi.fn() },
      cache: { get: vi.fn().mockRejectedValue(new TypeError('private SDK detail')), set: vi.fn() },
    })

    await expect(service.searchPlaces(query)).rejects.toMatchObject({
      name: 'SafeError', code: 'AMAP_UNAVAILABLE', diagnosticStage: 'CACHE_READ',
    })
    await expect(service.searchPlaces(query)).rejects.not.toThrow('private SDK detail')
  })

  it('reports a safe transport diagnostic without leaking the requested URL', async () => {
    const diagnostic = vi.fn()
    const transportError = new TypeError('request failed for https://restapi.amap.com/?key=secret')
    transportError.stack = 'TypeError\n    at request (/var/user/dist/cloudfunctions/shared/https-json.js:31:9)'
    const http = createAmapHttp(vi.fn().mockRejectedValue(transportError), diagnostic)

    await expect(http({
      key: 'secret', keywords: '店', location: '121.47,31.23', radius: 5_000,
      region: '上海', cityLimit: true, showFields: 'business,photos',
    })).rejects.toMatchObject({ code: 'AMAP_UNAVAILABLE' })

    expect(diagnostic).toHaveBeenCalledWith({
      event: 'AMAP_HTTP_FAILED', errorName: 'TypeError',
      source: '/var/user/dist/cloudfunctions/shared/https-json.js:31:9',
    })
    expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('secret')
    expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('restapi')
  })

  it('persists a normalized Amap result so share resolution reads the same public POI', async () => {
    const documents = new Map<string, Record<string, unknown>>()
    const database = publicPlacesDatabase(documents)
    const places = createCloudBasePublicPlaceStore(database as never)
    const item = {
      poiId: 'p1', name: '公开餐厅', address: '人民路 1 号',
      location: { latitude: 31.23, longitude: 121.47 }, categories: ['餐饮'],
    }
    const service = createPlaceSearchService({
      client: { search: vi.fn().mockResolvedValue([item]) },
      cache: createMemorySearchCache(),
      places,
      now: () => 1_000_000,
    })

    await expect(service.searchPlaces(query)).resolves.toMatchObject({ items: [item] })
    expect(documents.get(publicPlaceDocumentId('p1'))).toMatchObject({
      ...item, sourceUpdatedAt: new Date(1_000_000).toISOString(),
    })
    await expect(createSharePlaceHandler({ repo: places })({ v: 1, poiId: 'p1' }))
      .resolves.toEqual({ place: item })
  })

  it('returns fresh search results and emits only a safe warning when public POI persistence fails', async () => {
    const warning = vi.fn()
    const item = { poiId: 'p1', name: '店', location: query.center }
    const service = createPlaceSearchService({
      client: { search: vi.fn().mockResolvedValue([item]) },
      cache: createMemorySearchCache(),
      places: { upsertMany: vi.fn().mockRejectedValue(new Error('raw database detail')) },
      onPlacePersistenceWarning: warning,
      now: () => 1_000_000,
    })

    await expect(service.searchPlaces(query)).resolves.toMatchObject({ items: [item], stale: false })
    expect(warning).toHaveBeenCalledWith({ code: 'PUBLIC_PLACE_PERSIST_FAILED', failedCount: 1 })
    expect(JSON.stringify(warning.mock.calls)).not.toContain('raw database detail')
  })

  it('repairs a failed first persistence on a fresh cache hit so share becomes readable', async () => {
    const documents = new Map<string, Record<string, unknown>>()
    const durablePlaces = createCloudBasePublicPlaceStore(publicPlacesDatabase(documents) as never)
    const warning = vi.fn()
    let attempts = 0
    const places = {
      findPublicByPoiId: durablePlaces.findPublicByPoiId,
      async upsertMany(items: Parameters<typeof durablePlaces.upsertMany>[0], sourceUpdatedAt: string) {
        attempts += 1
        if (attempts === 1) throw new Error('transient database failure')
        await durablePlaces.upsertMany(items, sourceUpdatedAt)
      },
    }
    const item = { poiId: 'recover', name: '恢复店', location: query.center }
    const client = { search: vi.fn().mockResolvedValue([item]) }
    const service = createPlaceSearchService({
      client, cache: createMemorySearchCache(), places,
      onPlacePersistenceWarning: warning, now: () => 1_000_000,
    })

    await expect(service.searchPlaces(query)).resolves.toMatchObject({ items: [item], stale: false })
    await expect(createSharePlaceHandler({ repo: places })({ v: 1, poiId: 'recover' }))
      .rejects.toThrow('PLACE_NOT_FOUND')

    await expect(service.searchPlaces(query)).resolves.toMatchObject({ items: [item], stale: false })
    await expect(createSharePlaceHandler({ repo: places })({ v: 1, poiId: 'recover' }))
      .resolves.toEqual({ place: item })
    expect(client.search).toHaveBeenCalledTimes(1)
    expect(attempts).toBe(2)
    expect(warning).toHaveBeenCalledTimes(1)
  })

  it('best-effort upserts stale timeout items and warns safely without blocking fallback', async () => {
    const cache = createMemorySearchCache()
    const cachedAt = 1_000_000 - 31 * 60 * 1_000
    const item = { poiId: 'stale', name: '旧店', location: query.center }
    await cache.set({
      key: cache.keyFor(query), cachedAt,
      result: { items: [item], sourceUpdatedAt: new Date(cachedAt).toISOString() },
    })
    const places = { upsertMany: vi.fn().mockRejectedValue(new Error('private storage detail')) }
    const warning = vi.fn()
    const service = createPlaceSearchService({
      client: { search: vi.fn().mockRejectedValue(new AmapTimeoutError()) },
      cache, places, onPlacePersistenceWarning: warning, now: () => 1_000_000,
    })

    await expect(service.searchPlaces(query)).resolves.toMatchObject({ items: [item], stale: true })
    expect(places.upsertMany).toHaveBeenCalledWith([item], new Date(cachedAt).toISOString())
    expect(warning).toHaveBeenCalledWith({ code: 'PUBLIC_PLACE_PERSIST_FAILED', failedCount: 1 })
    expect(JSON.stringify(warning.mock.calls)).not.toContain('private storage detail')
  })
  it('uses the V5 around endpoint with location, radius, region and requested detail fields', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ status: '1', pois: [] }) })

    await createAmapHttp(fetcher as never)({
      key: 'server-only', keywords: '店', location: '121.47,31.23', radius: 5_000,
      region: '上海', cityLimit: true, showFields: 'business,photos',
    })

    const url = new URL(fetcher.mock.calls[0][0] as string)
    expect(url.origin + url.pathname).toBe('https://restapi.amap.com/v5/place/around')
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      key: 'server-only', keywords: '店', location: '121.47,31.23', radius: '5000',
      region: '上海', city_limit: 'true', show_fields: 'business,photos',
    })
  })

  it('maps V5 business and photo fields without inventing values', async () => {
    const http = vi.fn().mockResolvedValue({
      status: '1',
      pois: [{
        id: 'p1', name: '店', location: '121.47,31.23', address: '路 1 号',
        type: '餐饮服务;中餐厅',
        business: { business_area: '静安寺', rating: '4.5', cost: '80', tag: '川菜;朋友聚餐', business_status: '营业中' },
        photos: [{ url: 'https://example.test/p1.jpg' }],
      }],
    })
    const result = await createAmapClient({ key: 'server-only', http }).search(query)

    expect(result[0]).toMatchObject({
      poiId: 'p1', name: '店', location: { latitude: 31.23, longitude: 121.47 },
      address: '路 1 号', categories: ['餐饮服务', '中餐厅'], businessArea: '静安寺',
      rating: 4.5, averageCost: 80, tags: ['川菜', '朋友聚餐'],
      photos: ['https://example.test/p1.jpg'], businessStatus: '营业中',
    })
    expect(http).toHaveBeenCalledWith(expect.objectContaining({
      key: 'server-only', keywords: '店', region: '上海', cityLimit: true,
      location: '121.47,31.23', radius: 5_000, showFields: 'business,photos,indoor',
    }))
  })

  it('extracts multi-delimiter tags, keytag/rectag, district, alias, floor, weekly hours, photo titles and supports V5 detail lookup', async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        status: '1',
        pois: [{
          id: 'p-rich',
          name: '川味老馆',
          location: '121.47,31.23',
          address: '南京西路 100 号',
          adname: '静安区',
          type: '餐饮服务;中餐厅;川菜',
          indoor: { truefloor: 'L3' },
          business: {
            business_area: '静安寺',
            alias: '老川馆总店',
            rating: '4.7',
            cost: '95',
            tag: '毛血旺,嫩牛肉、水煮鱼;毛血旺',
            keytag: '川菜,老字号',
            rectag: '朋友聚餐;宵夜',
            opentime_today: '11:00-22:00',
            opentime_week: '周一至周日 11:00-22:00',
            tel: '021-11112222;021-33334444',
          },
          photos: [
            { url: 'http://store.is.autonavi.com/showpic/1.jpg', title: '招牌菜' },
            { url: 'https://store.is.autonavi.com/showpic/2.jpg' },
          ],
        }],
      }),
    })

    const detail = await createAmapClient({ key: 'server-only', http: createAmapHttp(fetcher as never) }).getDetail?.('p-rich')
    const calledUrl = new URL(fetcher.mock.calls[0][0] as string)
    expect(calledUrl.origin + calledUrl.pathname).toBe('https://restapi.amap.com/v5/place/detail')
    expect(calledUrl.searchParams.get('id')).toBe('p-rich')
    expect(calledUrl.searchParams.get('show_fields')).toBe('business,photos,indoor')

    expect(detail).toMatchObject({
      poiId: 'p-rich',
      name: '川味老馆',
      district: '静安区',
      businessArea: '静安寺',
      alias: '老川馆总店',
      floor: 'L3',
      categories: ['餐饮服务', '中餐厅', '川菜'],
      tags: ['毛血旺', '嫩牛肉', '水煮鱼'],
      highlightTags: ['川菜', '老字号', '朋友聚餐', '宵夜'],
      openingHours: '11:00-22:00',
      weeklyOpeningHours: '周一至周日 11:00-22:00',
      photos: [
        'https://store.is.autonavi.com/showpic/1.jpg',
        'https://store.is.autonavi.com/showpic/2.jpg',
      ],
      photoItems: [
        { url: 'https://store.is.autonavi.com/showpic/1.jpg', title: '招牌菜' },
        { url: 'https://store.is.autonavi.com/showpic/2.jpg' },
      ],
    })

    const now = Date.parse('2026-12-05T12:00:00.000Z')
    expect(needsAmapDetailRefresh({ poiId: 'p1', name: 'A', location: query.center }, now)).toBe(true)
    expect(needsAmapDetailRefresh({
      poiId: 'p1', name: 'A', location: query.center,
      detailRefreshedAt: new Date(now - AMAP_DETAIL_CACHE_TTL_MS + 60_000).toISOString(),
    }, now)).toBe(false)
    expect(needsAmapDetailRefresh({
      poiId: 'p1', name: 'A', location: query.center,
      detailRefreshedAt: new Date(now - AMAP_DETAIL_CACHE_TTL_MS - 1_000).toISOString(),
    }, now)).toBe(true)
  })

  it('does not coerce missing V5 fields or array-shaped fields into place values', async () => {
    const http = vi.fn().mockResolvedValue({
      status: '1',
      pois: [{ id: 'p1', name: '店', location: '121.47,31.23', address: [], type: [], business: [], photos: [] }],
    })

    const result = await createAmapClient({ key: 'server-only', http }).search(query)

    expect(result[0]).toMatchObject({ poiId: 'p1', name: '店', location: { latitude: 31.23, longitude: 121.47 } })
    expect(result[0]).not.toHaveProperty('address')
    expect(result[0]).not.toHaveProperty('categories')
    expect(result[0]).not.toHaveProperty('rating')
    expect(result[0]).not.toHaveProperty('photos')
  })

  it('rejects V5 business failures without exposing Amap details or caching stale data', async () => {
    const diagnostic = vi.fn()
    const cache = createMemorySearchCache()
    const cachedAt = 1_000_000 - 31 * 60 * 1_000
    await cache.set({
      key: cache.keyFor(query), cachedAt,
      result: { items: [{ poiId: 'cached', name: '旧店', location: query.center }], sourceUpdatedAt: new Date(cachedAt).toISOString() },
    })
    const set = vi.spyOn(cache, 'set')
    set.mockClear()
    const client = createAmapClient({
      key: 'server-only',
      http: vi.fn().mockResolvedValue({ status: '0', info: 'INVALID_USER_KEY', infocode: '10001', pois: [] }),
      diagnostic,
    })
    const service = createPlaceSearchService({ client, cache, now: () => 1_000_000 })

    await expect(service.searchPlaces(query)).rejects.toMatchObject({
      code: 'AMAP_UNAVAILABLE', message: 'Place search is temporarily unavailable',
    })
    await expect(service.searchPlaces(query)).rejects.not.toThrow('INVALID_USER_KEY')
    expect(set).not.toHaveBeenCalled()
    expect(diagnostic).toHaveBeenCalledWith({ event: 'AMAP_API_REJECTED', status: '0', infocode: '10001' })
    expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('server-only')
    expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('INVALID_USER_KEY')
  })

  it('uses a normalized cache key containing every query parameter', async () => {
    const client = { search: vi.fn().mockResolvedValue([{ poiId: 'p1', name: '店', location: query.center, address: '路 1 号', categories: [] }]) }
    const service = createPlaceSearchService({ client, cache: createMemorySearchCache(), now: () => 1_000_000 })

    const first = await service.searchPlaces(query)
    const second = await service.searchPlaces({ ...query, keywords: '店', city: '上海' })
    const differentRadius = await service.searchPlaces({ ...query, keywords: '店', city: '上海', radiusMeters: 3_000 })

    expect(first).toMatchObject({ stale: false, items: [{ poiId: 'p1' }] })
    expect(second).toEqual(first)
    expect(differentRadius.stale).toBe(false)
    expect(client.search).toHaveBeenCalledTimes(2)
  })

  it('caches paged searches apart from the first page and forwards the page to Amap', async () => {
    const base = { ...query, keywords: '火锅', city: '' }

    // page 1/缺省共用旧 key，既有缓存条目继续命中；第 2 页起单独缓存。
    expect(cacheKeyFor({ ...base, page: 1 })).toBe(cacheKeyFor(base))
    expect(cacheKeyFor({ ...base, page: 2 })).not.toBe(cacheKeyFor(base))

    const client = { search: vi.fn().mockResolvedValue([]) }
    const service = createPlaceSearchService({ client, cache: createMemorySearchCache() })
    await service.searchPlaces(base)
    await service.searchPlaces({ ...base, page: 2 })

    expect(client.search).toHaveBeenCalledTimes(2)
    expect(client.search).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }))
  })

  it('returns an expired cache entry as stale only after an Amap timeout and within 24 hours', async () => {
    const cache = createMemorySearchCache()
    const cachedAt = 1_000_000 - 31 * 60 * 1_000
    await cache.set({
      key: cache.keyFor(query), cachedAt,
      result: { items: [{ poiId: 'cached', name: '旧店', location: query.center, address: '旧路', categories: [] }], sourceUpdatedAt: new Date(cachedAt).toISOString() },
    })
    const client = { search: vi.fn().mockRejectedValue(new AmapTimeoutError()) }
    const service = createPlaceSearchService({ client, cache, now: () => 1_000_000 })

    await expect(service.searchPlaces(query)).resolves.toMatchObject({ stale: true, items: [{ poiId: 'cached' }], sourceUpdatedAt: new Date(cachedAt).toISOString() })
  })

  it('does not use stale data for a timeout without an eligible cache entry', async () => {
    const client = { search: vi.fn().mockRejectedValue(new AmapTimeoutError()) }
    const service = createPlaceSearchService({ client, cache: createMemorySearchCache(), now: () => 1_000_000 })

    await expect(service.searchPlaces(query)).rejects.toMatchObject({ code: 'AMAP_TIMEOUT', message: 'Place search timed out' })
  })

  it('uses the V5 text endpoint without location/radius when searchMode is text and separates its cache key', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ status: '1', pois: [] }) })

    await createAmapHttp(fetcher as never)({
      key: 'server-only', keywords: '海底捞', searchMode: 'text',
      region: '北京市', cityLimit: false, showFields: 'business,photos',
    })

    const url = new URL(fetcher.mock.calls[0][0] as string)
    expect(url.origin + url.pathname).toBe('https://restapi.amap.com/v5/place/text')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      key: 'server-only', show_fields: 'business,photos', keywords: '海底捞', region: '北京市', city_limit: 'false',
    })

    const client = { search: vi.fn().mockResolvedValue([]) }
    const service = createPlaceSearchService({ client, cache: createMemorySearchCache() })
    await expect(service.searchPlaces({ keywords: '海底捞', city: '北京市', searchMode: 'text', cityLimit: false }))
      .resolves.toMatchObject({ items: [] })
    expect(cacheKeyFor({ keywords: '海底捞', city: '北京市', searchMode: 'text', cityLimit: true }))
      .not.toBe(cacheKeyFor({ keywords: '海底捞', city: '北京市', searchMode: 'text', cityLimit: false }))
    expect(cacheKeyFor({ keywords: '海底捞', city: '北京市', searchMode: 'text', center: query.center, radiusMeters: 5_000 }))
      .not.toBe(cacheKeyFor({ keywords: '海底捞', city: '北京市', center: query.center, radiusMeters: 5_000 }))
  })

  it('rounds coordinates to at most 6 decimal places for Amap V5 around queries', async () => {
    const http = vi.fn().mockResolvedValue({ status: '1', pois: [] })
    await createAmapClient({ key: 'server-only', http }).search({
      keywords: '咖啡',
      city: '',
      center: { latitude: 31.230416123, longitude: 121.473701987 },
      radiusMeters: 3_000,
    })

    expect(http).toHaveBeenCalledWith(expect.objectContaining({
      location: '121.473702,31.230416',
    }))
  })

  it('preserves existing enrichment and fusion metadata when upserting fresh Amap search results', async () => {
    const documents = new Map<string, Record<string, unknown>>()
    const store = createCloudBasePublicPlaceStore(publicPlacesDatabase(documents) as never)
    const enrichment = {
      signatureDishes: ['鲜切吊龙'],
      flavorTags: ['清淡'],
      sceneTags: ['聚餐'],
      oneLiner: '现切鲜牛肉',
      enrichedAt: '2026-12-01T00:00:00.000Z',
    }
    documents.set(publicPlaceDocumentId('p-keep'), {
      poiId: 'p-keep',
      name: '牛腩店',
      location: query.center,
      openingHours: '11:00-22:00',
      tencentPoiId: 'tx-99',
      fusedAt: '2026-12-01T00:00:00.000Z',
      enrichment,
      sourceUpdatedAt: '2026-12-01T00:00:00.000Z',
    })

    await store.upsertMany([{ poiId: 'p-keep', name: '牛腩店', location: query.center, address: '新地址 1 号' }], '2026-12-04T00:00:00.000Z')

    expect(documents.get(publicPlaceDocumentId('p-keep'))).toMatchObject({
      poiId: 'p-keep',
      address: '新地址 1 号',
      openingHours: '11:00-22:00',
      tencentPoiId: 'tx-99',
      fusedAt: '2026-12-01T00:00:00.000Z',
      enrichment,
      sourceUpdatedAt: '2026-12-04T00:00:00.000Z',
    })
  })

  it('upgrades http AMap photo URLs to https and preserves cached photos when fresh searches omit them', async () => {
    const httpClient = createAmapClient({
      key: 'server-only',
      http: async () => ({
        status: '1',
        pois: [{
          id: 'p-photo',
          name: '有图火锅',
          location: '121.47,31.23',
          photos: [{ url: 'http://store.is.autonavi.com/showpic/abc123' }],
        }],
      }),
    })
    const amapPlaces = await httpClient.search(query)
    expect(amapPlaces[0].photos).toEqual(['https://store.is.autonavi.com/showpic/abc123'])

    const documents = new Map<string, Record<string, unknown>>()
    const store = createCloudBasePublicPlaceStore(publicPlacesDatabase(documents) as never)
    documents.set(publicPlaceDocumentId('p-photo'), {
      poiId: 'p-photo',
      name: '有图火锅',
      location: query.center,
      photos: ['http://store.is.autonavi.com/showpic/abc123'],
      sourceUpdatedAt: '2026-12-01T00:00:00.000Z',
    })

    await store.upsertMany([{ poiId: 'p-photo', name: '有图火锅', location: query.center }], '2026-12-04T00:00:00.000Z')
    expect(documents.get(publicPlaceDocumentId('p-photo'))?.photos).toEqual(['https://store.is.autonavi.com/showpic/abc123'])
  })

  it('provides a deployable CloudBase entrypoint', () => {
    const packageRoot = resolve(process.cwd(), 'cloudfunctions/place-search')
    const manifest = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8')) as { main: string }
    const entry = resolve(packageRoot, manifest.main)

    expect(existsSync(entry)).toBe(true)
    expect(require(entry).main).toBeTypeOf('function')
  })
})

function publicPlacesDatabase(documents: Map<string, Record<string, unknown>>) {
  return {
    collection: vi.fn(() => ({
      doc: vi.fn((id: string) => ({
        set: async (body: Record<string, unknown>) => { documents.set(id, body) },
        get: async () => ({ data: documents.get(id) }),
      })),
      where: vi.fn((query: { poiId: string }) => ({
        limit: vi.fn(() => ({
          get: async () => ({ data: [...documents.values()].filter(item => item.poiId === query.poiId).slice(0, 1) }),
        })),
      })),
    })),
  }
}
