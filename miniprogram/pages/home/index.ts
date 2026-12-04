import type { FavoriteFilter } from '../../shared/favorites'
import type { GeoPoint } from '../../shared/types'
import { listFavoriteEntries } from '../../services/cloud'
import { clearHomeSnapshot, readHomeSnapshot, saveHomeSnapshot } from '../../services/home-cache'
import { chooseManualLocation, getCurrentLocation } from '../../services/location'
import { readTheme, syncPageTheme, type ThemeId } from '../../services/theme'
import {
  createHomeController,
  cycleHomeRadius,
  formatHomeRadiusLabel,
  type HomeCounts,
  type HomeFavorite,
  type HomeMapMarker,
} from './controller'

const controller = createHomeController({ listFavoriteEntries })
/** 0 表示「全部」：不按距离过滤，仅按距离升序展示全部收藏。 */
const radiusOptions = [0, 1, 3, 5, 10] as const

type DisplayStatus = 'loading' | 'ready' | 'empty' | 'locationRequired' | 'error'
type ViewMode = 'list' | 'map'

interface FilterOption {
  value: FavoriteFilter
  label: string
}

const filterOptions: readonly FilterOption[] = [
  { value: 'all', label: '全部' },
  { value: 'want', label: '想去吃' },
  { value: 'love', label: '红榜' },
  { value: 'avoid', label: '避雷' },
]

interface HomeData {
  theme: ThemeId
  status: DisplayStatus
  refreshing: boolean
  center?: GeoPoint
  radiusMeters: number
  radiusLabel: string
  radiusOptions: readonly number[]
  statusFilter: FavoriteFilter
  filterOptions: readonly FilterOption[]
  viewMode: ViewMode
  items: HomeFavorite[]
  counts: HomeCounts
  markers: HomeMapMarker[]
  activeMapItem?: HomeFavorite
  showRecommend: boolean
  errorMessage: string
}

interface RadiusEvent {
  currentTarget: { dataset: { radius: number } }
}

interface FilterEvent {
  currentTarget: { dataset: { filter?: unknown } }
}

interface ViewModeEvent {
  currentTarget: { dataset: { mode?: unknown } }
}

interface MarkerEvent {
  detail: { markerId?: unknown }
}

interface OpenLocationEvent {
  currentTarget: { dataset: Record<string, unknown> }
}

interface HomePage {
  data: HomeData
  setData(data: Partial<HomeData>): void
  getTabBar?(): { setData(data: { selected?: number; hidden?: boolean; theme?: ThemeId }): void } | undefined
  onLoad(): void
  onShow(): void
  loadHome(center: GeoPoint, radiusMeters: number, filter?: FavoriteFilter, silent?: boolean): Promise<void>
  requestCurrentLocation(silent?: boolean): Promise<void>
  onRadiusChange(event: RadiusEvent): void
  onCycleRadius(): void
  onFilterChange(event: FilterEvent): void
  onViewModeChange(event: ViewModeEvent): void
  onMarkerTap(event: MarkerEvent): void
  onManualLocation(): void
  onRetry(): void
  onOpenLocation(event: OpenLocationEvent): void
  onPhotoError(event: OpenLocationEvent): void
}

Page<HomePage>({
  data: {
    theme: readTheme(),
    status: 'loading',
    refreshing: false,
    radiusMeters: 0,
    radiusLabel: formatHomeRadiusLabel(0),
    radiusOptions,
    statusFilter: 'all',
    filterOptions,
    viewMode: 'list',
    items: [],
    counts: { all: 0, want: 0, visited: 0, love: 0, avoid: 0 },
    markers: [],
    showRecommend: true,
    errorMessage: '',
  },

  onLoad(this: HomePage) {
    syncPageTheme(this)
    const cached = readHomeSnapshot()
    if (cached && cached.items.length > 0) {
      this.setData({
        status: 'ready',
        refreshing: true,
        radiusMeters: cached.radiusMeters,
        radiusLabel: formatHomeRadiusLabel(cached.radiusMeters),
        statusFilter: cached.statusFilter,
        items: cached.items,
        counts: cached.counts,
        activeMapItem: cached.items[0],
        errorMessage: '',
      })
      void this.requestCurrentLocation(true)
      return
    }
    void this.requestCurrentLocation(false)
  },

  onShow(this: HomePage) {
    const theme = syncPageTheme(this)
    this.getTabBar?.()?.setData({ selected: 0, hidden: false, theme })
    if (this.data.center && this.data.status !== 'loading') {
      void this.loadHome(this.data.center, this.data.radiusMeters, this.data.statusFilter, true)
    }
  },

  async loadHome(
    this: HomePage,
    center: GeoPoint,
    radiusMeters: number,
    filter: FavoriteFilter = this.data.statusFilter,
    silent = false,
  ) {
    const radiusLabel = formatHomeRadiusLabel(radiusMeters)
    if (!silent) {
      this.setData({ status: 'loading', refreshing: false, center, radiusMeters, radiusLabel, statusFilter: filter, errorMessage: '' })
    } else {
      this.setData({ refreshing: true, center, radiusMeters, radiusLabel, statusFilter: filter, errorMessage: '' })
    }
    const state = await controller.load(center, radiusMeters, filter)
    if (state.status === 'ready') {
      saveHomeSnapshot({ radiusMeters, statusFilter: filter, items: state.items, counts: state.counts })
    } else if (state.status === 'empty' && radiusMeters === 0 && filter === 'all') {
      clearHomeSnapshot()
    }
    this.setData({
      status: state.status,
      refreshing: false,
      center,
      radiusMeters,
      radiusLabel,
      statusFilter: filter,
      items: state.items,
      counts: state.counts,
      markers: state.markers,
      activeMapItem: state.items[0],
      showRecommend: state.showRecommend,
      errorMessage: state.status === 'error' ? state.errorMessage : '',
    })
  },

  async requestCurrentLocation(this: HomePage, silent = false) {
    try {
      await this.loadHome(await getCurrentLocation(), this.data.radiusMeters, this.data.statusFilter, silent)
    } catch {
      this.setData({ status: 'locationRequired', refreshing: false, errorMessage: '' })
    }
  },

  onRadiusChange(this: HomePage, event: RadiusEvent) {
    const radiusMeters = event.currentTarget.dataset.radius * 1_000
    if (this.data.center) void this.loadHome(this.data.center, radiusMeters, this.data.statusFilter)
    else this.setData({ radiusMeters, radiusLabel: formatHomeRadiusLabel(radiusMeters) })
  },

  onCycleRadius(this: HomePage) {
    const radiusMeters = cycleHomeRadius(this.data.radiusMeters)
    if (this.data.center) void this.loadHome(this.data.center, radiusMeters, this.data.statusFilter)
    else this.setData({ radiusMeters, radiusLabel: formatHomeRadiusLabel(radiusMeters) })
  },

  onFilterChange(this: HomePage, event: FilterEvent) {
    const filter = event.currentTarget.dataset.filter
    if (filter !== 'all' && filter !== 'want' && filter !== 'love' && filter !== 'avoid' && filter !== 'visited') return
    if (filter === this.data.statusFilter) return
    if (this.data.center) void this.loadHome(this.data.center, this.data.radiusMeters, filter)
    else this.setData({ statusFilter: filter })
  },

  onViewModeChange(this: HomePage, event: ViewModeEvent) {
    const mode = event.currentTarget.dataset.mode
    if (mode !== 'list' && mode !== 'map') return
    this.setData({ viewMode: mode, activeMapItem: this.data.activeMapItem ?? this.data.items[0] })
  },

  onMarkerTap(this: HomePage, event: MarkerEvent) {
    const index = Number(event.detail?.markerId)
    if (!Number.isInteger(index) || index < 0 || index >= this.data.items.length) return
    this.setData({ activeMapItem: this.data.items[index] })
  },

  onManualLocation(this: HomePage) {
    void chooseManualLocation()
      .then(center => this.loadHome(center, this.data.radiusMeters, this.data.statusFilter))
      .catch(() => this.setData({ status: 'locationRequired' }))
  },

  onRetry(this: HomePage) {
    if (this.data.center) void this.loadHome(this.data.center, this.data.radiusMeters, this.data.statusFilter)
    else void this.requestCurrentLocation()
  },

  onOpenLocation(this: HomePage, event: OpenLocationEvent) {
    const latitude = Number(event.currentTarget.dataset.latitude)
    const longitude = Number(event.currentTarget.dataset.longitude)
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return
    wx.openLocation({
      latitude,
      longitude,
      name: typeof event.currentTarget.dataset.name === 'string' ? event.currentTarget.dataset.name : '',
      address: typeof event.currentTarget.dataset.address === 'string' ? event.currentTarget.dataset.address : '',
      scale: 16,
    })
  },

  onPhotoError(this: HomePage, event: OpenLocationEvent) {
    const poiId = typeof event.currentTarget.dataset.poiId === 'string' ? event.currentTarget.dataset.poiId : ''
    if (!poiId) return
    const items = this.data.items.map(item => (
      item.poiId === poiId ? { ...item, photoUrl: undefined } : item
    ))
    const activeMapItem = this.data.activeMapItem?.poiId === poiId
      ? { ...this.data.activeMapItem, photoUrl: undefined }
      : this.data.activeMapItem
    this.setData({ items, activeMapItem })
  },

})
