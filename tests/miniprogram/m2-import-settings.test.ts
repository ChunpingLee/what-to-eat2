import { describe, expect, it, vi } from 'vitest'
import { buildAiNotePatch, flattenAiImportGroups } from '../../miniprogram/pages/import/index'
import { computeFoodStats, createDeleteAccountAction } from '../../miniprogram/pages/settings/index'

describe('M2 AI import helpers and settings food stats', () => {
  it('builds personal favorite patch from extracted shop metadata', () => {
    expect(buildAiNotePatch({
      name: '潮汕火锅',
      recommendedDishes: ['吊龙', '胸口捞'],
      reasonSummary: '汤底鲜甜',
      estimatedCost: 118,
      sceneTags: ['聚餐'],
    })).toEqual({
      status: 'want',
      recommendedDishes: ['吊龙', '胸口捞'],
      sceneTags: ['聚餐'],
      note: '汤底鲜甜 · 参考人均 ¥118',
    })
  })

  it('flattens AI matched groups, marks existing favorites, and maps poiId to shop notes', () => {
    const center = { latitude: 31.23, longitude: 121.47 }
    const shopA = {
      name: 'A火锅',
      recommendedDishes: ['鲜牛肉'],
      sceneTags: ['约会'],
    }
    const shopB = {
      name: 'B烤肉',
      recommendedDishes: ['牛肋条'],
      sceneTags: [],
    }

    const result = flattenAiImportGroups([
      {
        shop: shopA,
        candidates: [
          { poiId: 'p1', name: 'A火锅(1店)', location: center },
          { poiId: 'p2', name: 'A火锅(2店)', location: { latitude: 31.235, longitude: 121.47 } },
        ],
      },
      {
        shop: shopB,
        candidates: [
          { poiId: 'p1', name: 'A火锅(1店)', location: center },
          { poiId: 'p3', name: 'B烤肉', location: center },
        ],
      },
    ], new Set(['p1']), center)

    expect(result.branches).toHaveLength(3)
    expect(result.branches.find(item => item.poiId === 'p1')?.status).toBe('existing')
    expect(result.branches.find(item => item.poiId === 'p2')?.distanceMeters).toBeGreaterThan(0)
    expect(result.shopByPoiId.p2).toEqual(shopA)
    expect(result.shopByPoiId.p3).toEqual(shopB)
    expect(result.aiNotes).toHaveLength(2)
  })

  it('computes personal food stats for settings overview', () => {
    const stats = computeFoodStats([
      {
        place: { poiId: 'p1', name: '店1', location: { latitude: 31.23, longitude: 121.47 } },
        meta: { status: 'want', recommendedDishes: ['菜1', '菜2'] },
      },
      {
        place: { poiId: 'p2', name: '店2', location: { latitude: 31.23, longitude: 121.47 } },
        meta: { status: 'visited', verdict: 'love', recommendedDishes: ['菜3'] },
      },
      {
        place: { poiId: 'p3', name: '店3', location: { latitude: 31.23, longitude: 121.47 } },
        meta: { status: 'visited', verdict: 'avoid' },
      },
    ])

    expect(stats).toEqual({
      total: 3,
      want: 1,
      visited: 2,
      love: 1,
      avoid: 1,
      dishesCount: 3,
    })
  })

  it('clears local home cache when account deletion succeeds and leaves it untouched on cancel', async () => {
    const clearLocalCache = vi.fn()
    const relaunch = vi.fn()
    const deleteAccount = vi.fn().mockResolvedValue({ deleted: true })

    const canceled = createDeleteAccountAction({
      confirm: async () => false,
      deleteAccount,
      clearLocalCache,
      relaunch,
    })
    await expect(canceled()).resolves.toEqual({ deleted: false })
    expect(deleteAccount).not.toHaveBeenCalled()
    expect(clearLocalCache).not.toHaveBeenCalled()

    const confirmed = createDeleteAccountAction({
      confirm: async () => true,
      deleteAccount,
      clearLocalCache,
      relaunch,
    })
    await expect(confirmed()).resolves.toEqual({ deleted: true })
    expect(deleteAccount).toHaveBeenCalledOnce()
    expect(clearLocalCache).toHaveBeenCalledOnce()
    expect(relaunch).toHaveBeenCalledWith('/pages/home/index')
  })
})
