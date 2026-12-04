import type { FavoriteEntry } from '../../shared/favorites'
import { deleteAccount, listFavoriteEntries } from '../../services/cloud'
import { clearHomeSnapshot } from '../../services/home-cache'

export interface FoodStats {
  total: number
  want: number
  visited: number
  love: number
  avoid: number
  dishesCount: number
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
  stats: FoodStats
  deleting: boolean
  errorMessage: string
}

interface SettingsPage {
  data: SettingsData
  setData(data: Partial<SettingsData>): void
  getTabBar?(): { setData(data: { selected?: number; hidden?: boolean }): void } | undefined
  onShow(): void
  onDeleteAccount(): Promise<void>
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
  clearLocalCache() { clearHomeSnapshot() },
  relaunch(url) { wx.reLaunch({ url }) },
})

if (typeof Page === 'function') {
  Page<SettingsPage>({
    data: {
      stats: { total: 0, want: 0, visited: 0, love: 0, avoid: 0, dishesCount: 0 },
      deleting: false,
      errorMessage: '',
    },

    onShow(this: SettingsPage) {
      this.getTabBar?.()?.setData({ selected: 2, hidden: false })
      void listFavoriteEntries()
        .then(entries => this.setData({ stats: computeFoodStats(entries) }))
        .catch(() => undefined)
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
  })
}
