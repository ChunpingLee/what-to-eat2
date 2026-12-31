import type { FavoriteEntry } from '../../shared/favorites'
import { deleteAccount, listFavoriteEntries } from '../../services/cloud'
import { clearHomeSnapshot } from '../../services/home-cache'
import {
  THEME_OPTIONS,
  clearTheme,
  isThemeId,
  readTheme,
  saveTheme,
  syncPageTheme,
  type ThemeId,
  type ThemeOption,
} from '../../services/theme'

export interface FoodStats {
  total: number
  want: number
  visited: number
  love: number
  avoid: number
  dishesCount: number
}

export function readVersionLabel(getAccountInfo?: () => WxAccountInfo | undefined): string {
  let info: WxAccountInfo | undefined
  try {
    info = getAccountInfo
      ? getAccountInfo()
      : (typeof wx !== 'undefined' ? wx.getAccountInfoSync?.() : undefined)
  } catch {
    return ''
  }

  const version = info?.miniProgram?.version?.trim()
  if (version) return `v${version.replace(/^v/i, '')}`

  const envVersion = info?.miniProgram?.envVersion
  if (envVersion === 'trial') return '体验版'
  if (envVersion === 'develop') return '开发版'
  return ''
}

export function computeFoodStats(entries: readonly FavoriteEntry[]): FoodStats {
  let want = 0
  let visited = 0
  let love = 0
  let avoid = 0
  let dishesCount = 0

  for (const entry of entries) {
    if (entry.meta.status === 'visited') visited += 1
    else want += 1
    if (entry.meta.verdict === 'love') love += 1
    if (entry.meta.verdict === 'avoid') avoid += 1
    dishesCount += entry.meta.recommendedDishes?.length ?? 0
  }

  return {
    total: entries.length,
    want,
    visited,
    love,
    avoid,
    dishesCount,
  }
}

export function createDeleteAccountAction(deps: {
  confirm(): Promise<boolean>
  deleteAccount(): Promise<unknown>
  clearLocalCache?(): void
  relaunch(url: string): void
}) {
  return async () => {
    if (!await deps.confirm()) return { deleted: false }
    await deps.deleteAccount()
    deps.clearLocalCache?.()
    deps.relaunch('/pages/home/index')
    return { deleted: true }
  }
}

interface SettingsData {
  theme: ThemeId
  themeOptions: readonly ThemeOption[]
  stats: FoodStats
  versionLabel: string
  deleting: boolean
  errorMessage: string
}

interface ThemeSelectEvent {
  currentTarget: { dataset: { theme?: unknown } }
}

interface SettingsPage {
  data: SettingsData
  setData(data: Partial<SettingsData>): void
  getTabBar?(): { setData(data: { selected?: number; hidden?: boolean; theme?: ThemeId }): void } | undefined
  onLoad(): void
  onShow(): void
  onSelectTheme(event: ThemeSelectEvent): void
  onDeleteAccount(): Promise<void>
  onShareAppMessage(): MiniProgramShareMessage
}

const deleteAccountAction = createDeleteAccountAction({
  async confirm() {
    const result = await wx.showModal({
      title: '确认注销账号？',
      content: '注销后将永久删除你的收藏、导入记录和推荐反馈，且无法恢复。',
      confirmText: '确认删除',
      confirmColor: '#b91c1c',
    })
    return result.confirm
  },
  deleteAccount,
  clearLocalCache() {
    clearHomeSnapshot()
    clearTheme()
  },
  relaunch(url) { wx.reLaunch({ url }) },
})

if (typeof Page === 'function') {
  Page<SettingsPage>({
    data: {
      theme: readTheme(),
      themeOptions: THEME_OPTIONS,
      stats: { total: 0, want: 0, visited: 0, love: 0, avoid: 0, dishesCount: 0 },
      versionLabel: readVersionLabel(),
      deleting: false,
      errorMessage: '',
    },

    onLoad(this: SettingsPage) {
      syncPageTheme(this)
    },

    onShow(this: SettingsPage) {
      const theme = syncPageTheme(this)
      this.getTabBar?.()?.setData({ selected: 2, hidden: false, theme })
      void listFavoriteEntries()
        .then(entries => this.setData({ stats: computeFoodStats(entries) }))
        .catch(() => undefined)
    },

    onSelectTheme(this: SettingsPage, event: ThemeSelectEvent) {
      const next = event.currentTarget.dataset.theme
      if (!isThemeId(next) || next === this.data.theme) return
      saveTheme(next)
      syncPageTheme(this)
    },

    async onDeleteAccount(this: SettingsPage) {
      if (this.data.deleting) return
      this.setData({ deleting: true, errorMessage: '' })
      try {
        await deleteAccountAction()
      } catch (error) {
        const message = error instanceof Error && error.message ? error.message : '注销失败，请重试'
        this.setData({ errorMessage: message })
      } finally {
        this.setData({ deleting: false })
      }
    },

    onShareAppMessage(this: SettingsPage): MiniProgramShareMessage {
      return {
        title: '不知道吃啥？把你的私藏美食清单放进来摇一摇！',
        path: '/pages/home/index',
      }
    },
  })
}
