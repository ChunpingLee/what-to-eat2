import type { Place } from '../../src/domain/favorites'
import { distanceMeters } from '../../src/domain/geo'
import type { GeoPoint } from '../../src/shared/types'
import { createAmapClient, type PlaceSearchQuery } from '../place-search/amap-client'
import {
  createCloudBaseSearchCache,
  createPlaceSearchService,
  type CloudBaseCacheDatabase,
  type PlaceSearchResult,
} from '../place-search/cache'
import {
  AiClientError,
  createOpenAiCompatibleClient,
  resolveAiConfig,
  type AiConfig,
  type AiJsonClient,
} from '../shared/ai-client'
import { selectCloudBaseSdk, wxContextFromEnv } from '../shared/cloudbase-sdk'
import { reverseGeocode } from '../shared/lbs-fusion'
import { createCloudBasePublicPlaceStore, type PublicPlacesDatabase } from '../shared/public-places'
import {
  consumeDailyQuota,
  type CloudBaseQuotaDatabase,
  type QuotaConsumeResult,
} from '../shared/service-quota'
import { buildExtractionMessages, parseExtractedShops, type ExtractedShop } from './extractor'

export type { ExtractedShop } from './extractor'

export interface AiImportMatchedItem {
  shop: ExtractedShop
  candidates: Place[]
}

export type AiImportResult =
  | { status: 'matched'; groups: AiImportMatchedItem[] }
  | { status: 'search'; keywords: string; shop?: ExtractedShop }
  | { status: 'manual'; message?: string }
  | { status: 'quota_exceeded'; message: string }
  | { status: 'unavailable'; reason: string; message: string }

export interface AiImportEvent {
  mode?: unknown
  text?: unknown
  fileId?: unknown
  imageBase64?: unknown
  center?: unknown
  city?: unknown
}

const MAX_TEXT_LENGTH = 4_000
const MAX_IMAGE_BYTES = 1_500_000
const FALLBACK_AROUND_RADIUS_METERS = 50_000

export interface AiImportDependencies {
  getOpenId(): string | undefined
  getAiConfig(): AiConfig | undefined
  consumeQuota(limit: number): Promise<QuotaConsumeResult>
  createAiClient(config: AiConfig): AiJsonClient
  downloadTempFile(fileId: string): Promise<Buffer>
  deleteTempFile(fileId: string): Promise<void>
  resolveCity?(center: GeoPoint): Promise<string | undefined>
  searchPlaces(query: PlaceSearchQuery): Promise<PlaceSearchResult>
}

function validCenter(value: unknown): GeoPoint | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const point = value as Record<string, unknown>
  return typeof point.latitude === 'number' && Number.isFinite(point.latitude)
    && point.latitude >= -90 && point.latitude <= 90
    && typeof point.longitude === 'number' && Number.isFinite(point.longitude)
    && point.longitude >= -180 && point.longitude <= 180
    ? { latitude: point.latitude, longitude: point.longitude }
    : undefined
}

function detectImageMime(buffer: Buffer): string {
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return 'image/png'
  }
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF'
    && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp'
  }
  return 'image/jpeg'
}

function bufferToDataUrl(buffer: Buffer): string {
  return `data:${detectImageMime(buffer)};base64,${buffer.toString('base64')}`
}

function decodeBase64Image(raw: string): Buffer {
  const stripped = raw.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim()
  if (!stripped || stripped.length > Math.ceil(MAX_IMAGE_BYTES * 1.4)) {
    throw new AiClientError('AI_INVALID_INPUT', '图片过大或格式无效')
  }
  const buffer = Buffer.from(stripped, 'base64')
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
    throw new AiClientError('AI_INVALID_INPUT', '图片过大或格式无效')
  }
  return buffer
}

function sortByDistance(places: Place[], center?: GeoPoint): Place[] {
  if (!center) return places
  return [...places].sort((a, b) => distanceMeters(center, a.location) - distanceMeters(center, b.location))
}

async function trySearch(
  query: PlaceSearchQuery,
  searchPlaces: AiImportDependencies['searchPlaces'],
): Promise<Place[]> {
  try {
    const result = await searchPlaces(query)
    return result.items
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : 'SEARCH_FAILED'
    console.error({ event: 'AI_IMPORT_POI_MATCH_FAILED', errorCode: code.slice(0, 64) })
    return []
  }
}

async function matchCandidatesForShop(
  shop: ExtractedShop,
  center: GeoPoint | undefined,
  city: string,
  searchPlaces: AiImportDependencies['searchPlaces'],
): Promise<Place[]> {
  const effectiveCity = shop.cityHint || city
  const queries = shop.branchHint ? [`${shop.name} ${shop.branchHint}`, shop.name] : [shop.name]

  for (const keywords of queries) {
    const items = await trySearch({
      keywords,
      ...(center ? { center } : {}),
      city: effectiveCity,
      searchMode: 'text',
      ...(effectiveCity ? { cityLimit: true } : {}),
    }, searchPlaces)
    if (items.length > 0) return sortByDistance(items, center)
  }

  // 同城严格搜索无结果时，放开 cityLimit 允许跨城召回（常见于外地种草或城市名识别偏差）。
  if (effectiveCity) {
    const wide = await trySearch({
      keywords: shop.name,
      ...(center ? { center } : {}),
      city: effectiveCity,
      searchMode: 'text',
      cityLimit: false,
    }, searchPlaces)
    if (wide.length > 0) return sortByDistance(wide, center)
  }

  if (center) {
    const nearby = await trySearch({
      keywords: shop.name,
      center,
      city: '',
      searchMode: 'around',
      radiusMeters: FALLBACK_AROUND_RADIUS_METERS,
    }, searchPlaces)
    if (nearby.length > 0) return sortByDistance(nearby, center)
  }

  return []
}

export function createAiImportHandler(deps: AiImportDependencies) {
  return async (event: AiImportEvent): Promise<AiImportResult> => {
    const openid = deps.getOpenId()
    if (!openid) throw new Error('UNAUTHENTICATED')

    const mode = event?.mode === 'image' ? 'image' : event?.mode === 'text' ? 'text' : undefined
    if (!mode) throw new AiClientError('AI_INVALID_INPUT', '不支持的识别模式')

    const fileId = typeof event.fileId === 'string' ? event.fileId.trim() : ''
    const cleanupFile = async () => {
      if (!fileId || !fileId.startsWith('cloud://')) return
      await deps.deleteTempFile(fileId).catch(() => undefined)
    }

    try {
      if (mode === 'text') {
        const text = typeof event.text === 'string' ? event.text.trim() : ''
        if (!text || text.length > MAX_TEXT_LENGTH) {
          throw new AiClientError('AI_INVALID_INPUT', '请粘贴 4000 字以内的种草文案')
        }
      } else {
        if (fileId && !fileId.startsWith('cloud://')) {
          throw new AiClientError('AI_INVALID_INPUT', '无效的截图文件标识')
        }
        const rawBase64 = typeof event.imageBase64 === 'string' ? event.imageBase64.trim() : ''
        if (!fileId && !rawBase64) {
          throw new AiClientError('AI_INVALID_INPUT', '请先选择一张餐厅截图')
        }
      }

      const config = deps.getAiConfig()
      if (!config) {
        return {
          status: 'unavailable',
          reason: 'AI_NOT_CONFIGURED',
          message: '智能识别服务暂未配置，可先使用分享链接或手动搜索',
        }
      }

      const quota = await deps.consumeQuota(config.dailyBudgetLimit)
      if (!quota.allowed) {
        return {
          status: 'quota_exceeded',
          message: '今日智能识别次数已用完，请改用链接导入或手动搜索',
        }
      }

      let messages
      if (mode === 'text') {
        messages = buildExtractionMessages({ mode: 'text', text: (event.text as string).trim() })
      } else {
        const buffer = fileId
          ? await deps.downloadTempFile(fileId)
          : decodeBase64Image(event.imageBase64 as string)
        if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
          throw new AiClientError('AI_INVALID_INPUT', '截图体积不能超过 1.5MB')
        }
        messages = buildExtractionMessages({ mode: 'image', imageDataUrl: bufferToDataUrl(buffer) })
      }

      let rawJson: unknown
      try {
        const client = deps.createAiClient(config)
        rawJson = await client.completeJson({
          model: mode === 'image' ? config.visionModel : config.textModel,
          messages,
        })
      } catch (error) {
        if (error instanceof AiClientError && error.code === 'AI_NOT_CONFIGURED') {
          return {
            status: 'unavailable',
            reason: 'AI_NOT_CONFIGURED',
            message: '智能识别服务暂未配置，可先使用分享链接或手动搜索',
          }
        }
        return {
          status: 'unavailable',
          reason: error instanceof AiClientError ? error.code : 'AI_UNAVAILABLE',
          message: '智能识别暂时不可用，可改用分享链接或手动搜索',
        }
      }

      const shops = parseExtractedShops(rawJson)
      if (shops.length === 0) {
        return {
          status: 'manual',
          message: '未能从内容中识别出餐厅名称，请尝试手动搜索',
        }
      }

      const center = validCenter(event.center)
      let city = typeof event.city === 'string' ? event.city.trim() : ''
      if (!city && center && deps.resolveCity) {
        city = (await deps.resolveCity(center).catch(() => undefined)) ?? ''
      }

      const groups: AiImportMatchedItem[] = []
      for (const shop of shops) {
        const candidates = await matchCandidatesForShop(shop, center, city, deps.searchPlaces)
        if (candidates.length > 0) {
          groups.push({ shop, candidates })
        }
      }

      if (groups.length > 0) {
        return { status: 'matched', groups }
      }

      return {
        status: 'search',
        keywords: shops[0].name,
        shop: shops[0],
      }
    } finally {
      await cleanupFile()
    }
  }
}

interface CloudBaseApp {
  database(): CloudBaseCacheDatabase & PublicPlacesDatabase & CloudBaseQuotaDatabase
  downloadFile(options: { fileID: string }): Promise<{ fileContent?: Buffer | string }>
  deleteFile(options: { fileList: string[] }): Promise<unknown>
}

interface CloudBaseSdk {
  SYMBOL_CURRENT_ENV: unknown
  getCloudbaseContext(context: unknown): { OPENID?: string }
  init(options: { env: unknown }): CloudBaseApp
}

export function main(
  event: AiImportEvent,
  context: unknown,
  injected?: unknown,
) {
  const sdk = selectCloudBaseSdk<CloudBaseSdk>(injected)
  const app = sdk.init({ env: sdk.SYMBOL_CURRENT_ENV })
  const database = app.database()
  const searchService = createPlaceSearchService({
    client: createAmapClient(),
    cache: createCloudBaseSearchCache(database),
    places: createCloudBasePublicPlaceStore(database),
  })

  return createAiImportHandler({
    getOpenId: () => wxContextFromEnv().OPENID ?? sdk.getCloudbaseContext(context).OPENID,
    getAiConfig: () => resolveAiConfig(),
    consumeQuota: limit => consumeDailyQuota(database, 'ai_import', limit),
    createAiClient: config => createOpenAiCompatibleClient({ config }),
    async downloadTempFile(fileId) {
      const result = await app.downloadFile({ fileID: fileId })
      if (Buffer.isBuffer(result.fileContent)) return result.fileContent
      if (typeof result.fileContent === 'string') return Buffer.from(result.fileContent, 'base64')
      throw new AiClientError('AI_UNAVAILABLE', '无法读取临时截图')
    },
    async deleteTempFile(fileId) {
      await app.deleteFile({ fileList: [fileId] })
    },
    async resolveCity(center) {
      return (await reverseGeocode(center))?.city
    },
    searchPlaces: query => searchService.searchPlaces(query),
  })(event)
}
