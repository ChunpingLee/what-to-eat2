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
  displayPhotos: string[]
  coverEmoji: string
  categoriesText: string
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
  setData(data: Partial<DetailData>): void
  onLoad(options: Record<string, unknown>): void
  onShow(): void
  applyFavoriteMeta(meta?: FavoriteMeta): void
  onOpenLocation(): void
  onCallPhone(): void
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
      displayPhotos: [],
      coverEmoji: '🍽️',
      categoriesText: '',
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
      let payload: ShareOptions
      try { payload = parseShareOptions(options) } catch (error) {
        this.setData({ status: 'error', errorMessage: visibleError(error) })
        return
      }
      void controller.load(payload).then(place => {
        const displayPhotos = (place.photos ?? []).map(normalizePhotoUrl).filter(Boolean)
        this.setData({
          status: 'ready',
          place,
          displayPhotos,
          coverEmoji: categoryEmoji(place),
          categoriesText: place.categories?.join('、') || '',
          errorMessage: '',
        })
        void controller.loadMyFavorite().then(meta => this.applyFavoriteMeta(meta)).catch(() => undefined)
        void controller.fusePlace().then(fused => {
          if (fused) {
            const fusedPhotos = (fused.photos ?? []).map(normalizePhotoUrl).filter(Boolean)
            this.setData({
              place: fused,
              displayPhotos: fusedPhotos,
              coverEmoji: categoryEmoji(fused),
              categoriesText: fused.categories?.join('、') || '',
            })
          }
        }).catch(() => undefined)
        if (!place.enrichment) {
          void controller.enrichPlace().then(enriched => {
            if (enriched) this.setData({ place: enriched })
          }).catch(() => undefined)
        }
      }).catch(error => this.setData({ status: 'error', errorMessage: visibleError(error) }))
    },

    onShow(this: PlaceDetailPage) {
      syncPageTheme(this)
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

    onCallPhone(this: PlaceDetailPage) {
      const raw = this.data.place?.phone
      if (!raw) return
      const phoneNumber = raw.split(/[;；,\s]+/).map(item => item.trim()).find(Boolean)
      if (!phoneNumber) return
      wx.makePhoneCall({ phoneNumber, fail: () => undefined })
    },

    onPhotoError(this: PlaceDetailPage, event: { currentTarget: { dataset: { src?: unknown } } }) {
      const failedSrc = typeof event.currentTarget.dataset.src === 'string' ? event.currentTarget.dataset.src : ''
      if (!failedSrc) return
      this.setData({
        displayPhotos: this.data.displayPhotos.filter(url => url !== failedSrc),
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
