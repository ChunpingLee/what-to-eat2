import { createHttpsJsonPost, type JsonPost } from './https-json'
import { parseDailyBudgetLimit } from './service-quota'

export type AiErrorCode =
  | 'AI_NOT_CONFIGURED'
  | 'AI_QUOTA_EXCEEDED'
  | 'AI_TIMEOUT'
  | 'AI_UNAVAILABLE'
  | 'AI_INVALID_INPUT'

export class AiClientError extends Error {
  constructor(public readonly code: AiErrorCode, message: string) {
    super(message)
    this.name = 'AiClientError'
  }
}

export type AiThinkingType = 'enabled' | 'disabled'
export type AiReasoningEffort = 'low' | 'medium' | 'high' | 'max'

export interface AiConfig {
  apiBase: string
  apiKey: string
  visionModel: string
  textModel: string
  dailyBudgetLimit: number
  thinkingType?: AiThinkingType
  reasoningEffort?: AiReasoningEffort
}

export type AiMessageContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export interface AiChatMessage {
  role: 'system' | 'user'
  content: string | AiMessageContentPart[]
}

export interface AiJsonClient {
  completeJson(options: {
    model: string
    messages: AiChatMessage[]
    maxTokens?: number
  }): Promise<unknown>
}

function parseThinkingType(value: string | undefined): AiThinkingType | undefined {
  const normalized = value?.trim().toLowerCase()
  return normalized === 'enabled' || normalized === 'disabled' ? normalized : undefined
}

function parseReasoningEffort(value: string | undefined): AiReasoningEffort | undefined {
  const normalized = value?.trim().toLowerCase()
  return normalized === 'low' || normalized === 'medium' || normalized === 'high' || normalized === 'max'
    ? normalized
    : undefined
}

export function resolveAiConfig(env: Record<string, string | undefined> = process.env): AiConfig | undefined {
  const apiBase = env.AI_API_BASE?.trim().replace(/\/+$/, '')
  const apiKey = env.AI_API_KEY?.trim()
  if (!apiBase || !apiKey) return undefined
  const textModel = env.AI_TEXT_MODEL?.trim() || 'gpt-4o-mini'
  const visionModel = env.AI_VISION_MODEL?.trim() || textModel
  const thinkingType = parseThinkingType(env.AI_THINKING)
  const reasoningEffort = parseReasoningEffort(env.AI_REASONING_EFFORT)
  return {
    apiBase,
    apiKey,
    visionModel,
    textModel,
    dailyBudgetLimit: parseDailyBudgetLimit(env.AI_DAILY_BUDGET_LIMIT, 200),
    ...(thinkingType ? { thinkingType } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
  }
}

export function extractJsonPayload(content: string): unknown {
  const trimmed = content.trim()
  if (!trimmed) throw new AiClientError('AI_UNAVAILABLE', 'Empty AI response')

  try {
    return JSON.parse(trimmed)
  } catch {
    // Fall through to fenced or embedded JSON extraction.
  }

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]) {
    try {
      return JSON.parse(fenced[1].trim())
    } catch {
      // Fall through to brace scan.
    }
  }

  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(trimmed.slice(start, end + 1))
    } catch {
      // Fall through to error.
    }
  }

  throw new AiClientError('AI_UNAVAILABLE', 'Malformed AI JSON response')
}

function messageContentFromCompletion(body: unknown): string {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new AiClientError('AI_UNAVAILABLE', 'Invalid AI response payload')
  }
  const choices = (body as { choices?: unknown }).choices
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new AiClientError('AI_UNAVAILABLE', 'Missing AI completion choices')
  }
  const first = choices[0] as { message?: { content?: unknown } }
  const content = first?.message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map(part => (typeof part === 'object' && part !== null && typeof (part as { text?: unknown }).text === 'string'
        ? (part as { text: string }).text
        : ''))
      .join('\n')
  }
  throw new AiClientError('AI_UNAVAILABLE', 'Missing AI message content')
}

function completionFinishReason(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined
  const choices = (body as { choices?: unknown }).choices
  if (!Array.isArray(choices) || choices.length === 0) return undefined
  const reason = (choices[0] as { finish_reason?: unknown })?.finish_reason
  return typeof reason === 'string' && reason ? reason : undefined
}

function extractProviderErrorCode(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined
  const record = body as Record<string, unknown>
  const nested = typeof record.error === 'object' && record.error !== null && !Array.isArray(record.error)
    ? (record.error as Record<string, unknown>).code
    : undefined
  const candidate = nested ?? record.code
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim()
    return trimmed ? trimmed.slice(0, 64) : undefined
  }
  if (typeof candidate === 'number' && Number.isFinite(candidate)) {
    return String(candidate).slice(0, 64)
  }
  return undefined
}

export function createOpenAiCompatibleClient({
  config,
  postJson = createHttpsJsonPost(),
  timeoutMs = 15_000,
}: {
  config: Pick<AiConfig, 'apiBase' | 'apiKey' | 'thinkingType' | 'reasoningEffort'>
  postJson?: JsonPost
  timeoutMs?: number
}): AiJsonClient {
  if (!config.apiBase.trim() || !config.apiKey.trim()) {
    throw new AiClientError('AI_NOT_CONFIGURED', 'AI service is not configured')
  }
  const endpoint = `${config.apiBase.replace(/\/+$/, '')}/chat/completions`

  return {
    async completeJson({ model, messages, maxTokens = 1200 }) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const response = await postJson(endpoint, {
          headers: { authorization: `Bearer ${config.apiKey}` },
          body: JSON.stringify({
            model,
            messages,
            temperature: 0.1,
            max_tokens: maxTokens,
            ...(config.thinkingType ? { thinking: { type: config.thinkingType } } : {}),
            ...(config.reasoningEffort ? { reasoning_effort: config.reasoningEffort } : {}),
          }),
          signal: controller.signal,
        })
        if (!response.ok) {
          const errorBody = await response.json().catch(() => undefined)
          const providerCode = extractProviderErrorCode(errorBody)
          console.error({
            event: 'AI_HTTP_FAILED',
            statusCode: response.statusCode,
            ...(providerCode ? { providerCode } : {}),
            model,
          })
          throw new AiClientError('AI_UNAVAILABLE', 'AI service temporarily unavailable')
        }
        const payload = await response.json()
        const finishReason = completionFinishReason(payload)
        try {
          return extractJsonPayload(messageContentFromCompletion(payload))
        } catch (error) {
          if (error instanceof AiClientError) {
            console.error({
              event: 'AI_COMPLETION_INVALID',
              model,
              ...(finishReason ? { finishReason } : {}),
              message: error.message,
            })
          }
          throw error
        }
      } catch (error) {
        if (error instanceof AiClientError) throw error
        if (error instanceof Error && error.name === 'AbortError') {
          throw new AiClientError('AI_TIMEOUT', 'AI service timed out')
        }
        throw new AiClientError('AI_UNAVAILABLE', 'AI service temporarily unavailable')
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
