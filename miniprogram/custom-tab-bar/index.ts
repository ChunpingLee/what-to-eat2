import { readTheme, type ThemeId } from '../services/theme'

const TAB_URLS = ['/pages/home/index', '/pages/recommend/index', '/pages/settings/index']

interface TabBarTapEvent {
  currentTarget: { dataset: Record<string, unknown> }
}

interface TabBarComponent {
  data: { selected: number; hidden: boolean; theme: ThemeId }
  setData(data: Partial<TabBarComponent['data']>): void
  onTap(event: TabBarTapEvent): void
}

if (typeof Component === 'function') {
  Component<TabBarComponent>({
    options: {
      styleIsolation: 'apply-shared',
    },
    data: {
      selected: 0,
      hidden: false,
      theme: readTheme(),
    },
    lifetimes: {
      attached(this: TabBarComponent) {
        this.setData({ theme: readTheme() })
      },
    },
    methods: {
      onTap(this: TabBarComponent, event: TabBarTapEvent) {
        const index = Number(event.currentTarget.dataset.index)
        const url = TAB_URLS[index]
        if (!url || index === this.data.selected) return
        wx.switchTab({ url })
      },
    },
  })
}
