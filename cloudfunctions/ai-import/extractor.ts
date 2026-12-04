import type { AiChatMessage } from '../shared/ai-client'

export interface ExtractedShop {
  name: string
  branchHint?: string
  cityHint?: string
  recommendedDishes: string[]
  reasonSummary?: string
  estimatedCost?: number
  sceneTags: string[]
}

const MAX_SHOPS = 5

const SYSTEM_PROMPT = [
  '你是餐厅种草信息结构化提取器，只输出合法 JSON，不输出任何额外说明或对话。',
  '从用户提供的种草截图或文案中提取明确提到的餐厅，最多 5 家。',
  '严禁编造或猜测图片/文案里未出现的店名、分店、人均或菜品；缺失字段省略或置空数组。',
  'JSON 格式：',
  '{"shops":[{"name":"店名(必填,不含分店括号)","branchHint":"分店名(可选)","cityHint":"城市(可选)","recommendedDishes":["必点菜1"],"reasonSummary":"一句话种草理由(不超过60字,可选)","estimatedCost":80,"sceneTags":["约会","一人食"]}]}',
].join('\n')

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function cleanText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.replace(/\s+/g, ' ').trim().slice(0, maxLength)
  return text || undefined
}

function cleanStringList(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    const cleaned = cleanText(item, maxLength)
    if (!cleaned || seen.has(cleaned)) continue
    seen.add(cleaned)
    result.push(cleaned)
    if (result.length >= maxItems) break
  }
  return result
}

function cleanPositiveNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 20_000) {
    return Math.round(value)
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed) && parsed > 0 && parsed <= 20_000) return Math.round(parsed)
  }
  return undefined
}

function normalizedNameKey(name: string, branch?: string): string {
  return `${name}::${branch ?? ''}`.trim().toLocaleLowerCase('zh-CN')
}

export function parseExtractedShops(raw: unknown): ExtractedShop[] {
  const obj = record(raw)
  const list = Array.isArray(obj?.shops) ? obj.shops : Array.isArray(raw) ? raw : []
  const seen = new Set<string>()
  const shops: ExtractedShop[] = []

  for (const item of list) {
    const row = record(item)
    if (!row) continue
    const name = cleanText(row.name, 40)
    if (!name) continue
    const branchHint = cleanText(row.branchHint, 30)
    const key = normalizedNameKey(name, branchHint)
    if (seen.has(key)) continue
    seen.add(key)

    const cityHint = cleanText(row.cityHint, 24)
    const reasonSummary = cleanText(row.reasonSummary, 120)
    const estimatedCost = cleanPositiveNumber(row.estimatedCost)
    const recommendedDishes = cleanStringList(row.recommendedDishes, 8, 24)
    const sceneTags = cleanStringList(row.sceneTags, 5, 16)

    shops.push({
      name,
      ...(branchHint ? { branchHint } : {}),
      ...(cityHint ? { cityHint } : {}),
      recommendedDishes,
      ...(reasonSummary ? { reasonSummary } : {}),
      ...(estimatedCost !== undefined ? { estimatedCost } : {}),
      sceneTags,
    })
    if (shops.length >= MAX_SHOPS) break
  }

  return shops
}

export function buildExtractionMessages(
  input: { mode: 'text'; text: string } | { mode: 'image'; imageDataUrl: string },
): AiChatMessage[] {
  if (input.mode === 'text') {
    return [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: `请提取以下美食种草内容中的餐厅信息：\n${input.text}` },
    ]
  }
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        { type: 'text', text: '请从这张美食种草截图中提取餐厅信息：' },
        { type: 'image_url', image_url: { url: input.imageDataUrl } },
      ],
    },
  ]
}
