import { describe, expect, it, vi } from 'vitest'
import {
  FUSION_CACHE_TTL_MS,
  createTencentPoiFuser,
  matchTencentCandidate,
  needsTencentFusion,
  reverseGeocode,
} from '../../cloudfunctions/shared/lbs-fusion'

const center = { latitude: 31.23, longitude: 121.47 }

describe('LBS reverse geocoding and Tencent-Amap fusion', () => {
  it('resolves city and district via Tencent reverse geocoder when QQMAP_WEB_KEY is provided', async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        status: 0,
        result: {
          address: '上海市黄浦区人民大道',
          formatted_addresses: { recommend: '黄浦区人民广场' },
          ad_info: { city: '上海市', district: '黄浦区' },
        },
      }),
    })

    const result = await reverseGeocode(center, { qqmapKey: 'qq-secret', fetcher: fetcher as never })

    expect(result).toEqual({
      city: '上海市',
      district: '黄浦区',
      formattedAddress: '黄浦区人民广场',
      source: 'qqmap',
    })
    const calledUrl = new URL(fetcher.mock.calls[0][0] as string)
    expect(calledUrl.origin + calledUrl.pathname).toBe('https://apis.map.qq.com/ws/geocoder/v1/')
    expect(calledUrl.searchParams.get('location')).toBe('31.23,121.47')
  })

  it('falls back to Amap reverse geocoder and handles empty city array in municipalities', async () => {
    const fetcher = vi.fn()
      .mockRejectedValueOnce(new Error('qqmap network error'))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          status: '1',
          regeocode: {
            formatted_address: '上海市黄浦区南京东路',
            addressComponent: { province: '上海市', city: [], district: '黄浦区' },
          },
        }),
      })

    const result = await reverseGeocode(center, {
      qqmapKey: 'qq-secret',
      amapKey: 'amap-secret',
      fetcher: fetcher as never,
    })

    expect(result).toEqual({
      city: '上海市',
      district: '黄浦区',
      formattedAddress: '上海市黄浦区南京东路',
      source: 'amap',
    })
  })

  it('returns undefined safely on invalid coordinates or missing keys without leaking errors', async () => {
    await expect(reverseGeocode({ latitude: 999, longitude: 121.47 }, { qqmapKey: 'qq' })).resolves.toBeUndefined()
    await expect(reverseGeocode(center, { qqmapKey: '', amapKey: '' })).resolves.toBeUndefined()
  })

  it('matches Tencent POI within 150m by normalized name similarity and rejects distant or unrelated POIs', () => {
    const target = { poiId: 'a1', name: '潮汕牛肉火锅（静安寺店）', location: center }
    const candidates = [
      { id: 't-far', title: '潮汕牛肉火锅', location: { latitude: 31.24, longitude: 121.47 } },
      { id: 't-other', title: '完全不同的咖啡馆', location: { latitude: 31.2301, longitude: 121.4701 } },
      { id: 't-near', title: '潮汕牛肉火锅(静安寺店)', location: { latitude: 31.2302, longitude: 121.4701 }, tel: '021-12345678' },
    ]

    expect(matchTencentCandidate(target, candidates)?.id).toBe('t-near')
  })

  it('fills only missing fields from Tencent POI and respects the 14-day fusion cache TTL', async () => {
    const basePlace = {
      poiId: 'a1',
      name: '示例烧烤',
      location: center,
      address: '高德已有地址',
      categories: ['餐饮服务', '烧烤'],
    }
    const nowMs = 2_000_000_000
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        status: 0,
        data: [{
          id: 'tx-1',
          title: '示例烧烤',
          address: '腾讯地址不应覆盖',
          tel: '021-88889999',
          category: '美食:烧烤',
          opening_hours: '11:00-23:00',
          location: { lat: 31.2301, lng: 121.4701 },
        }],
      }),
    })

    const fuser = createTencentPoiFuser({ key: 'qq-secret', fetcher: fetcher as never, now: () => nowMs })
    const fused = await fuser.fuse(basePlace)

    expect(fused).toEqual({
      ...basePlace,
      phone: '021-88889999',
      openingHours: '11:00-23:00',
      tencentPoiId: 'tx-1',
      fusedAt: new Date(nowMs).toISOString(),
    })
    // All four fields are complete, so fusion is not needed even after TTL.
    expect(needsTencentFusion(fused, nowMs + 1_000)).toBe(false)
    expect(needsTencentFusion(fused, nowMs + FUSION_CACHE_TTL_MS + 1)).toBe(false)

    // When a field is still missing, fusion skips within TTL and retries once TTL expires.
    const partialFused = { ...basePlace, phone: '021-88889999', tencentPoiId: 'tx-1', fusedAt: new Date(nowMs).toISOString() }
    expect(needsTencentFusion(partialFused, nowMs + 1_000)).toBe(false)
    expect(needsTencentFusion(partialFused, nowMs + FUSION_CACHE_TTL_MS + 1)).toBe(true)

    // Within TTL: second call should skip HTTP fetch.
    await expect(fuser.fuse(fused)).resolves.toBe(fused)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('degrades to original place when QQMAP_WEB_KEY is absent or upstream fails', async () => {
    const place = { poiId: 'a1', name: '示例店', location: center }
    const noKeyFuser = createTencentPoiFuser({ key: '' })
    await expect(noKeyFuser.fuse(place)).resolves.toBe(place)

    const failingFuser = createTencentPoiFuser({
      key: 'qq-secret',
      fetcher: vi.fn().mockRejectedValue(new Error('timeout')) as never,
    })
    await expect(failingFuser.fuse(place)).resolves.toBe(place)
  })
})
