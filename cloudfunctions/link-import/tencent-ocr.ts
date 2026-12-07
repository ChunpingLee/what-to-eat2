import { createHash, createHmac } from 'node:crypto'
import { createHttpsJsonPost, type JsonPost } from '../shared/https-json'
import { parseDailyBudgetLimit } from '../shared/service-quota'

export const OCR_HOST = 'ocr.tencentcloudapi.com'
export const OCR_SERVICE = 'ocr'
export const OCR_ACTION = 'GeneralBasicOCR'
export const OCR_VERSION = '2018-11-19'
export const DEFAULT_OCR_REGION = 'ap-guangzhou'
const OCR_TIMEOUT_MS = 12_000
const MAX_OCR_LINES = 30

export interface TencentOcrConfig {
  secretId: string
  secretKey: string
  region: string
  dailyBudgetLimit: number
}

export class OcrError extends Error {
  readonly code: string
  readonly providerCode?: string
  readonly httpStatus?: number
  constructor(
    code: string,
    message: string,
    extra: { providerCode?: string; httpStatus?: number } = {},
  ) {
    super(message)
    this.name = 'OcrError'
    this.code = code
    if (extra.providerCode) this.providerCode = extra.providerCode
    if (extra.httpStatus !== undefined) this.httpStatus = extra.httpStatus
  }
}

export function resolveTencentOcrConfig(env: NodeJS.ProcessEnv = process.env): TencentOcrConfig | undefined {
  // 微信云开发（SCF）禁止自定义环境变量以 SCF_/QCLOUD_/TENCENTCLOUD_ 开头，优先读取 OCR_ 前缀。
  const secretId = (env.OCR_SECRET_ID ?? env.TENCENTCLOUD_SECRET_ID ?? env.TENCENTCLOUD_SECRETID ?? '').trim()
  const secretKey = (env.OCR_SECRET_KEY ?? env.TENCENTCLOUD_SECRET_KEY ?? env.TENCENTCLOUD_SECRETKEY ?? '').trim()
  if (!secretId || !secretKey) return undefined
  const region = (env.OCR_REGION ?? env.TENCENTCLOUD_OCR_REGION ?? DEFAULT_OCR_REGION).trim() || DEFAULT_OCR_REGION
  const dailyBudgetLimit = parseDailyBudgetLimit(env.OCR_DAILY_BUDGET_LIMIT, 30)
  return { secretId, secretKey, region, dailyBudgetLimit }
}

function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function hmacSha256(key: string | Buffer, content: string): Buffer {
  return createHmac('sha256', key).update(content, 'utf8').digest()
}

/** 构造腾讯云 API 3.0 TC3-HMAC-SHA256 请求头（使用小写 content-type 与 https-json.ts 对齐）。 */
export function buildTencentCloudAuthHeaders(options: {
  secretId: string
  secretKey: string
  region: string
  payload: string
  timestampSec: number
}): Record<string, string> {
  const contentType = 'application/json; charset=utf-8'
  const date = new Date(options.timestampSec * 1_000).toISOString().slice(0, 10)
  const credentialScope = `${date}/${OCR_SERVICE}/tc3_request`
  const canonicalHeaders = `content-type:${contentType}\nhost:${OCR_HOST}\nx-tc-action:${OCR_ACTION.toLowerCase()}\n`
  const signedHeaders = 'content-type;host;x-tc-action'
  const hashedPayload = sha256Hex(options.payload)
  const canonicalRequest = [
    'POST',
    '/',
    '',
    canonicalHeaders,
    signedHeaders,
    hashedPayload,
  ].join('\n')

  const stringToSign = [
    'TC3-HMAC-SHA256',
    String(options.timestampSec),
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n')

  const secretDate = hmacSha256(`TC3${options.secretKey}`, date)
  const secretService = hmacSha256(secretDate, OCR_SERVICE)
  const secretSigning = hmacSha256(secretService, 'tc3_request')
  const signature = createHmac('sha256', secretSigning).update(stringToSign, 'utf8').digest('hex')

  return {
    'content-type': contentType,
    host: OCR_HOST,
    'x-tc-action': OCR_ACTION,
    'x-tc-version': OCR_VERSION,
    'x-tc-timestamp': String(options.timestampSec),
    'x-tc-region': options.region,
    authorization: `TC3-HMAC-SHA256 Credential=${options.secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  }
}

const UI_CHROME_LINE = /^(?:首页|消息|我|我的|发现|关注|推荐|点赞|收藏|评论|分享|转发|回复|搜索|取消|完成|返回|导航|路线|电话|营业中|休息中|点击查看|立即购买|去看看|\d+\+|5G|4G|WIFI|\d{1,3}%|\d{1,2}:\d{2}(?::\d{2})?|[\d.,/+*\-¥￥★☆•·|丨_~～]+)$/i

/** 从腾讯云 GeneralBasicOCR 响应中提取文本行，并用纯规则过滤手机状态栏/App 底部栏噪音。 */
export function extractOcrTextLines(rawResponse: unknown): string[] {
  if (typeof rawResponse !== 'object' || rawResponse === null || Array.isArray(rawResponse)) return []
  const response = (rawResponse as { Response?: unknown }).Response
  if (typeof response !== 'object' || response === null || Array.isArray(response)) return []
  const detections = (response as { TextDetections?: unknown }).TextDetections
  if (!Array.isArray(detections)) return []

  const seen = new Set<string>()
  const lines: string[] = []
  for (const item of detections) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
    const rawText = (item as { DetectedText?: unknown }).DetectedText
    if (typeof rawText !== 'string') continue
    const clean = rawText.replace(/\s+/g, ' ').trim()
    if (clean.length < 2 || clean.length > 60) continue
    if (UI_CHROME_LINE.test(clean)) continue
    const key = clean.toLocaleLowerCase('zh-CN')
    if (seen.has(key)) continue
    seen.add(key)
    lines.push(clean)
    if (lines.length >= MAX_OCR_LINES) break
  }
  return lines
}

export interface TencentOcrClient {
  recognizePrintedText(imageBase64: string): Promise<string[]>
}

export function createTencentOcrClient(deps: {
  config: TencentOcrConfig
  postJson?: JsonPost
  now?: () => number
}): TencentOcrClient {
  const postJson = deps.postJson ?? createHttpsJsonPost()
  const now = deps.now ?? Date.now
  return {
    async recognizePrintedText(imageBase64) {
      const payload = JSON.stringify({ ImageBase64: imageBase64 })
      const timestampSec = Math.floor(now() / 1_000)
      const headers = buildTencentCloudAuthHeaders({
        secretId: deps.config.secretId,
        secretKey: deps.config.secretKey,
        region: deps.config.region,
        payload,
        timestampSec,
      })

      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), OCR_TIMEOUT_MS)
      try {
        const res = await postJson(`https://${OCR_HOST}/`, {
          headers,
          body: payload,
          signal: controller.signal,
        })
        if (!res.ok) {
          throw new OcrError('OCR_HTTP_ERROR', '文字识别服务暂时不可用', {
            ...(res.statusCode !== undefined ? { httpStatus: res.statusCode } : {}),
          })
        }
        const json = await res.json()
        const responseObj = typeof json === 'object' && json !== null
          ? (json as { Response?: { Error?: { Code?: unknown } } }).Response
          : undefined
        if (responseObj?.Error && typeof responseObj.Error.Code === 'string') {
          const providerCode = responseObj.Error.Code.trim().slice(0, 64)
          if (providerCode === 'FailedOperation.ImageNoText') return []
          throw new OcrError('OCR_PROVIDER_ERROR', '文字识别失败，请确认图片清晰后重试', {
            ...(providerCode ? { providerCode } : {}),
          })
        }
        return extractOcrTextLines(json)
      } catch (error) {
        if (error instanceof OcrError) throw error
        if (error instanceof Error && error.name === 'AbortError') {
          throw new OcrError('OCR_TIMEOUT', '文字识别超时，请重试')
        }
        const rawCode = typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string'
          ? (error as { code: string }).code.trim().slice(0, 64)
          : (error instanceof Error && error.name ? error.name.slice(0, 64) : undefined)
        throw new OcrError('OCR_UNAVAILABLE', '文字识别服务暂时不可用', {
          ...(rawCode ? { providerCode: rawCode } : {}),
        })
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
