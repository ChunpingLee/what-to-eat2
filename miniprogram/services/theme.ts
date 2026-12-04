export type ThemeId = 'editorial' | 'popzine'

export const THEME_STORAGE_KEY = 'zui_xiang_chi_sha_theme_v1'

export interface ThemeOption {
  id: ThemeId
  name: string
  enName: string
  desc: string
  previewBg: string
  previewCard: string
  previewAccent: string
  previewHero: string
  previewBorder: string
}

export const THEME_OPTIONS: readonly ThemeOption[] = [
  {
    id: 'editorial',
    name: '暖纸杂志',
    enName: 'Editorial Bistro',
    desc: '暖亚麻纸感 · 柿红暖光 · 鲜活耐看',
    previewBg: '#F7F4EE',
    previewCard: '#FFFFFF',
    previewAccent: '#D95D39',
    previewHero: 'linear-gradient(135deg, #D95D39, #F09356)',
    previewBorder: '#E6DFD3',
  },
  {
    id: 'popzine',
    name: '多巴胺贴纸',
    enName: 'Pop Zine',
    desc: '奶油底色 · 墨黑硬边 · 潮玩物理反馈',
    previewBg: '#FFF8E2',
    previewCard: '#FFFFFF',
    previewAccent: '#FF5A36',
    previewHero: '#FFD23F',
    previewBorder: '#1E1916',
  },
]

export interface ThemeStorage {
  getStorageSync(key: string): unknown
  setStorageSync(key: string, data: unknown): void
  removeStorageSync(key: string): void
}

export function isThemeId(value: unknown): value is ThemeId {
  return value === 'editorial' || value === 'popzine'
}

function resolveStorage(custom?: ThemeStorage): ThemeStorage | undefined {
  if (custom) return custom
  if (typeof wx !== 'undefined' && typeof wx.getStorageSync === 'function') return wx
  return undefined
}

/** 读取当前选定主题；缺失或异常时回落至默认「暖纸杂志」。 */
export function readTheme(storage?: ThemeStorage): ThemeId {
  const store = resolveStorage(storage)
  if (!store) return 'editorial'
  try {
    const raw = store.getStorageSync(THEME_STORAGE_KEY)
    return isThemeId(raw) ? raw : 'editorial'
  } catch {
    return 'editorial'
  }
}

/** 持久化主题偏好，忽略存储容量异常。 */
export function saveTheme(theme: ThemeId, storage?: ThemeStorage): void {
  if (!isThemeId(theme)) return
  const store = resolveStorage(storage)
  if (!store) return
  try {
    store.setStorageSync(THEME_STORAGE_KEY, theme)
  } catch {
    // 忽略本地存储异常，保证切换视觉不中断。
  }
}

/** 账号注销时清理本地主题偏好，恢复默认暖纸主题。 */
export function clearTheme(storage?: ThemeStorage): void {
  const store = resolveStorage(storage)
  if (!store) return
  try {
    store.removeStorageSync(THEME_STORAGE_KEY)
  } catch {
    // 忽略清理异常。
  }
}

export function navigationBarColorForTheme(theme: ThemeId): {
  frontColor: '#000000'
  backgroundColor: string
} {
  return {
    frontColor: '#000000',
    backgroundColor: theme === 'popzine' ? '#FFF8E2' : '#F7F4EE',
  }
}

/** 同步系统导航栏背景色与当前主题纸色一致。 */
export function applyNavigationBarTheme(theme: ThemeId): void {
  if (typeof wx === 'undefined' || typeof wx.setNavigationBarColor !== 'function') return
  try {
    const color = navigationBarColorForTheme(theme)
    wx.setNavigationBarColor({
      frontColor: color.frontColor,
      backgroundColor: color.backgroundColor,
      animation: { duration: 180, timingFunc: 'easeOut' },
    })
  } catch {
    // 导航栏未就绪时静默忽略。
  }
}

export interface ThemeSyncTarget {
  setData(data: { theme: ThemeId }): void
  getTabBar?(): { setData(data: { theme?: ThemeId }): void } | undefined
}

/** 将最新主题状态同步到当前页面、悬浮底栏与系统顶栏。 */
export function syncPageTheme(page: ThemeSyncTarget, storage?: ThemeStorage): ThemeId {
  const theme = readTheme(storage)
  page.setData({ theme })
  page.getTabBar?.()?.setData({ theme })
  applyNavigationBarTheme(theme)
  return theme
}
