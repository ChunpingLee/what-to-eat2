import { distanceMeters } from '../../shared/geo'
import type { FavoriteUpdatePatch } from '../../shared/favorites'
import type { GeoPoint } from '../../shared/types'
import { applyBatchResult, type BranchItem, type FavoriteBatchResult } from '../../components/branch-picker/index'
import {
  addFavoriteBatch,
  extractImageOcr,
  listFavorites,
  parseImportText,
  reverseGeocodeCity,
  updateFavorite,
  uploadTempImportImage,
  type AiImportMatchedItem,
  type ExtractedShop,
  type ParsedImportEntry,
  type RuleImportMatchedItem,
  type RuleTextImportResult,
} from '../../services/cloud'
import { getCurrentLocation } from '../../services/location'
import { readTheme, syncPageTheme, type ThemeId } from '../../services/theme'

type ImportMode = 'text' | 'ocr'
type ImportStatus = 'idle' | 'importing' | 'ocrReady' | 'matched' | 'search' | 'manual' | 'error'

interface AiShopNoteCard {
  name: string
  branchHint?: string
  dishesText: string
  reasonSummary?: string
  sceneTagsText: string
}

export interface ParsedShopNoteCard {
  name: string
  dishesText: string
}

export interface OcrLineOption {
  text: string
  selected: boolean
}

interface ImportData {
  theme: ThemeId
  mode: ImportMode
  city: string
  cityEditorOpen: boolean
  textValue: string
  imagePath: string
  status: ImportStatus
  branches: BranchItem[]
  selectedPoiIds: string[]
  parsedNotes: ParsedShopNoteCard[]
  applyParsedNotes: boolean
  ocrLines: OcrLineOption[]
  ocrSelectedCount: number
  submitting: boolean
  keywords: string
  searchUrl: string
  statusMessage: string
  errorMessage: string
}

interface InputEvent { detail: { value?: unknown } }
interface PickerEvent { detail: { poiIds?: unknown } }
interface ModeEvent { currentTarget: { dataset: { mode?: unknown } } }
interface IndexEvent { currentTarget: { dataset: { index?: unknown } } }

interface ImportPage {
  data: ImportData
  /** Non-reactive input store: writing here never re-renders, so iOS same-layer inputs keep their text. */
  values?: { text: string; city: string }
  /** Non-reactive mapping from matched POI id to extracted dishes metadata. */
  entryByPoiId?: Record<string, ParsedImportEntry>
  setData(data: Partial<ImportData>): void
  onLoad(): void
  onShow(): void
  onModeChange(event: ModeEvent): void
  onTextInput(event: InputEvent): void
  onPasteClipboard(): void
  onClearText(): void
  onCityInput(event: InputEvent): void
  onToggleCityEditor(): void
  onCityCommit(): void
  onChooseImage(): void
  onToggleOcrLine(event: IndexEvent): void
  onMatchOcrSelected(): Promise<void>
  onFillOcrToText(): void
  onToggleApplyNotes(): void
  onImport(): Promise<void>
  runTextImport(rawText: string): Promise<void>
  publishRuleResult(result: RuleTextImportResult, center?: GeoPoint): Promise<void>
  onSelectionChange(event: PickerEvent): void
  onAddSelected(): Promise<void>
}

const MAX_OCR_LINE_SELECTION = 5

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

export function buildRuleNotePatch(entry: ParsedImportEntry): FavoriteUpdatePatch | undefined {
  if (!entry.recommendedDishes.length) return undefined
  return {
    status: 'want',
    recommendedDishes: entry.recommendedDishes,
  }
}

export function flattenRuleImportGroups(
  groups: RuleImportMatchedItem[],
  existingIds: ReadonlySet<string>,
  center?: GeoPoint,
): {
  branches: BranchItem[]
  entryByPoiId: Record<string, ParsedImportEntry>
  parsedNotes: ParsedShopNoteCard[]
} {
  const seenPoiIds = new Set<string>()
  const branches: BranchItem[] = []
  const entryByPoiId: Record<string, ParsedImportEntry> = {}
  const parsedNotes: ParsedShopNoteCard[] = []

  for (const group of groups) {
    if (group.shop.recommendedDishes.length > 0) {
      parsedNotes.push({
        name: group.shop.name,
        dishesText: group.shop.recommendedDishes.join('、'),
      })
    }
    for (const place of group.candidates) {
      if (seenPoiIds.has(place.poiId)) continue
      seenPoiIds.add(place.poiId)
      entryByPoiId[place.poiId] = group.shop
      branches.push({
        ...place,
        distanceMeters: center ? Math.round(distanceMeters(center, place.location)) : 0,
        ...(existingIds.has(place.poiId) ? { status: 'existing' as const } : {}),
      })
    }
  }

  return { branches, entryByPoiId, parsedNotes }
}

export function toggleOcrLineSelection(
  lines: readonly OcrLineOption[],
  targetIndex: number,
  maxSelected = MAX_OCR_LINE_SELECTION,
): { lines: OcrLineOption[]; selectedCount: number; limitReached: boolean } {
  const target = lines[targetIndex]
  if (!target) {
    return {
      lines: [...lines],
      selectedCount: lines.filter(item => item.selected).length,
      limitReached: false,
    }
  }
  const currentSelected = lines.filter(item => item.selected).length
  if (!target.selected && currentSelected >= maxSelected) {
    return {
      lines: [...lines],
      selectedCount: currentSelected,
      limitReached: true,
    }
  }
  const nextLines = lines.map((item, idx) => (
    idx === targetIndex ? { ...item, selected: !item.selected } : item
  ))
  return {
    lines: nextLines,
    selectedCount: nextLines.filter(item => item.selected).length,
    limitReached: false,
  }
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
      mode: 'text',
      city: '',
      cityEditorOpen: false,
      textValue: '',
      imagePath: '',
      status: 'idle',
      branches: [],
      selectedPoiIds: [],
      parsedNotes: [],
      applyParsedNotes: true,
      ocrLines: [],
      ocrSelectedCount: 0,
      submitting: false,
      keywords: '',
      searchUrl: '/pages/place-search/index',
      statusMessage: '',
      errorMessage: '',
    },

    onLoad(this: ImportPage) {
      syncPageTheme(this)
      this.values = { text: '', city: '' }
      this.entryByPoiId = {}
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
      if (mode !== 'text' && mode !== 'ocr') return
      if (mode === this.data.mode || this.data.status === 'importing') return
      this.entryByPoiId = {}
      this.setData({
        mode,
        status: mode === 'ocr' && this.data.ocrLines.length > 0 ? 'ocrReady' : 'idle',
        branches: [],
        selectedPoiIds: [],
        parsedNotes: [],
        statusMessage: '',
        errorMessage: '',
      })
    },

    onTextInput(this: ImportPage, event: InputEvent) {
      this.values!.text = inputText(event.detail.value)
    },

    onPasteClipboard(this: ImportPage) {
      if (this.data.status === 'importing') return
      wx.getClipboardData({
        success: res => {
          const text = typeof res.data === 'string' ? res.data.trim() : ''
          if (!text) {
            wx.showToast({ title: '剪贴板里还没有文字内容', icon: 'none' })
            return
          }
          this.values!.text = text
          this.setData({ textValue: text, errorMessage: '' })
          wx.showToast({ title: '已读取剪贴板', icon: 'none' })
        },
        fail: () => {
          wx.showToast({ title: '无法读取剪贴板，请长按粘贴', icon: 'none' })
        },
      })
    },

    onClearText(this: ImportPage) {
      if (this.data.status === 'importing') return
      this.values!.text = ''
      this.setData({
        textValue: '',
        status: 'idle',
        branches: [],
        selectedPoiIds: [],
        parsedNotes: [],
        errorMessage: '',
        statusMessage: '',
      })
    },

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
      this.setData({ applyParsedNotes: !this.data.applyParsedNotes })
    },

    async onChooseImage(this: ImportPage) {
      if (this.data.status === 'importing') return
      try {
        const picked = await chooseImageFromAlbum()
        const compressed = await compressImportImage(picked)
        this.setData({
          imagePath: compressed,
          ocrLines: [],
          ocrSelectedCount: 0,
          status: 'idle',
          branches: [],
          selectedPoiIds: [],
          parsedNotes: [],
          errorMessage: '',
          statusMessage: '',
        })
      } catch {
        // User cancelled album selection.
      }
    },

    onToggleOcrLine(this: ImportPage, event: IndexEvent) {
      const idx = Number(event.currentTarget.dataset.index)
      if (!Number.isInteger(idx)) return
      const outcome = toggleOcrLineSelection(this.data.ocrLines, idx)
      if (outcome.limitReached) {
        wx.showToast({ title: `一次最多选 ${MAX_OCR_LINE_SELECTION} 行店名`, icon: 'none' })
        return
      }
      this.setData({
        ocrLines: outcome.lines,
        ocrSelectedCount: outcome.selectedCount,
      })
    },

    onFillOcrToText(this: ImportPage) {
      const chosen = this.data.ocrLines.filter(item => item.selected).map(item => item.text)
      const sourceLines = chosen.length > 0 ? chosen : this.data.ocrLines.map(item => item.text)
      const text = sourceLines.join('\n').trim()
      if (!text) return
      this.values!.text = text
      this.setData({
        mode: 'text',
        textValue: text,
        status: 'idle',
        branches: [],
        selectedPoiIds: [],
        parsedNotes: [],
        errorMessage: '',
        statusMessage: '',
      })
    },

    async onMatchOcrSelected(this: ImportPage) {
      if (this.data.status === 'importing') return
      const selected = this.data.ocrLines.filter(item => item.selected).map(item => item.text)
      if (!selected.length) {
        this.setData({ errorMessage: '请先点选至少一行包含餐厅名称的文字' })
        return
      }
      await this.runTextImport(selected.join('\n'))
    },

    async runTextImport(this: ImportPage, rawText: string) {
      const text = rawText.trim()
      if (!text) {
        this.setData({ status: 'error', errorMessage: '请先输入或粘贴餐厅文案、清单或分享链接' })
        return
      }
      const city = this.values!.city.trim()
      this.entryByPoiId = {}
      this.setData({
        status: 'importing',
        branches: [],
        selectedPoiIds: [],
        parsedNotes: [],
        statusMessage: '',
        errorMessage: '',
      })
      let center: GeoPoint | undefined
      try { center = await getCurrentLocation() } catch { /* matching can degrade to city/keyword search */ }
      try {
        await this.publishRuleResult(await parseImportText({
          text,
          ...(center ? { center } : {}),
          ...(city ? { city } : {}),
        }), center)
      } catch {
        this.setData({ status: 'error', errorMessage: '解析失败，请检查内容后重试或改用手动搜索' })
      }
    },

    async onImport(this: ImportPage) {
      if (this.data.status === 'importing') return
      if (this.data.mode === 'text') {
        await this.runTextImport(this.values!.text)
        return
      }

      const imagePath = this.data.imagePath
      if (!imagePath) {
        this.setData({ status: 'error', errorMessage: '请先选择一张包含餐厅名称的图片' })
        return
      }
      this.entryByPoiId = {}
      this.setData({
        status: 'importing',
        branches: [],
        selectedPoiIds: [],
        parsedNotes: [],
        ocrLines: [],
        ocrSelectedCount: 0,
        statusMessage: '',
        errorMessage: '',
      })
      try {
        const fileId = await uploadTempImportImage(imagePath)
        const ocr = await extractImageOcr({ fileId })
        if (ocr.status === 'ok') {
          this.setData({
            status: 'ocrReady',
            ocrLines: ocr.lines.map(text => ({ text, selected: false })),
            ocrSelectedCount: 0,
          })
          return
        }
        if (ocr.status === 'quota_exceeded' || ocr.status === 'unavailable' || ocr.status === 'empty') {
          this.setData({ status: 'manual', statusMessage: ocr.message })
        }
      } catch {
        this.setData({ status: 'error', errorMessage: '图片取字失败，请确认图片大小或直接粘贴文案' })
      }
    },

    async publishRuleResult(this: ImportPage, result: RuleTextImportResult, center?: GeoPoint) {
      if (result.status === 'manual') {
        this.setData({
          status: 'manual',
          statusMessage: result.message ?? '未能识别出明确店名，可以前往手动搜索。',
        })
        return
      }
      if (result.status === 'search') {
        const keywords = result.keywords
        this.setData({
          status: 'search',
          keywords,
          searchUrl: buildSearchUrl(keywords, this.values!.city),
          parsedNotes: result.recommendedDishes?.length
            ? [{ name: keywords, dishesText: result.recommendedDishes.join('、') }]
            : [],
        })
        return
      }

      let existing = new Set<string>()
      try { existing = new Set((await listFavorites()).map(item => item.poiId)) } catch { /* best-effort existing marks */ }
      const flattened = flattenRuleImportGroups(result.groups, existing, center)
      this.entryByPoiId = flattened.entryByPoiId
      this.setData({
        status: 'matched',
        branches: flattened.branches,
        parsedNotes: flattened.parsedNotes,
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
        if (this.data.applyParsedNotes && result.created.length > 0 && this.entryByPoiId) {
          await Promise.all(result.created.map(poiId => {
            const entry = this.entryByPoiId?.[poiId]
            const patch = entry ? buildRuleNotePatch(entry) : undefined
            if (!patch) return Promise.resolve()
            return updateFavorite(poiId, patch).catch(() => undefined)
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
