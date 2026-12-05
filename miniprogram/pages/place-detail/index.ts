import type {
  FavoriteMeta,
  FavoriteStatus,
  FavoriteUpdatePatch,
  FavoriteVerdict,
  Place,
} from '../../shared/favorites'
import type { FavoriteBatchResult } from '../../services/cloud'
import {
  addFavoriteBatch,
  enrichPublicPlaces,
  fusePublicPlace,
  getFavoriteMeta,
  removeFavorite,
  resolveSharedPlace,
  updateFavorite,
} from '../../services/cloud'
import { buildShareDetailPath, validateSharePoiId } from '../../shared/share'
import { readTheme, syncPageTheme, type ThemeId } from '../../services/theme'
import { categoryEmoji, normalizePhotoUrl } from '../home/controller'

export interface ShareOptions { v: 1; poiId: string }

export function parseShareOptions(options: Record<string, unknown>): ShareOptions {
  if (options.v !== '1' && options.v !== 1) throw new Error('INVALID_SHARE_PAYLOAD')
  if (typeof options.poiId !== 'string' || !options.poiId) throw new Error('INVALID_SHARE_PAYLOAD')
  let poiId: string
  try { poiId = decodeURIComponent(options.poiId).trim() } catch { throw new Error('INVALID_SHARE_PAYLOAD') }
  return { v: 1, poiId: validateSharePoiId(poiId) }
}

export function sharePathFor(poiId: string) {
  return buildShareDetailPath(poiId)
}

export function createPlaceDetailController(api: {
  resolveSharedPlace(payload: ShareOptions): Promise<Place>
  addFavoriteBatch(poiIds: string[]): Promise<FavoriteBatchResult>
  getFavoriteMeta?(poiId: string): Promise<FavoriteMeta | undefined>
  updateFavorite?(poiId: string, patch: FavoriteUpdatePatch): Promise<FavoriteMeta>
  removeFavorite?(poiId: string): Promise<{ removed: string }>
  fusePublicPlace?(poiId: string): Promise<Place | undefined>
  enrichPublicPlaces?(poiIds: string[]): Promise<Place[]>
}) {
  let loadedPlace: Place | undefined
  return {
    async load(payload: ShareOptions) {
      loadedPlace = await api.resolveSharedPlace(payload)
      return loadedPlace
    },
    async addFavorite() {
      if (!loadedPlace) throw new Error('PLACE_NOT_LOADED')
      return api.addFavoriteBatch([loadedPlace.poiId])
    },
    async loadMyFavorite() {
      if (!loadedPlace || !api.getFavoriteMeta) return undefined
      return api.getFavoriteMeta(loadedPlace.poiId)
    },
    async saveMyFavorite(patch: FavoriteUpdatePatch) {
      if (!loadedPlace || !api.updateFavorite) throw new Error('FAVORITE_UPDATE_UNAVAILABLE')
      return api.updateFavorite(loadedPlace.poiId, patch)
    },
    async removeMyFavorite() {
      if (!loadedPlace || !api.removeFavorite) throw new Error('FAVORITE_REMOVE_UNAVAILABLE')
      return api.removeFavorite(loadedPlace.poiId)
    },
    async fusePlace() {
      if (!loadedPlace || !api.fusePublicPlace) return undefined
      const fused = await api.fusePublicPlace(loadedPlace.poiId)
      if (fused) {
        const merged = !fused.enrichment && loadedPlace.enrichment
          ? { ...fused, enrichment: loadedPlace.enrichment }
          : fused
        loadedPlace = merged
        return merged
      }
      return undefined
    },
    async enrichPlace() {
      if (!loadedPlace || loadedPlace.enrichment || !api.enrichPublicPlaces) return undefined
      const [enriched] = await api.enrichPublicPlaces([loadedPlace.poiId])
      if (enriched?.enrichment) {
        loadedPlace = { ...loadedPlace, enrichment: enriched.enrichment }
        return loadedPlace
      }
      return undefined
    },
  }
}

interface DetailPhotoSlide {
  url: string
  title: string
}

export interface PlaceDetailMarker {
  id: number
  latitude: number
  longitude: number
  title: string
  width: number
  height: number
  callout: {
    content: string
    color: string
    fontSize: number
    borderRadius: number
    bgColor: string
    padding: number
    display: 'ALWAYS'
  }
}

export interface PlaceDetailView {
  photoSlides: DetailPhotoSlide[]
  displayPhotos: string[]
  coverEmoji: string
  cleanCategories: string[]
  categoriesText: string
  locationBadge: string
  floorBadge: string
  amapDishes: string[]
  aiDishes: string[]
  featureTags: string[]
  hasHighlightSection: boolean
  weeklyOpeningHours: string
  showWeeklyToggle: boolean
  phoneList: string[]
  mapMarkers: PlaceDetailMarker[]
}

const GENERIC_CATEGORY_LABELS = new Set(['餐饮服务', '餐饮'])

export function formatFloorLabel(raw?: string): string {
  const clean = typeof raw === 'string' ? raw.trim() : ''
  if (!clean) return ''
  if (/层$|楼$/i.test(clean)) return clean
  if (/^-?\d+$/.test(clean)) {
    const num = Number(clean)
    if (num < 0) return `B${Math.abs(num)} 层`
    return `L${clean} 层`
  }
  return `${clean} 层`
}

function splitTagItems(values?: string[]): string[] {
  if (!Array.isArray(values)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of values) {
    if (typeof raw !== 'string') continue
    for (const part of raw.split(/[;,，、|]+/)) {
      const clean = part.trim()
      if (!clean || seen.has(clean)) continue
      seen.add(clean)
      result.push(clean)
    }
  }
  return result
}

function normalizePhoneNumbers(raw?: string): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return []
  const seen = new Set<string>()
  const list: string[] = []
  for (const part of raw.split(/[;；,，\s]+/)) {
    const clean = part.trim()
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    list.push(clean)
  }
  return list
}

export function buildPlaceDetailView(place: Place, failedPhotoUrls?: ReadonlySet<string>): PlaceDetailView {
  const seenPhotoUrls = new Set<string>()
  const photoSlides: DetailPhotoSlide[] = []
  const pushPhoto = (rawUrl: string, rawTitle?: string) => {
    const url = normalizePhotoUrl(rawUrl)
    if (!url || failedPhotoUrls?.has(url) || seenPhotoUrls.has(url)) return
    seenPhotoUrls.add(url)
    photoSlides.push({ url, title: typeof rawTitle === 'string' ? rawTitle.trim() : '' })
  }
  for (const item of place.photoItems ?? []) {
    if (typeof item?.url === 'string') pushPhoto(item.url, item.title)
  }
  for (const rawUrl of place.photos ?? []) {
    if (typeof rawUrl === 'string') pushPhoto(rawUrl)
  }
  const displayPhotos = photoSlides.map(slide => slide.url)

  const rawCategories = splitTagItems(place.categories)
  const refinedCategories = rawCategories.filter(item => !GENERIC_CATEGORY_LABELS.has(item))
  const cleanCategories = refinedCategories.length > 0 ? refinedCategories : rawCategories
  const categoriesText = cleanCategories.join(' · ')

  const locationParts: string[] = []
  if (place.district?.trim()) locationParts.push(place.district.trim())
  if (place.businessArea?.trim() && !locationParts.includes(place.businessArea.trim())) {
    locationParts.push(place.businessArea.trim())
  }
  const locationBadge = locationParts.join(' · ')
  const floorBadge = formatFloorLabel(place.floor)

  const categorySet = new Set(rawCategories)
  const amapDishes = splitTagItems(place.tags)
    .filter(item => !categorySet.has(item))
    .slice(0, 12)
  const amapDishSet = new Set(amapDishes)
  const aiDishes = splitTagItems(place.enrichment?.signatureDishes)
    .filter(item => !amapDishSet.has(item))
    .slice(0, 6)

  const featureSeen = new Set<string>()
  const featureTags: string[] = []
  for (const tag of [
    ...splitTagItems(place.highlightTags),
    ...(place.enrichment?.flavorTags ?? []),
    ...(place.enrichment?.sceneTags ?? []),
  ]) {
    const clean = tag.trim()
    if (!clean || amapDishSet.has(clean) || featureSeen.has(clean)) continue
    featureSeen.add(clean)
    featureTags.push(clean)
    if (featureTags.length >= 10) break
  }

  const hasHighlightSection = Boolean(
    amapDishes.length > 0
    || aiDishes.length > 0
    || featureTags.length > 0
    || place.enrichment?.oneLiner?.trim(),
  )

  const weeklyOpeningHours = place.weeklyOpeningHours?.trim() ?? ''
  const todayHours = place.openingHours?.trim() ?? ''
  const showWeeklyToggle = Boolean(weeklyOpeningHours && weeklyOpeningHours !== todayHours)

  const phoneList = normalizePhoneNumbers(place.phone)
  const mapMarkers: PlaceDetailMarker[] = [{
    id: 1,
    latitude: place.location.latitude,
    longitude: place.location.longitude,
    title: place.name,
    width: 28,
    height: 36,
    callout: {
      content: floorBadge ? `${place.name}（${floorBadge}）` : place.name,
      color: '#2B211C',
      fontSize: 12,
      borderRadius: 10,
      bgColor: '#FFFFFF',
      padding: 6,
      display: 'ALWAYS',
    },
  }]

  return {
    photoSlides,
    displayPhotos,
    coverEmoji: categoryEmoji(place),
    cleanCategories,
    categoriesText,
    locationBadge,
    floorBadge,
    amapDishes,
    aiDishes,
    featureTags,
    hasHighlightSection,
    weeklyOpeningHours,
    showWeeklyToggle,
    phoneList,
    mapMarkers,
  }
}

type DetailStatus = 'loading' | 'ready' | 'error'
type NoteMood = 'want' | 'love' | 'ok' | 'avoid'

interface MoodOption {
  value: NoteMood
  label: string
}

const MOOD_OPTIONS: readonly MoodOption[] = [
  { value: 'want', label: '想去吃' },
  { value: 'love', label: '红榜·还想吃' },
  { value: 'ok', label: '吃过·一般' },
  { value: 'avoid', label: '避雷' },
]

interface DetailData {
  theme: ThemeId
  status: DetailStatus
  place?: Place
  photoSlides: DetailPhotoSlide[]
  displayPhotos: string[]
  currentPhotoIndex: number
  coverEmoji: string
  cleanCategories: string[]
  categoriesText: string
  locationBadge: string
  floorBadge: string
  amapDishes: string[]
  aiDishes: string[]
  featureTags: string[]
  hasHighlightSection: boolean
  weeklyOpeningHours: string
  showWeeklyToggle: boolean
  weeklyHoursExpanded: boolean
  phoneList: string[]
  mapMarkers: PlaceDetailMarker[]
  adding: boolean
  favoriteAdded: boolean
  mood: NoteMood
  moodOptions: readonly MoodOption[]
  dishesText: string
  noteText: string
  savingNote: boolean
  saveFeedback: string
  removing: boolean
  errorMessage: string
}

interface InputEvent {
  detail: { value?: unknown }
}

interface MoodEvent {
  currentTarget: { dataset: { mood?: unknown } }
}

interface PlaceDetailPage {
  data: DetailData
  /** Non-reactive input store: writing here keeps iOS same-layer inputs stable. */
  values?: { dishesText: string; noteText: string }
  /** Non-reactive broken photo set so background fuse/enrich refreshes do not restore bad URLs. */
  failedPhotoUrls?: Set<string>
  setData(data: Partial<DetailData>): void
  onLoad(options: Record<string, unknown>): void
  onShow(): void
  applyPlaceData(place: Place): void
  applyFavoriteMeta(meta?: FavoriteMeta): void
  onOpenLocation(): void
  onCopyAddress(): void
  onToggleWeeklyHours(): void
  onCallPhone(): void
  onSwiperChange(event: { detail: { current?: unknown } }): void
  onPreviewPhoto(event: { currentTarget: { dataset: { src?: unknown } } }): void
  onPhotoError(event: { currentTarget: { dataset: { src?: unknown } } }): void
  onAddFavorite(): Promise<void>
  onMoodSelect(event: MoodEvent): void
  onDishesInput(event: InputEvent): void
  onNoteInput(event: InputEvent): void
  onSaveNote(): Promise<void>
  onRemoveFavorite(): Promise<void>
  onShareAppMessage(): MiniProgramShareMessage
}

const controller = createPlaceDetailController({
  resolveSharedPlace,
  addFavoriteBatch,
  getFavoriteMeta,
  updateFavorite,
  removeFavorite,
  fusePublicPlace,
  enrichPublicPlaces,
})

function visibleError(error: unknown) {
  return error instanceof Error && error.message ? error.message : '操作失败，请稍后重试'
}

function moodFromMeta(meta: FavoriteMeta): NoteMood {
  if (meta.verdict === 'love' || meta.verdict === 'ok' || meta.verdict === 'avoid') return meta.verdict
  return 'want'
}

function patchFromMood(mood: NoteMood): { status: FavoriteStatus; verdict: FavoriteVerdict | null } {
  if (mood === 'want') return { status: 'want', verdict: null }
  return { status: 'visited', verdict: mood }
}

function parseDishes(raw: string): string[] {
  return [...new Set(raw.split(/[\s,，、/]+/).map(item => item.trim()).filter(Boolean))].slice(0, 10)
}

if (typeof Page === 'function') {
  Page<PlaceDetailPage>({
    data: {
      theme: readTheme(),
      status: 'loading',
      photoSlides: [],
      displayPhotos: [],
      currentPhotoIndex: 0,
      coverEmoji: '🍽️',
      cleanCategories: [],
      categoriesText: '',
      locationBadge: '',
      floorBadge: '',
      amapDishes: [],
      aiDishes: [],
      featureTags: [],
      hasHighlightSection: false,
      weeklyOpeningHours: '',
      showWeeklyToggle: false,
      weeklyHoursExpanded: false,
      phoneList: [],
      mapMarkers: [],
      adding: false,
      favoriteAdded: false,
      mood: 'want',
      moodOptions: MOOD_OPTIONS,
      dishesText: '',
      noteText: '',
      savingNote: false,
      saveFeedback: '',
      removing: false,
      errorMessage: '',
    },

    onLoad(this: PlaceDetailPage, options: Record<string, unknown>) {
      syncPageTheme(this)
      this.values = { dishesText: '', noteText: '' }
      this.failedPhotoUrls = new Set<string>()
      let payload: ShareOptions
      try { payload = parseShareOptions(options) } catch (error) {
        this.setData({ status: 'error', errorMessage: visibleError(error) })
        return
      }
      void controller.load(payload).then(place => {
        this.setData({ status: 'ready', currentPhotoIndex: 0, weeklyHoursExpanded: false, errorMessage: '' })
        this.applyPlaceData(place)
        void controller.loadMyFavorite().then(meta => this.applyFavoriteMeta(meta)).catch(() => undefined)
        void controller.fusePlace().then(fused => {
          if (fused) this.applyPlaceData(fused)
        }).catch(() => undefined)
        if (!place.enrichment) {
          void controller.enrichPlace().then(enriched => {
            if (enriched) this.applyPlaceData(enriched)
          }).catch(() => undefined)
        }
      }).catch(error => this.setData({ status: 'error', errorMessage: visibleError(error) }))
    },

    onShow(this: PlaceDetailPage) {
      syncPageTheme(this)
    },

    applyPlaceData(this: PlaceDetailPage, place: Place) {
      const view = buildPlaceDetailView(place, this.failedPhotoUrls)
      const currentPhotoIndex = view.photoSlides.length > 0
        ? Math.min(this.data.currentPhotoIndex, view.photoSlides.length - 1)
        : 0
      this.setData({
        place,
        ...view,
        currentPhotoIndex,
      })
    },

    applyFavoriteMeta(this: PlaceDetailPage, meta?: FavoriteMeta) {
      if (!meta) {
        this.values = { dishesText: '', noteText: '' }
        this.setData({ favoriteAdded: false, mood: 'want', dishesText: '', noteText: '' })
        return
      }
      const dishesText = meta.recommendedDishes?.join('、') ?? ''
      const noteText = meta.note ?? ''
      this.values = { dishesText, noteText }
      this.setData({
        favoriteAdded: true,
        mood: moodFromMeta(meta),
        dishesText,
        noteText,
      })
    },

    onOpenLocation(this: PlaceDetailPage) {
      const place = this.data.place
      if (!place) return
      wx.openLocation({
        latitude: place.location.latitude,
        longitude: place.location.longitude,
        name: place.name,
        address: place.address || '',
        scale: 17,
      })
    },

    onCopyAddress(this: PlaceDetailPage) {
      const address = this.data.place?.address?.trim()
      if (!address) return
      wx.setClipboardData({
        data: address,
        success: () => {
          wx.showToast({ title: '地址已复制', icon: 'none' })
        },
        fail: () => undefined,
      })
    },

    onToggleWeeklyHours(this: PlaceDetailPage) {
      if (!this.data.showWeeklyToggle) return
      this.setData({ weeklyHoursExpanded: !this.data.weeklyHoursExpanded })
    },

    onCallPhone(this: PlaceDetailPage) {
      const phoneList = this.data.phoneList
      if (!phoneList.length) return
      if (phoneList.length === 1) {
        wx.makePhoneCall({ phoneNumber: phoneList[0], fail: () => undefined })
        return
      }
      wx.showActionSheet({
        itemList: phoneList,
        success: result => {
          const picked = phoneList[result.tapIndex]
          if (picked) wx.makePhoneCall({ phoneNumber: picked, fail: () => undefined })
        },
        fail: () => undefined,
      })
    },

    onSwiperChange(this: PlaceDetailPage, event: { detail: { current?: unknown } }) {
      const current = typeof event.detail?.current === 'number' && Number.isFinite(event.detail.current)
        ? event.detail.current
        : 0
      this.setData({ currentPhotoIndex: current })
    },

    onPreviewPhoto(this: PlaceDetailPage, event: { currentTarget: { dataset: { src?: unknown } } }) {
      const urls = this.data.displayPhotos
      if (!urls.length) return
      const current = typeof event.currentTarget.dataset.src === 'string' && event.currentTarget.dataset.src
        ? event.currentTarget.dataset.src
        : urls[0]
      wx.previewImage({ urls, current, fail: () => undefined })
    },

    onPhotoError(this: PlaceDetailPage, event: { currentTarget: { dataset: { src?: unknown } } }) {
      const failedSrc = typeof event.currentTarget.dataset.src === 'string' ? event.currentTarget.dataset.src : ''
      if (!failedSrc) return
      this.failedPhotoUrls ??= new Set<string>()
      this.failedPhotoUrls.add(failedSrc)
      if (this.data.place) {
        this.applyPlaceData(this.data.place)
        return
      }
      const photoSlides = this.data.photoSlides.filter(item => item.url !== failedSrc)
      const displayPhotos = photoSlides.map(item => item.url)
      this.setData({
        photoSlides,
        displayPhotos,
        currentPhotoIndex: photoSlides.length > 0
          ? Math.min(this.data.currentPhotoIndex, photoSlides.length - 1)
          : 0,
      })
    },

    async onAddFavorite(this: PlaceDetailPage) {
      if (this.data.adding || !this.data.place) return
      this.setData({ adding: true, errorMessage: '' })
      try {
        const result = await controller.addFavorite()
        const poiId = this.data.place.poiId
        const succeeded = result.created.includes(poiId) || result.existing.includes(poiId)
        this.setData({ favoriteAdded: succeeded })
        if (!succeeded) throw new Error(result.failed[0]?.code || 'FAVORITE_WRITE_FAILED')
        void controller.loadMyFavorite().then(meta => this.applyFavoriteMeta(meta)).catch(() => undefined)
      } catch (error) {
        this.setData({ errorMessage: visibleError(error) })
      } finally {
        this.setData({ adding: false })
      }
    },

    onMoodSelect(this: PlaceDetailPage, event: MoodEvent) {
      const mood = event.currentTarget.dataset.mood
      if (mood !== 'want' && mood !== 'love' && mood !== 'ok' && mood !== 'avoid') return
      this.setData({ mood, saveFeedback: '' })
    },

    onDishesInput(this: PlaceDetailPage, event: InputEvent) {
      this.values!.dishesText = typeof event.detail.value === 'string' ? event.detail.value : ''
    },

    onNoteInput(this: PlaceDetailPage, event: InputEvent) {
      this.values!.noteText = typeof event.detail.value === 'string' ? event.detail.value : ''
    },

    async onSaveNote(this: PlaceDetailPage) {
      if (this.data.savingNote || !this.data.favoriteAdded) return
      this.setData({ savingNote: true, saveFeedback: '', errorMessage: '' })
      try {
        const dishes = parseDishes(this.values!.dishesText)
        const note = this.values!.noteText.trim()
        const updated = await controller.saveMyFavorite({
          ...patchFromMood(this.data.mood),
          recommendedDishes: dishes,
          note: note || null,
        })
        this.applyFavoriteMeta(updated)
        this.setData({ saveFeedback: '笔记已保存（仅自己可见）' })
      } catch (error) {
        this.setData({ errorMessage: visibleError(error) })
      } finally {
        this.setData({ savingNote: false })
      }
    },

    async onRemoveFavorite(this: PlaceDetailPage) {
      if (this.data.removing || !this.data.favoriteAdded) return
      const modal = await wx.showModal({
        title: '移出想吃清单？',
        content: '移出后将清除你对这家店的个人笔记和评价。',
        confirmText: '确认移出',
        confirmColor: '#b91c1c',
      })
      if (!modal.confirm) return
      this.setData({ removing: true, errorMessage: '' })
      try {
        await controller.removeMyFavorite()
        this.applyFavoriteMeta(undefined)
        this.setData({ saveFeedback: '' })
      } catch (error) {
        this.setData({ errorMessage: visibleError(error) })
      } finally {
        this.setData({ removing: false })
      }
    },

    onShareAppMessage(this: PlaceDetailPage) {
      const place = this.data.place
      return {
        title: place ? `想吃「${place.name}」` : '分享一家餐厅',
        path: place ? sharePathFor(place.poiId) : '/pages/home/index',
      }
    },
  })
}
