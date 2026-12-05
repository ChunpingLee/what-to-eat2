import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { RecommendationItem } from '../../cloudfunctions/recommend/index'
import type { RecommendationRequest } from '../../src/domain/recommendation'
import {
  DICE_FACE_ROTATIONS,
  buildDiceFaces,
  buildRecommendationInput,
  computeDiceTargetRotation,
  createRecommendPager,
  diceFaceForPlace,
  shortDiceName,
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

  it('maps restaurant categories to 3D dice faces and computes multi-turn forward target rotations', () => {
    expect(diceFaceForPlace({ poiId: 'p1', name: '一真拉面', location: center, categories: ['拉面'] })).toBe(0)
    expect(diceFaceForPlace({ poiId: 'p2', name: '懂你吉林烧烤', location: center, categories: ['烧烤'] })).toBe(2)
    expect(diceFaceForPlace({ poiId: 'p3', name: '西塔老太太泥炉烤肉', location: center, categories: ['烤肉'] })).toBe(3)
    expect(diceFaceForPlace({ poiId: 'p4', name: '鮨小野', location: center, categories: ['日本料理'] })).toBe(4)
    expect(diceFaceForPlace({ poiId: 'p5', name: '磁食汉堡', location: center, categories: ['汉堡'] })).toBe(5)
    expect(diceFaceForPlace({ poiId: 'p6', name: '蛮仔饭庄', location: center, categories: ['快餐'] })).toBe(5)
    const fallbackFace = diceFaceForPlace({ poiId: 'unknown-poi', name: '家常菜馆', location: center })
    expect(fallbackFace).toBeGreaterThanOrEqual(0)
    expect(fallbackFace).toBeLessThan(6)

    const start = { x: -18, y: 24 }
    const first = computeDiceTargetRotation(start, 4)
    expect(first.x - start.x).toBeGreaterThanOrEqual(720)
    expect(first.y - start.y).toBeGreaterThanOrEqual(1080)
    expect(((first.x % 360) + 360) % 360).toBe(((DICE_FACE_ROTATIONS[4].x % 360) + 360) % 360)
    expect(((first.y % 360) + 360) % 360).toBe(((DICE_FACE_ROTATIONS[4].y % 360) + 360) % 360)
    expect(first.transform).toBe(`rotateX(${first.x}deg) rotateY(${first.y}deg)`)

    const second = computeDiceTargetRotation({ x: first.x, y: first.y }, 2)
    expect(second.x - first.x).toBeGreaterThanOrEqual(720)
    expect(second.y - first.y).toBeGreaterThanOrEqual(1080)
    expect(((second.x % 360) + 360) % 360).toBe(((DICE_FACE_ROTATIONS[2].x % 360) + 360) % 360)
    expect(((second.y % 360) + 360) % 360).toBe(((DICE_FACE_ROTATIONS[2].y % 360) + 360) % 360)
  })

  it('builds 6 dynamic restaurant dice faces from full pool and formats short store names', () => {
    expect(shortDiceName('懂你吉林烧烤·小龙虾(广兰路店)')).toBe('懂你吉林烧烤…')
    expect(shortDiceName('蛮仔饭庄(香楠路店)')).toBe('蛮仔饭庄')
    expect(shortDiceName('火锅(东)')).toBe('火锅')

    const items = displayItems(1, 10)
    const winner = items[7]
    const built = buildDiceFaces(items, winner, () => 0.4)
    expect(built.faces).toHaveLength(6)
    expect(built.winnerFaceIndex).toBe(2)
    expect(built.faces[built.winnerFaceIndex].poiId).toBe(winner.poiId)
    expect(new Set(built.faces.map(f => f.poiId)).size).toBe(6)

    // 当候选题少于 6 家时也能补满 6 面。
    const tiny = buildDiceFaces(displayItems(1, 2), items[1], () => 0)
    expect(tiny.faces).toHaveLength(6)
    expect(tiny.faces[tiny.winnerFaceIndex].poiId).toBe(items[1].poiId)
  })

  it('clears pickedItem modal using null (not undefined), binds catchtap close, and shows Hero card with giant 3D dice', () => {
    const tsSource = readFileSync(resolve(process.cwd(), 'miniprogram/pages/recommend/index.ts'), 'utf8')
    const wxmlSource = readFileSync(resolve(process.cwd(), 'miniprogram/pages/recommend/index.wxml'), 'utf8')

    expect(tsSource).toContain('pickedItem: null')
    expect(tsSource).not.toMatch(/setData\(\{[^}]*pickedItem:\s*undefined/)
    expect(wxmlSource).toContain('class="picked-close" catchtap="onClosePicked"')
    expect(wxmlSource).toContain('class="dice-cube-xl')
    for (let i = 0; i < 6; i++) expect(wxmlSource).toContain(`diceFaces[${i}]`)
    expect(wxmlSource).toContain('class="picked-hero"')
    expect(wxmlSource).toContain('class="picked-hero-photo"')
    expect(wxmlSource).toContain('pickedItem.metaText')
    expect(wxmlSource).toContain('pickedItem.costText')
    expect(wxmlSource).toContain('pickedItem.place.rating')
    expect(wxmlSource).toContain('pickedItem.detailPath')
  })
})
