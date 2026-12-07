import type { Place } from '../../src/domain/favorites'
import { distanceMeters } from '../../src/domain/geo'
import type { GeoPoint } from '../../src/shared/types'
import { createAmapClient } from '../place-search/amap-client'
import { createCloudBaseSearchCache, createPlaceSearchService, type CloudBaseCacheDatabase } from '../place-search/cache'
import { selectCloudBaseSdk, wxContextFromEnv } from '../shared/cloudbase-sdk'
import { createCloudBasePublicPlaceStore, type PublicPlacesDatabase } from '../shared/public-places'
import {
  consumeDailyQuota,
  type CloudBaseQuotaDatabase,
  type QuotaConsumeResult,
} from '../shared/service-quota'
import { parseAmapPage } from './parsers/amap'
import { parseDianpingPage } from './parsers/dianping'
import { parseMeituanPage } from './parsers/meituan'
import type { PlaceHint } from './parsers/shared'
import { parseImportEntries, parseShareText, type ParsedImportEntry } from './share-text'
import { createTencentOcrClient, OcrError, resolveTencentOcrConfig, type TencentOcrConfig } from './tencent-ocr'
import {
  LinkImportError,
  fetchAllowedPage,
  parseAllowedUrl,
  platformForUrl,
  unavailableLink,
  unsupportedLink,
  type FetchedPage,
} from './url-policy'

export type ImportResult =
  | { status: 'matched'; candidates: Place[] }
  | { status: 'search'; keywords: string }
  | { status: 'manual' }

export interface RuleImportMatchedItem {
  shop: ParsedImportEntry
  candidates: Place[]
}

export type RuleTextImportResult =
  | { status: 'matched'; groups: RuleImportMatchedItem[] }
  | { status: 'search'; keywords: string; recommendedDishes?: string[] }
  | { status: 'manual'; message?: string }

export type ImageOcrResult =
  | { status: 'ok'; lines: string[]; fullText: string }
  | { status: 'empty'; message: string }
  | { status: 'quota_exceeded'; message: string }
  | { status: 'unavailable'; reason: string; message: string }

export interface LinkImporterDependencies {
  fetchPage(url: string): Promise<FetchedPage>
  matchPlaces(hint: PlaceHint): Promise<Place[]>
}

const MAX_TEXT_LENGTH = 4_000
const MAX_OCR_IMAGE_BYTES = 1_500_000

function parserFor(url: string): (html: string) => PlaceHint | undefined {
  const platform = platformForUrl(url)
  if (platform === 'meituan') return parseMeituanPage
  if (platform === 'dianping') return parseDianpingPage
  return parseAmapPage
}

function safeError(error: unknown): LinkImportError {
  return error instanceof LinkImportError ? error : unavailableLink()
}

function sortByDistance(places: Place[], center?: GeoPoint): Place[] {
  if (!center) return places
  return [...places].sort((a, b) => distanceMeters(center, a.location) - distanceMeters(center, b.location))
}

export function createLinkImporter(deps: LinkImporterDependencies) {
  return async (input: string): Promise<ImportResult> => {
    const share = parseShareText(input)
    if (!share || !share.url && !share.name) throw unsupportedLink()

    // Meituan/Dianping shop pages block server-side fetches, but the bracketed shop name in
    // the pasted share message is already enough for the POI matcher and the search fallback.
    if (share.name) {
      try {
        const unique = [...new Map((await deps.matchPlaces({ name: share.name }))
          .map(candidate => [candidate.poiId, candidate])).values()]
        if (unique.length) return { status: 'matched', candidates: unique }
      } catch {
        // A failed POI lookup still leaves a safe keyword for the existing search page.
      }
      return { status: 'search', keywords: share.name }
    }

    const url = share.url!
    parseAllowedUrl(url)
    let page: FetchedPage
    try {
      page = await deps.fetchPage(url)
    } catch (error) {
      throw safeError(error)
    }

    let hint: PlaceHint | undefined
    try {
      hint = parserFor(page.url)(page.body)
    } catch {
      return { status: 'manual' }
    }
    if (!hint?.name) return { status: 'manual' }

    try {
      const candidates = await deps.matchPlaces(hint)
      const unique = [...new Map(candidates.map(candidate => [candidate.poiId, candidate])).values()]
      if (unique.length) return { status: 'matched', candidates: unique }
    } catch {
      // A failed POI lookup still leaves a safe keyword for the existing search page.
    }
    return { status: 'search', keywords: hint.name }
  }
}

export async function importLink(url: string, deps?: LinkImporterDependencies): Promise<ImportResult> {
  return createLinkImporter(deps ?? { fetchPage: fetchAllowedPage, matchPlaces: async () => [] })(url)
}

export function createRuleTextImporter(deps: {
  fetchPage: (url: string) => Promise<FetchedPage>
  matchPlaces: (hint: PlaceHint) => Promise<Place[]>
}) {
  const linkImporter = createLinkImporter(deps)
  return async (input: { text: string; center?: GeoPoint }): Promise<RuleTextImportResult> => {
    const text = input.text.trim().slice(0, MAX_TEXT_LENGTH)
    if (!text) {
      return { status: 'manual', message: '请先输入或粘贴餐厅文案、清单或分享链接' }
    }

    const entries = parseImportEntries(text)
    if (entries.length === 0) {
      if (parseShareText(text)?.url) {
        try {
          const linked = await linkImporter(text)
          if (linked.status === 'matched') {
            return {
              status: 'matched',
              groups: [{
                shop: { name: linked.candidates[0]?.name ?? '分享餐厅', recommendedDishes: [] },
                candidates: sortByDistance(linked.candidates, input.center),
              }],
            }
          }
          if (linked.status === 'search') {
            return { status: 'search', keywords: linked.keywords }
          }
          return {
            status: 'manual',
            message: '美团和点评页面限制自动读取，可复制含【店名】的完整文案或直接输入店名。',
          }
        } catch {
          return {
            status: 'manual',
            message: '未能读取该分享链接，可直接输入餐厅名称进行搜索。',
          }
        }
      }
      return {
        status: 'manual',
        message: '未识别出明确餐厅名称，可输入每行一家店名或直接前往搜店。',
      }
    }

    const groups: RuleImportMatchedItem[] = []
    for (const entry of entries) {
      try {
        const candidates = await deps.matchPlaces({ name: entry.name })
        const unique = [...new Map(candidates.map(candidate => [candidate.poiId, candidate])).values()]
        if (unique.length > 0) {
          groups.push({ shop: entry, candidates: sortByDistance(unique, input.center) })
        }
      } catch {
        // 单个条目匹配失败时继续匹配后续条目，并在全部未命中时降级搜索。
      }
    }

    if (groups.length > 0) return { status: 'matched', groups }
    return {
      status: 'search',
      keywords: entries[0].name,
      ...(entries[0].recommendedDishes.length > 0 ? { recommendedDishes: entries[0].recommendedDishes } : {}),
    }
  }
}

export interface ImageOcrDependencies {
  getOpenId(): string | undefined
  getOcrConfig(): TencentOcrConfig | undefined
  consumeQuota(limit: number): Promise<QuotaConsumeResult>
  downloadTempFile(fileId: string): Promise<Buffer>
  deleteTempFile(fileId: string): Promise<void>
  recognizePrintedText(config: TencentOcrConfig, imageBase64: string): Promise<string[]>
}

export function createImageOcrHandler(deps: ImageOcrDependencies) {
  return async (event: { fileId?: unknown }): Promise<ImageOcrResult> => {
    const fileId = typeof event?.fileId === 'string' ? event.fileId.trim() : ''
    const cleanup = async () => {
      if (!fileId) return
      try { await deps.deleteTempFile(fileId) } catch { /* best-effort temp cleanup */ }
    }

    try {
      if (!deps.getOpenId()) {
        return { status: 'unavailable', reason: 'AUTH_REQUIRED', message: '请先登录后再使用图片取字' }
      }
      if (!fileId) {
        return { status: 'empty', message: '请先选择需要识别文字的图片' }
      }

      const config = deps.getOcrConfig()
      if (!config) {
        return {
          status: 'unavailable',
          reason: 'OCR_NOT_CONFIGURED',
          message: '图片取字（OCR）暂未配置，可先粘贴文案或直接搜店',
        }
      }

      const quota = await deps.consumeQuota(config.dailyBudgetLimit)
      if (!quota.allowed) {
        return {
          status: 'quota_exceeded',
          message: '今日图片取字次数已达上限，请直接粘贴文案或手动搜索',
        }
      }

      let buffer: Buffer
      try {
        buffer = await deps.downloadTempFile(fileId)
      } catch {
        return { status: 'unavailable', reason: 'OCR_DOWNLOAD_FAILED', message: '无法读取临时图片，请重新选图后再试' }
      }
      if (buffer.length === 0 || buffer.length > MAX_OCR_IMAGE_BYTES) {
        return { status: 'unavailable', reason: 'OCR_IMAGE_TOO_LARGE', message: '图片过大或无效，请重新选择截图' }
      }

      try {
        const lines = await deps.recognizePrintedText(config, buffer.toString('base64'))
        if (lines.length === 0) {
          return {
            status: 'empty',
            message: '图片中未识别出清晰的餐厅文字，请换一张或直接输入店名',
          }
        }
        return { status: 'ok', lines, fullText: lines.join('\n') }
      } catch (error) {
        const errorCode = error instanceof OcrError ? error.code : 'OCR_UNAVAILABLE'
        const providerCode = error instanceof OcrError ? error.providerCode : undefined
        const httpStatus = error instanceof OcrError ? error.httpStatus : undefined
        console.error({
          event: 'OCR_FAILED',
          errorCode,
          ...(providerCode ? { providerCode } : {}),
          ...(httpStatus !== undefined ? { httpStatus } : {}),
        })
        return {
          status: 'unavailable',
          reason: providerCode ?? errorCode,
          message: '图片取字暂时不可用，可直接粘贴文案或前往手动搜店',
        }
      }
    } finally {
      await cleanup()
    }
  }
}

interface LinkImportEvent {
  action?: unknown
  url?: unknown
  text?: unknown
  fileId?: unknown
  center?: unknown
  city?: unknown
}

type CloudBaseDatabase = CloudBaseCacheDatabase & PublicPlacesDatabase & CloudBaseQuotaDatabase

interface CloudBaseApp {
  database(): CloudBaseDatabase
  downloadFile(options: { fileID: string }): Promise<{ fileContent?: Buffer | string }>
  deleteFile(options: { fileList: string[] }): Promise<unknown>
}

interface CloudBaseSdk {
  SYMBOL_CURRENT_ENV: unknown
  getCloudbaseContext?(context: unknown): { OPENID?: string }
  init(options: { env: unknown }): CloudBaseApp
}

function centerFrom(value: unknown): GeoPoint | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const center = value as Record<string, unknown>
  return typeof center.latitude === 'number' && Number.isFinite(center.latitude)
    && typeof center.longitude === 'number' && Number.isFinite(center.longitude)
    ? { latitude: center.latitude, longitude: center.longitude }
    : undefined
}

export async function main(
  event: LinkImportEvent,
  context: unknown,
  injected?: unknown,
): Promise<ImportResult | RuleTextImportResult | ImageOcrResult> {
  const sdk = selectCloudBaseSdk<CloudBaseSdk>(injected)
  const center = centerFrom(event?.center)
  const eventCity = typeof event?.city === 'string' ? event.city.trim() : ''

  let cachedApp: CloudBaseApp | undefined
  let service: ReturnType<typeof createPlaceSearchService> | undefined
  const getApp = () => {
    if (!cachedApp) cachedApp = sdk.init({ env: sdk.SYMBOL_CURRENT_ENV })
    return cachedApp
  }

  const matchPlaces = async (hint: PlaceHint): Promise<Place[]> => {
    const city = hint.city?.trim() || eventCity
    if (!center && !city) return []
    if (!service) {
      const database = getApp().database()
      service = createPlaceSearchService({
        client: createAmapClient(),
        cache: createCloudBaseSearchCache(database),
        places: createCloudBasePublicPlaceStore(database),
      })
    }
    const strict = (await service.searchPlaces({
      keywords: hint.name,
      city,
      ...(center ? { center } : {}),
      searchMode: 'text',
      ...(city ? { cityLimit: true } : {}),
    })).items
    if (strict.length > 0 || !city) return strict
    return (await service.searchPlaces({
      keywords: hint.name,
      city,
      ...(center ? { center } : {}),
      searchMode: 'text',
      cityLimit: false,
    })).items
  }

  if (event?.action === 'ocr') {
    const app = getApp()
    const database = app.database()
    return createImageOcrHandler({
      getOpenId: () => wxContextFromEnv().OPENID ?? sdk.getCloudbaseContext?.(context).OPENID,
      getOcrConfig: () => resolveTencentOcrConfig(),
      consumeQuota: limit => consumeDailyQuota(database, 'ocr_import', limit),
      async downloadTempFile(fileId) {
        const result = await app.downloadFile({ fileID: fileId })
        if (Buffer.isBuffer(result.fileContent)) return result.fileContent
        if (typeof result.fileContent === 'string') return Buffer.from(result.fileContent, 'base64')
        throw new Error('EMPTY_TEMP_FILE')
      },
      async deleteTempFile(fileId) {
        await app.deleteFile({ fileList: [fileId] })
      },
      recognizePrintedText: (config, imageBase64) => createTencentOcrClient({ config }).recognizePrintedText(imageBase64),
    })({ fileId: event.fileId })
  }

  if (event?.action === 'parseText') {
    const rawText = typeof event.text === 'string' ? event.text : ''
    return createRuleTextImporter({ fetchPage: fetchAllowedPage, matchPlaces })({ text: rawText, center })
  }

  try {
    if (typeof event?.url !== 'string') throw unavailableLink()
    return await createLinkImporter({ fetchPage: fetchAllowedPage, matchPlaces })(event.url)
  } catch (error) {
    throw safeError(error)
  }
}
