import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  THEME_OPTIONS,
  THEME_STORAGE_KEY,
  clearTheme,
  isThemeId,
  navigationBarColorForTheme,
  readTheme,
  saveTheme,
  syncPageTheme,
  type ThemeStorage,
} from '../../miniprogram/services/theme'

function memoryStorage(): ThemeStorage & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>()
  return {
    map,
    getStorageSync: key => map.get(key),
    setStorageSync: (key, data) => { map.set(key, data) },
    removeStorageSync: key => { map.delete(key) },
  }
}

describe('V3 dual-theme service and page contracts', () => {
  it('defaults to editorial, persists popzine switches, and clears cleanly', () => {
    const store = memoryStorage()
    expect(THEME_OPTIONS.map(opt => opt.id)).toEqual(['editorial', 'popzine'])
    expect(isThemeId('editorial')).toBe(true)
    expect(isThemeId('popzine')).toBe(true)
    expect(isThemeId('other')).toBe(false)

    expect(readTheme(store)).toBe('editorial')

    saveTheme('popzine', store)
    expect(store.map.get(THEME_STORAGE_KEY)).toBe('popzine')
    expect(readTheme(store)).toBe('popzine')

    store.setStorageSync(THEME_STORAGE_KEY, 'unknown')
    expect(readTheme(store)).toBe('editorial')

    clearTheme(store)
    expect(store.map.has(THEME_STORAGE_KEY)).toBe(false)
  })

  it('syncs theme to page, tabBar, and navigation bar colors', () => {
    const store = memoryStorage()
    saveTheme('popzine', store)
    const setPageData = vi.fn()
    const setTabData = vi.fn()

    const theme = syncPageTheme({
      setData: setPageData,
      getTabBar: () => ({ setData: setTabData }),
    }, store)

    expect(theme).toBe('popzine')
    expect(setPageData).toHaveBeenCalledWith({ theme: 'popzine' })
    expect(setTabData).toHaveBeenCalledWith({ theme: 'popzine' })
    expect(navigationBarColorForTheme('editorial').backgroundColor).toBe('#F7F4EE')
    expect(navigationBarColorForTheme('popzine').backgroundColor).toBe('#FFF8E2')
  })

  it('wires theme-{{theme}} across all six pages, the custom tab bar, and settings switcher', () => {
    const root = join(__dirname, '../..')
    const pages = ['home', 'recommend', 'place-detail', 'place-search', 'import', 'settings']
    for (const page of pages) {
      const wxml = readFileSync(join(root, `miniprogram/pages/${page}/index.wxml`), 'utf8')
      expect(wxml, page).toContain('theme-{{theme}}')
    }

    const tabBarWxml = readFileSync(join(root, 'miniprogram/custom-tab-bar/index.wxml'), 'utf8')
    const tabBarTs = readFileSync(join(root, 'miniprogram/custom-tab-bar/index.ts'), 'utf8')
    expect(tabBarWxml).toContain('theme-{{theme}}')
    expect(tabBarTs).toContain("styleIsolation: 'apply-shared'")

    const settingsWxml = readFileSync(join(root, 'miniprogram/pages/settings/index.wxml'), 'utf8')
    expect(settingsWxml).toContain('bindtap="onSelectTheme"')
    expect(settingsWxml).toContain('themeOptions')
  })

  it('ships V3 layout refinements across home, recommend, place-detail, place-search, import, and branch-picker', () => {
    const root = join(__dirname, '../..')
    const homeWxml = readFileSync(join(root, 'miniprogram/pages/home/index.wxml'), 'utf8')
    const recWxml = readFileSync(join(root, 'miniprogram/pages/recommend/index.wxml'), 'utf8')
    const detailWxml = readFileSync(join(root, 'miniprogram/pages/place-detail/index.wxml'), 'utf8')
    const searchWxml = readFileSync(join(root, 'miniprogram/pages/place-search/index.wxml'), 'utf8')
    const importWxml = readFileSync(join(root, 'miniprogram/pages/import/index.wxml'), 'utf8')
    const pickerTs = readFileSync(join(root, 'miniprogram/components/branch-picker/index.ts'), 'utf8')

    expect(homeWxml).toContain('filter-strip')
    expect(homeWxml).toContain('bindtap="onCycleRadius"')
    expect(homeWxml).toContain('hero-photo')
    expect(homeWxml).toContain('list-photo')
    expect(homeWxml).toContain('binderror="onPhotoError"')
    expect(recWxml).toContain('pick-mask')
    expect(recWxml).toContain('top1-metrics')
    expect(detailWxml).toContain('detail-sticky')
    expect(detailWxml).toContain('bindtap="onCallPhone"')
    expect(searchWxml).toContain('search-bar-box')
    expect(searchWxml).toContain('search-sticky')
    expect(importWxml).toContain('city-chip')
    expect(importWxml).toContain('import-sticky')
    expect(pickerTs).toContain("styleIsolation: 'apply-shared'")
  })
})
