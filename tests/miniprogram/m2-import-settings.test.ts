import { describe, expect, it, vi } from 'vitest'
import {
  buildAiNotePatch,
  buildRuleNotePatch,
  flattenAiImportGroups,
  flattenRuleImportGroups,
  toggleOcrLineSelection,
} from '../../miniprogram/pages/import/index'
import { computeFoodStats, createDeleteAccountAction, readVersionLabel } from '../../miniprogram/pages/settings/index'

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

  it('builds rule import note patches, flattens matched groups and enforces OCR line selection limit', () => {
    expect(buildRuleNotePatch({ name: '八合里', recommendedDishes: ['吊龙'] })).toEqual({
      status: 'want',
      recommendedDishes: ['吊龙'],
    })
    expect(buildRuleNotePatch({ name: '无菜', recommendedDishes: [] })).toBeUndefined()

    const center = { latitude: 31.23, longitude: 121.47 }
    const flattened = flattenRuleImportGroups([
      {
        shop: { name: 'A店', recommendedDishes: ['菜1'] },
        candidates: [{ poiId: 'p1', name: 'A店(1店)', location: center }],
      },
    ], new Set(['p1']), center)
    expect(flattened.branches[0].status).toBe('existing')
    expect(flattened.parsedNotes).toEqual([{ name: 'A店', dishesText: '菜1' }])

    const initial = [
      { text: '店1', selected: true },
      { text: '店2', selected: true },
      { text: '店3', selected: false },
    ]
    expect(toggleOcrLineSelection(initial, 2, 2)).toEqual({
      lines: initial,
      selectedCount: 2,
      limitReached: true,
    })
    const toggled = toggleOcrLineSelection(initial, 2, 5)
    expect(toggled.selectedCount).toBe(3)
    expect(toggled.lines[2].selected).toBe(true)
  })

  it('formats Mini Program version labels safely across environments', () => {
    expect(readVersionLabel(() => ({ miniProgram: { version: '0.3.1', envVersion: 'release' } }))).toBe('v0.3.1')
    expect(readVersionLabel(() => ({ miniProgram: { version: 'v1.0.0', envVersion: 'release' } }))).toBe('v1.0.0')
    expect(readVersionLabel(() => ({ miniProgram: { version: '', envVersion: 'trial' } }))).toBe('体验版')
    expect(readVersionLabel(() => ({ miniProgram: { envVersion: 'develop' } }))).toBe('开发版')
    expect(readVersionLabel(() => ({ miniProgram: { envVersion: 'release' } }))).toBe('')
    expect(readVersionLabel(() => undefined)).toBe('')
    expect(readVersionLabel(() => { throw new Error('unavailable') })).toBe('')
  })
})
