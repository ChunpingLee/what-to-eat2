import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { RecommendationItem } from '../../cloudfunctions/recommend/index'
import type { RecommendationRequest } from '../../src/domain/recommendation'
import {
  buildRecommendationInput,
  createRecommendPager,
  toDisplayItem,
  type DisplayItem,
} from '../../miniprogram/pages/recommend/index'

const center = { latitude: 31.23, longitude: 121.47 }

function recItem(index: number): RecommendationItem {
  const poiId = `p${String(index).padStart(2, '0')}`
  return {
    place: {
      poiId,
      name: `餐厅 ${index}`,
      location: { latitude: center.latitude + index * 0.0001, longitude: center.longitude },
      categories: ['餐饮服务', '火锅'],
      rating: 4.5,
      averageCost: 88,
    },
    distanceMeters: index * 100,
    travelMinutes: 10,
    score: 90 - index * 0.1,
    reasons: ['评分高'],
    travelTimeUnavailable: false,
    walkingMinutes: 10,
    drivingMinutes: 5,
  }
}

function displayItems(from: number, to: number): DisplayItem[] {
  return Array.from({ length: to - from + 1 }, (_, offset) =>
    toDisplayItem(recItem(from + offset), offset, { maxMinutes: 20, radiusMeters: 5_000, travelMode: 'walking' }))
}

const baseInput = buildRecommendationInput({
  preferenceMode: 'scene',
  scene: 'quick_lunch',
  category: 'hotpot',
  keywords: '',
  budgetMin: '',
  budgetMax: '',
  maxMinutes: '20',
  radiusMeters: 5_000,
  travelMode: 'walking',
})

describe('recommend pager & prefetch controller', () => {
  it('prefetches the next 10 items in background and serves takeNextPage immediately without extra requests', async () => {
    const fetchPage = vi.fn(async (req: RecommendationRequest) => {
      expect(req.excludePoiIds).toEqual(Array.from({ length: 10 }, (_, i) => `p${String(i + 1).padStart(2, '0')}`))
      return {
        items: Array.from({ length: 10 }, (_, i) => recItem(11 + i)),
        stale: false,
        sourceUpdatedAt: '2026-12-05T00:00:00.000Z',
        hasMore: true,
      }
    })
    const pager = createRecommendPager({ fetchPage })

    pager.reset({ input: baseInput, center }, displayItems(1, 10), true)
    pager.prefetch()
    await Promise.resolve()
    await Promise.resolve()

    expect(pager.hasBuffered()).toBe(true)
    expect(fetchPage).toHaveBeenCalledTimes(1)

    const next = await pager.takeNextPage(10)
    expect(next.items).toHaveLength(10)
    expect(next.items.map(item => item.poiId)).toEqual(
      Array.from({ length: 10 }, (_, i) => `p${String(i + 11).padStart(2, '0')}`),
    )
    expect(next.items.map(item => item.rankIndex)).toEqual(
      Array.from({ length: 10 }, (_, i) => 10 + i),
    )
    expect(next.hasMore).toBe(true)
    expect(fetchPage).toHaveBeenCalledTimes(1)
  })

  it('combines short backend pages (e.g. 3 + 9) into an exact 10-item batch and keeps overflow buffered', async () => {
    const shortOverflow = [
      { items: Array.from({ length: 3 }, (_, i) => recItem(11 + i)), hasMore: true },
      { items: Array.from({ length: 9 }, (_, i) => recItem(14 + i)), hasMore: false },
    ]
    let callIndex = 0
    const fetchPage = vi.fn(async () => ({
      ...shortOverflow[callIndex++],
      stale: false,
      sourceUpdatedAt: '2026-12-05T00:00:00.000Z',
    }))
    const pager = createRecommendPager({ fetchPage })

    pager.reset({ input: baseInput, center }, displayItems(1, 10), true)
    const page2 = await pager.takeNextPage(10)
    expect(fetchPage).toHaveBeenCalledTimes(2)
    expect(page2.items).toHaveLength(10)
    expect(page2.items.map(item => item.poiId)).toEqual(
      Array.from({ length: 10 }, (_, i) => `p${String(i + 11).padStart(2, '0')}`),
    )
    expect(page2.hasMore).toBe(true)

    const page3 = await pager.takeNextPage(20)
    expect(fetchPage).toHaveBeenCalledTimes(2)
    expect(page3.items.map(item => item.poiId)).toEqual(['p21', 'p22'])
    expect(page3.items.map(item => item.rankIndex)).toEqual([20, 21])
    expect(page3.hasMore).toBe(false)
  })

  it('reuses the in-flight prefetch promise when takeNextPage is triggered before prefetch completes', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolveGate => { release = resolveGate })
    const fetchPage = vi.fn(async () => {
      await gate
      return {
        items: Array.from({ length: 10 }, (_, i) => recItem(11 + i)),
        stale: false,
        sourceUpdatedAt: '2026-12-05T00:00:00.000Z',
        hasMore: false,
      }
    })
    const pager = createRecommendPager({ fetchPage })

    pager.reset({ input: baseInput, center }, displayItems(1, 10), true)
    pager.prefetch()
    const pendingTake = pager.takeNextPage(10)
    release()

    const result = await pendingTake
    expect(fetchPage).toHaveBeenCalledTimes(1)
    expect(result.items).toHaveLength(10)
    expect(result.hasMore).toBe(false)
  })

  it('discards stale prefetch results on reset/clear and excludes dismissed items from buffer', async () => {
    let releaseStale!: () => void
    const staleGate = new Promise<void>(resolveGate => { releaseStale = resolveGate })
    const fetchPage = vi.fn()
      .mockImplementationOnce(async () => {
        await staleGate
        return {
          items: Array.from({ length: 10 }, (_, i) => recItem(11 + i)),
          stale: false,
          sourceUpdatedAt: '2026-12-05T00:00:00.000Z',
          hasMore: true,
        }
      })
      .mockResolvedValueOnce({
        items: Array.from({ length: 10 }, (_, i) => recItem(11 + i)),
        stale: false,
        sourceUpdatedAt: '2026-12-05T00:00:00.000Z',
        hasMore: false,
      })

    const pager = createRecommendPager({ fetchPage })
    pager.reset({ input: baseInput, center }, displayItems(1, 10), true)
    pager.prefetch()
    // 切换条件：旧请求仍未返回，重置后应丢弃旧结果。
    pager.clear()
    releaseStale()
    await Promise.resolve()
    await Promise.resolve()
    expect(pager.hasMore()).toBe(false)

    // 新一轮预取并淘汰缓冲中的 p12，应同步移出缓冲并在后续请求排重。
    pager.reset({ input: baseInput, center }, displayItems(1, 10), true)
    pager.prefetch()
    await Promise.resolve()
    await Promise.resolve()
    pager.dismiss('p12')

    const next = await pager.takeNextPage(10)
    expect(next.items.map(item => item.poiId)).not.toContain('p12')
    expect(next.items).toHaveLength(9)
  })

  it('clears pickedItem modal using null (not undefined) and binds catchtap on close button', () => {
    const tsSource = readFileSync(resolve(process.cwd(), 'miniprogram/pages/recommend/index.ts'), 'utf8')
    const wxmlSource = readFileSync(resolve(process.cwd(), 'miniprogram/pages/recommend/index.wxml'), 'utf8')

    expect(tsSource).toContain('pickedItem: null')
    expect(tsSource).not.toMatch(/setData\(\{[^}]*pickedItem:\s*undefined/)
    expect(wxmlSource).toContain('class="picked-close" catchtap="onClosePicked"')
  })
})
