import { distanceMeters } from '../../shared/geo'
import type { FavoriteUpdatePatch } from '../../shared/favorites'
import type { GeoPoint } from '../../shared/types'
import { applyBatchResult, type BranchItem, type FavoriteBatchResult } from '../../components/branch-picker/index'
import {
  addFavoriteBatch,
  importByAi,
  importSharedLink,
  listFavorites,
  reverseGeocodeCity,
  updateFavorite,
  uploadTempImportImage,
  type AiImportMatchedItem,
  type AiImportResult,
  type ExtractedShop,
  type LinkImportResult,
} from '../../services/cloud'
import { getCurrentLocation } from '../../services/location'
import { readTheme, syncPageTheme, type ThemeId } from '../../services/theme'

type ImportMode = 'image' | 'text' | 'link'
type ImportStatus = 'idle' | 'importing' | 'matched' | 'search' | 'manual' | 'error'

interface AiShopNoteCard {
  name: string
  branchHint?: string
  dishesText: string
  reasonSummary?: string
  sceneTagsText: string
}

interface UnmatchedShopHint {
  name: string
  searchUrl: string
}

interface ImportData {
  theme: ThemeId
  mode: ImportMode
  city: string
  cityEditorOpen: boolean
  imagePath: string
  status: ImportStatus
  branches: BranchItem[]
  selectedPoiIds: string[]
  aiNotes: AiShopNoteCard[]
  unmatchedShops: UnmatchedShopHint[]
  applyAiNotes: boolean
  submitting: boolean
  keywords: string
  searchUrl: string
  statusMessage: string
  errorMessage: string
}

interface InputEvent { detail: { value?: unknown } }
interface PickerEvent { detail: { poiIds?: unknown } }
interface ModeEvent { currentTarget: { dataset: { mode?: unknown } } }

interface ImportPage {
  data: ImportData
  /** Non-reactive input store: writing here never re-renders, so iOS same-layer inputs keep their text. */
  values?: { url: string; text: string; city: string }
  /** Non-reactive mapping from matched POI id to extracted AI note metadata. */
  shopByPoiId?: Record<string, ExtractedShop>
  setData(data: Partial<ImportData>): void
  onLoad(): void
  onShow(): void
  onModeChange(event: ModeEvent): void
  onUrlInput(event: InputEvent): void
  onTextInput(event: InputEvent): void
  onCityInput(event: InputEvent): void
  onToggleCityEditor(): void
  onCityCommit(): void
  onChooseImage(): void
  onToggleApplyNotes(): void
  onImport(): Promise<void>
  publishLinkResult(result: LinkImportResult, center?: GeoPoint): Promise<void>
  publishAiResult(result: AiImportResult, center?: GeoPoint): Promise<void>
  onSelectionChange(event: PickerEvent): void
  onAddSelected(): Promise<void>
}

function inputText(value: unknown): string { return typeof value === 'string' ? value : '' }
function ids(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

// URLSearchParams is a Web API absent from the Mini Program appservice runtime.
export function buildSearchUrl(keywords: string, city: string) {
  const trimmed = city.trim()
  const query = `keywords=${encodeURIComponent(keywords)}` + (trimmed ? `&city=${encodeURIComponent(trimmed)}` : '')
  return `/pages/place-search/index?${query}`
}

export function buildAiNotePatch(shop: ExtractedShop): FavoriteUpdatePatch {
  const noteParts: string[] = []
  if (shop.reasonSummary?.trim()) noteParts.push(shop.reasonSummary.trim())
  if (shop.estimatedCost !== undefined && Number.isFinite(shop.estimatedCost) && shop.estimatedCost > 0) {
    noteParts.push(`参考人均 ¥${Math.round(shop.estimatedCost)}`)
  }
  const note = noteParts.join(' · ')
  return {
    status: 'want',
    ...(shop.recommendedDishes.length > 0 ? { recommendedDishes: shop.recommendedDishes } : {}),
    ...(shop.sceneTags.length > 0 ? { sceneTags: shop.sceneTags } : {}),
    ...(note ? { note } : {}),
  }
}

export function flattenAiImportGroups(
  groups: AiImportMatchedItem[],
  existingIds: ReadonlySet<string>,
  center?: GeoPoint,
): {
  branches: BranchItem[]
  shopByPoiId: Record<string, ExtractedShop>
  aiNotes: AiShopNoteCard[]
} {
  const seenPoiIds = new Set<string>()
  const branches: BranchItem[] = []
  const shopByPoiId: Record<string, ExtractedShop> = {}
  const aiNotes: AiShopNoteCard[] = []

  for (const group of groups) {
    aiNotes.push({
      name: group.shop.name,
      ...(group.shop.branchHint ? { branchHint: group.shop.branchHint } : {}),
      dishesText: group.shop.recommendedDishes.join('、'),
      ...(group.shop.reasonSummary ? { reasonSummary: group.shop.reasonSummary } : {}),
      sceneTagsText: group.shop.sceneTags.join(' · '),
    })
    for (const place of group.candidates) {
      if (seenPoiIds.has(place.poiId)) continue
      seenPoiIds.add(place.poiId)
      shopByPoiId[place.poiId] = group.shop
      branches.push({
        ...place,
        distanceMeters: center ? Math.round(distanceMeters(center, place.location)) : 0,
        ...(existingIds.has(place.poiId) ? { status: 'existing' as const } : {}),
      })
    }
  }

  return { branches, shopByPoiId, aiNotes }
}

function chooseImageFromAlbum(): Promise<string> {
  return new Promise((resolve, reject) => {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      success: res => {
        const filePath = res.tempFiles[0]?.tempFilePath
        if (filePath) resolve(filePath)
        else reject(new Error('NO_IMAGE_SELECTED'))
      },
      fail: reject,
    })
  })
}

function compressImportImage(src: string): Promise<string> {
  return new Promise(resolve => {
    if (typeof wx.compressImage !== 'function') {
      resolve(src)
      return
    }
    wx.compressImage({
      src,
      quality: 75,
      compressedWidth: 1280,
      success: res => resolve(res.tempFilePath || src),
      fail: () => resolve(src),
    })
  })
}

if (typeof Page === 'function') {
  Page<ImportPage>({
    data: {
      theme: readTheme(),
      mode: 'image',
      city: '',
      cityEditorOpen: false,
      imagePath: '',
      status: 'idle',
      branches: [],
      selectedPoiIds: [],
      aiNotes: [],
      unmatchedShops: [],
      applyAiNotes: true,
      submitting: false,
      keywords: '',
      searchUrl: '/pages/place-search/index',
      statusMessage: '',
      errorMessage: '',
    },

    onLoad(this: ImportPage) {
      syncPageTheme(this)
      this.values = { url: '', text: '', city: '' }
      this.shopByPoiId = {}
      void getCurrentLocation()
        .then(center => reverseGeocodeCity(center))
        .then(geo => {
          if (!geo.city || this.values?.city.trim()) return
          this.values!.city = geo.city
          this.setData({ city: geo.city })
        })
        .catch(() => undefined)
    },

    onShow(this: ImportPage) {
      syncPageTheme(this)
    },

    onModeChange(this: ImportPage, event: ModeEvent) {
      const mode = event.currentTarget.dataset.mode
      if (mode !== 'image' && mode !== 'text' && mode !== 'link') return
      if (mode === this.data.mode || this.data.status === 'importing') return
      this.shopByPoiId = {}
      this.setData({
        mode,
        status: 'idle',
        branches: [],
        selectedPoiIds: [],
        aiNotes: [],
        unmatchedShops: [],
        statusMessage: '',
        errorMessage: '',
      })
    },

    onUrlInput(this: ImportPage, event: InputEvent) { this.values!.url = inputText(event.detail.value) },
    onTextInput(this: ImportPage, event: InputEvent) { this.values!.text = inputText(event.detail.value) },
    onCityInput(this: ImportPage, event: InputEvent) { this.values!.city = inputText(event.detail.value) },

    onToggleCityEditor(this: ImportPage) {
      this.setData({
        cityEditorOpen: !this.data.cityEditorOpen,
        city: this.values!.city.trim(),
      })
    },

    onCityCommit(this: ImportPage) {
      this.setData({
        city: this.values!.city.trim(),
        cityEditorOpen: false,
      })
    },

    onToggleApplyNotes(this: ImportPage) {
      this.setData({ applyAiNotes: !this.data.applyAiNotes })
    },

    async onChooseImage(this: ImportPage) {
      if (this.data.status === 'importing') return
      try {
        const picked = await chooseImageFromAlbum()
        const compressed = await compressImportImage(picked)
        this.setData({ imagePath: compressed, errorMessage: '' })
      } catch {
        // User cancelled album selection.
      }
    },

    async onImport(this: ImportPage) {
      if (this.data.status === 'importing') return
      const city = this.values!.city.trim()
      if (this.data.mode === 'link') {
        const url = this.values!.url.trim()
        if (!url) { this.setData({ status: 'error', errorMessage: '请粘贴分享链接' }); return }
        this.shopByPoiId = {}
        this.setData({
          status: 'importing', branches: [], selectedPoiIds: [], aiNotes: [],
          unmatchedShops: [], statusMessage: '', errorMessage: '',
        })
        let center: GeoPoint | undefined
        try { center = await getCurrentLocation() } catch { /* matching can degrade to keyword search */ }
        try {
          await this.publishLinkResult(await importSharedLink({
            url,
            ...(center ? { center } : {}),
            ...(city ? { city } : {}),
          }), center)
        } catch {
          this.setData({ status: 'error', errorMessage: '链接导入失败，请检查链接后重试' })
        }
        return
      }

      if (this.data.mode === 'text') {
        const text = this.values!.text.trim()
        if (!text) { this.setData({ status: 'error', errorMessage: '请粘贴种草文案或聊天记录' }); return }
        this.shopByPoiId = {}
        this.setData({
          status: 'importing', branches: [], selectedPoiIds: [], aiNotes: [],
          unmatchedShops: [], statusMessage: '', errorMessage: '',
        })
        let center: GeoPoint | undefined
        try { center = await getCurrentLocation() } catch { /* degrade to keyword search */ }
        try {
          await this.publishAiResult(await importByAi({
            mode: 'text',
            text,
            ...(center ? { center } : {}),
            ...(city ? { city } : {}),
          }), center)
        } catch {
          this.setData({ status: 'error', errorMessage: '种草文案识别失败，请稍后重试或改用手动搜索' })
        }
        return
      }

      const imagePath = this.data.imagePath
      if (!imagePath) { this.setData({ status: 'error', errorMessage: '请先选择一张餐厅截图' }); return }
      this.shopByPoiId = {}
      this.setData({
        status: 'importing', branches: [], selectedPoiIds: [], aiNotes: [],
        unmatchedShops: [], statusMessage: '', errorMessage: '',
      })
      let center: GeoPoint | undefined
      try { center = await getCurrentLocation() } catch { /* degrade to keyword search */ }
      try {
        const fileId = await uploadTempImportImage(imagePath)
        await this.publishAiResult(await importByAi({
          mode: 'image',
          fileId,
          ...(center ? { center } : {}),
          ...(city ? { city } : {}),
        }), center)
      } catch {
        this.setData({ status: 'error', errorMessage: '截图识别失败，请确认图片大小或改用手动搜索' })
      }
    },

    async publishLinkResult(this: ImportPage, result: LinkImportResult, center?: GeoPoint) {
      if (result.status === 'search') {
        const keywords = result.keywords
        this.setData({ status: 'search', keywords, searchUrl: buildSearchUrl(keywords, this.values!.city) })
        return
      }
      if (result.status === 'manual') {
        this.setData({
          status: 'manual',
          statusMessage: '美团和点评的分享页面限制了自动读取。可复制含【店名】的完整分享文案，或切到「截图/种草文案」模式重试。',
        })
        return
      }
      let existing = new Set<string>()
      try { existing = new Set((await listFavorites()).map(item => item.poiId)) } catch { /* best-effort existing marks */ }
      const branches = result.candidates.map(place => ({
        ...place,
        distanceMeters: center ? Math.round(distanceMeters(center, place.location)) : 0,
        ...(existing.has(place.poiId) ? { status: 'existing' as const } : {}),
      }))
      this.setData({ status: 'matched', branches })
    },

    async publishAiResult(this: ImportPage, result: AiImportResult, center?: GeoPoint) {
      if (result.status === 'quota_exceeded' || result.status === 'unavailable') {
        this.setData({ status: 'manual', statusMessage: result.message })
        return
      }
      if (result.status === 'manual') {
        this.setData({
          status: 'manual',
          statusMessage: result.message ?? '未能识别出明确店名，可以前往手动搜索。',
        })
        return
      }
      if (result.status === 'search') {
        const keywords = result.keywords
        const shop = result.shop
        this.setData({
          status: 'search',
          keywords,
          searchUrl: buildSearchUrl(keywords, shop?.cityHint || this.values!.city),
          aiNotes: shop ? [{
            name: shop.name,
            ...(shop.branchHint ? { branchHint: shop.branchHint } : {}),
            dishesText: shop.recommendedDishes.join('、'),
            ...(shop.reasonSummary ? { reasonSummary: shop.reasonSummary } : {}),
            sceneTagsText: shop.sceneTags.join(' · '),
          }] : [],
        })
        return
      }

      let existing = new Set<string>()
      try { existing = new Set((await listFavorites()).map(item => item.poiId)) } catch { /* best-effort existing marks */ }
      const flattened = flattenAiImportGroups(result.groups, existing, center)
      this.shopByPoiId = flattened.shopByPoiId
      this.setData({
        status: 'matched',
        branches: flattened.branches,
        aiNotes: flattened.aiNotes,
      })
    },

    onSelectionChange(this: ImportPage, event: PickerEvent) {
      const selectable = new Set(this.data.branches
        .filter(item => item.status !== 'created' && item.status !== 'existing')
        .map(item => item.poiId))
      this.setData({ selectedPoiIds: ids(event.detail.poiIds).filter(id => selectable.has(id)) })
    },

    async onAddSelected(this: ImportPage) {
      if (this.data.submitting || !this.data.selectedPoiIds.length) return
      this.setData({ submitting: true, errorMessage: '' })
      try {
        const result = await addFavoriteBatch(this.data.selectedPoiIds)
        if (this.data.applyAiNotes && result.created.length > 0 && this.shopByPoiId) {
          await Promise.all(result.created.map(poiId => {
            const shop = this.shopByPoiId?.[poiId]
            if (!shop) return Promise.resolve()
            return updateFavorite(poiId, buildAiNotePatch(shop)).catch(() => undefined)
          }))
        }
        const branches = applyBatchResult(this.data.branches, result as FavoriteBatchResult)
        const complete = new Set([...result.created, ...result.existing])
        this.setData({ branches, selectedPoiIds: this.data.selectedPoiIds.filter(id => !complete.has(id)) })
      } catch {
        this.setData({ errorMessage: '加入收藏失败，请重试' })
      } finally {
        this.setData({ submitting: false })
      }
    },
  })
}
