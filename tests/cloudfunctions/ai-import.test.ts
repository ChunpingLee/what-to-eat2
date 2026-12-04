import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createAiImportHandler } from '../../cloudfunctions/ai-import/index'
import { parseExtractedShops } from '../../cloudfunctions/ai-import/extractor'
import {
  createOpenAiCompatibleClient,
  extractJsonPayload,
  resolveAiConfig,
} from '../../cloudfunctions/shared/ai-client'
import { consumeDailyQuota } from '../../cloudfunctions/shared/service-quota'

const center = { latitude: 31.23, longitude: 121.47 }

describe('ai-client JSON extraction and shop parsing', () => {
  it('extracts JSON from raw strings, markdown code fences, and wrapped prose', () => {
    expect(extractJsonPayload('{"shops":[{"name":"火锅店"}]}')).toEqual({ shops: [{ name: '火锅店' }] })
    expect(extractJsonPayload('```json\n{"shops":[{"name":"烧烤摊"}]}\n```')).toEqual({ shops: [{ name: '烧烤摊' }] })
    expect(extractJsonPayload('识别结果如下：\n{"shops":[{"name":"拉面馆"}]}\n请确认')).toEqual({ shops: [{ name: '拉面馆' }] })
  })

  it('deduplicates, bounds, and cleans extracted shop metadata', () => {
    const shops = parseExtractedShops({
      shops: [
        {
          name: '  八合里牛肉火锅  ',
          branchHint: '静安店',
          cityHint: '上海',
          recommendedDishes: ['吊龙', '吊龙', '匙柄', ''],
          reasonSummary: '鲜切牛肉很嫩',
          estimatedCost: '118',
          sceneTags: ['朋友聚餐', '朋友聚餐'],
        },
        { name: '八合里牛肉火锅', branchHint: '静安店' },
        { name: '' },
        { name: 'B店' },
        { name: 'C店' },
        { name: 'D店' },
        { name: 'E店' },
        { name: 'F店' },
      ],
    })

    expect(shops).toHaveLength(5)
    expect(shops[0]).toEqual({
      name: '八合里牛肉火锅',
      branchHint: '静安店',
      cityHint: '上海',
      recommendedDishes: ['吊龙', '匙柄'],
      reasonSummary: '鲜切牛肉很嫩',
      estimatedCost: 118,
      sceneTags: ['朋友聚餐'],
    })
  })

  it('parses optional AI_THINKING and AI_REASONING_EFFORT config safely', () => {
    expect(resolveAiConfig({
      AI_API_BASE: 'https://api.example.test/v1/',
      AI_API_KEY: 'secret',
      AI_TEXT_MODEL: 'glm-4.7-flash',
      AI_THINKING: ' DISABLED ',
      AI_REASONING_EFFORT: 'LOW',
    })).toEqual({
      apiBase: 'https://api.example.test/v1',
      apiKey: 'secret',
      textModel: 'glm-4.7-flash',
      visionModel: 'glm-4.7-flash',
      dailyBudgetLimit: 200,
      thinkingType: 'disabled',
      reasoningEffort: 'low',
    })

    const ignored = resolveAiConfig({
      AI_API_BASE: 'https://api.example.test/v1',
      AI_API_KEY: 'secret',
      AI_THINKING: 'off',
      AI_REASONING_EFFORT: 'turbo',
    })
    expect(ignored).toBeDefined()
    expect(ignored).not.toHaveProperty('thinkingType')
    expect(ignored).not.toHaveProperty('reasoningEffort')
  })

  it('includes thinking or reasoning_effort in request body only when configured', async () => {
    const captureBody = async (extra: { thinkingType?: 'enabled' | 'disabled'; reasoningEffort?: 'low' | 'medium' | 'high' | 'max' }) => {
      let sentBody: Record<string, unknown> | undefined
      const client = createOpenAiCompatibleClient({
        config: { apiBase: 'https://api.example.test/v1', apiKey: 'secret', ...extra },
        postJson: async (_url, init) => {
          sentBody = JSON.parse(init.body) as Record<string, unknown>
          return {
            ok: true,
            statusCode: 200,
            json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }),
          }
        },
      })
      await client.completeJson({ model: 'glm-4.7-flash', messages: [{ role: 'user', content: 'hi' }] })
      return sentBody!
    }

    const withDisabled = await captureBody({ thinkingType: 'disabled' })
    expect(withDisabled.thinking).toEqual({ type: 'disabled' })
    expect(withDisabled).not.toHaveProperty('reasoning_effort')

    const withEffort = await captureBody({ reasoningEffort: 'low' })
    expect(withEffort.reasoning_effort).toBe('low')
    expect(withEffort).not.toHaveProperty('thinking')

    const plain = await captureBody({})
    expect(plain).not.toHaveProperty('thinking')
    expect(plain).not.toHaveProperty('reasoning_effort')
  })

  it('logs sanitized statusCode and providerCode on HTTP 429 without leaking apiKey', async () => {
    const logged: unknown[] = []
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(entry => {
      logged.push(entry)
    })
    try {
      const client = createOpenAiCompatibleClient({
        config: { apiBase: 'https://api.example.test/v1', apiKey: 'secret-api-key-123' },
        postJson: async () => ({
          ok: false,
          statusCode: 429,
          json: async () => ({ error: { code: '1302', message: 'rate limit' } }),
        }),
      })
      await expect(client.completeJson({
        model: 'glm-4.7-flash',
        messages: [{ role: 'user', content: 'hi' }],
      })).rejects.toThrow('AI service temporarily unavailable')
      expect(logged).toEqual([{
        event: 'AI_HTTP_FAILED',
        statusCode: 429,
        providerCode: '1302',
        model: 'glm-4.7-flash',
      }])
      expect(JSON.stringify(logged)).not.toContain('secret-api-key-123')
    } finally {
      errorSpy.mockRestore()
    }
  })
})

describe('daily service quota', () => {
  it('atomically enforces daily limit without writing _id in the document body', async () => {
    const store = new Map<string, Record<string, unknown>>()
    const database = {
      runTransaction: async <T>(cb: (tx: unknown) => Promise<T>) => cb({
        collection: () => ({
          doc: (id: string) => ({
            get: async () => ({ data: store.get(id) }),
            set: async (body: Record<string, unknown>) => {
              expect(body).not.toHaveProperty('_id')
              store.set(id, body)
            },
          }),
        }),
      }),
    }
    const fixedNow = () => Date.UTC(2026, 11, 2, 1, 0, 0)

    await expect(consumeDailyQuota(database as never, 'ai_import', 2, fixedNow)).resolves.toEqual({
      allowed: true, count: 1, limit: 2,
    })
    await expect(consumeDailyQuota(database as never, 'ai_import', 2, fixedNow)).resolves.toEqual({
      allowed: true, count: 2, limit: 2,
    })
    await expect(consumeDailyQuota(database as never, 'ai_import', 2, fixedNow)).resolves.toEqual({
      allowed: false, count: 2, limit: 2,
    })
  })
})

describe('ai-import cloud function', () => {
  function baseDeps(overrides: Partial<Parameters<typeof createAiImportHandler>[0]> = {}) {
    return {
      getOpenId: () => 'u1',
      getAiConfig: () => ({
        apiBase: 'https://api.example.test/v1',
        apiKey: 'secret-key',
        visionModel: 'vision-mini',
        textModel: 'text-mini',
        dailyBudgetLimit: 20,
      }),
      consumeQuota: vi.fn().mockResolvedValue({ allowed: true, count: 1, limit: 20 }),
      createAiClient: () => ({
        completeJson: vi.fn().mockResolvedValue({
          shops: [{
            name: '潮汕火锅',
            branchHint: '人民广场店',
            recommendedDishes: ['吊龙', '手打牛丸'],
            reasonSummary: '汤底清甜肉质嫩',
            estimatedCost: 120,
            sceneTags: ['朋友聚餐'],
          }],
        }),
      }),
      downloadTempFile: vi.fn().mockResolvedValue(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
      deleteTempFile: vi.fn().mockResolvedValue(undefined),
      resolveCity: vi.fn().mockResolvedValue('上海市'),
      searchPlaces: vi.fn().mockResolvedValue({
        items: [{ poiId: 'poi-1', name: '潮汕火锅(人民广场店)', location: center }],
        sourceUpdatedAt: '2026-12-02T00:00:00.000Z',
        stale: false,
      }),
      ...overrides,
    }
  }

  it('rejects unauthenticated invocations', async () => {
    const handler = createAiImportHandler(baseDeps({ getOpenId: () => undefined }))
    await expect(handler({ mode: 'text', text: '去吃火锅' })).rejects.toThrow('UNAUTHENTICATED')
  })

  it('returns unavailable and still cleans up temp screenshot when AI config is missing', async () => {
    const deleteTempFile = vi.fn().mockResolvedValue(undefined)
    const handler = createAiImportHandler(baseDeps({
      getAiConfig: () => undefined,
      deleteTempFile,
    }))

    await expect(handler({ mode: 'image', fileId: 'cloud://env/tmp-imports/a.jpg' })).resolves.toMatchObject({
      status: 'unavailable',
      reason: 'AI_NOT_CONFIGURED',
    })
    expect(deleteTempFile).toHaveBeenCalledWith('cloud://env/tmp-imports/a.jpg')
  })

  it('returns quota_exceeded when daily budget is exhausted', async () => {
    const handler = createAiImportHandler(baseDeps({
      consumeQuota: vi.fn().mockResolvedValue({ allowed: false, count: 20, limit: 20 }),
    }))

    await expect(handler({ mode: 'text', text: '推荐这家烧烤' })).resolves.toMatchObject({
      status: 'quota_exceeded',
    })
  })

  it('extracts text notes, resolves city, and matches POIs', async () => {
    const deps = baseDeps()
    const handler = createAiImportHandler(deps)

    const result = await handler({
      mode: 'text',
      text: '周末去吃潮汕火锅人民广场店，吊龙和手打牛丸必点，人均120',
      center,
    })

    expect(result).toEqual({
      status: 'matched',
      groups: [{
        shop: {
          name: '潮汕火锅',
          branchHint: '人民广场店',
          recommendedDishes: ['吊龙', '手打牛丸'],
          reasonSummary: '汤底清甜肉质嫩',
          estimatedCost: 120,
          sceneTags: ['朋友聚餐'],
        },
        candidates: [{ poiId: 'poi-1', name: '潮汕火锅(人民广场店)', location: center }],
      }],
    })
    expect(deps.resolveCity).toHaveBeenCalledWith(center)
    expect(deps.searchPlaces).toHaveBeenCalledWith({
      keywords: '潮汕火锅 人民广场店',
      center,
      city: '上海市',
      searchMode: 'text',
      cityLimit: true,
    })
  })

  it('falls back to cross-city text search when strict city search returns no results', async () => {
    const searchPlaces = vi.fn()
      .mockResolvedValueOnce({ items: [], sourceUpdatedAt: 'now', stale: false })
      .mockResolvedValueOnce({
        items: [{ poiId: 'bj-1', name: '外地美食店', location: { latitude: 39.9, longitude: 116.4 } }],
        sourceUpdatedAt: 'now',
        stale: false,
      })
    const handler = createAiImportHandler(baseDeps({
      createAiClient: () => ({
        completeJson: vi.fn().mockResolvedValue({
          shops: [{ name: '外地美食店', recommendedDishes: [], sceneTags: [] }],
        }),
      }),
      searchPlaces,
    }))

    const result = await handler({ mode: 'text', text: '去吃外地美食店', center, city: '上海市' })
    expect(result).toMatchObject({
      status: 'matched',
      groups: [{ candidates: [{ poiId: 'bj-1' }] }],
    })
    expect(searchPlaces).toHaveBeenNthCalledWith(1, expect.objectContaining({
      keywords: '外地美食店', city: '上海市', searchMode: 'text', cityLimit: true,
    }))
    expect(searchPlaces).toHaveBeenNthCalledWith(2, expect.objectContaining({
      keywords: '外地美食店', city: '上海市', searchMode: 'text', cityLimit: false,
    }))
  })

  it('still matches POIs via text search when location center is unavailable', async () => {
    const searchPlaces = vi.fn().mockResolvedValue({
      items: [{ poiId: 'p-no-gps', name: '潮汕火锅', location: center }],
      sourceUpdatedAt: 'now',
      stale: false,
    })
    const handler = createAiImportHandler(baseDeps({ searchPlaces }))

    const result = await handler({ mode: 'image', fileId: 'cloud://env/tmp-imports/a.png', city: '上海市' })
    expect(result).toMatchObject({
      status: 'matched',
      groups: [{ candidates: [{ poiId: 'p-no-gps' }] }],
    })
    expect(searchPlaces).toHaveBeenCalledWith({
      keywords: '潮汕火锅 人民广场店',
      city: '上海市',
      searchMode: 'text',
      cityLimit: true,
    })
  })

  it('rejects non-cloud fileId and always deletes temporary cloud screenshot even when AI fails', async () => {
    const rejectHandler = createAiImportHandler(baseDeps())
    await expect(rejectHandler({ mode: 'image', fileId: 'https://evil.test/a.jpg' })).rejects.toMatchObject({
      code: 'AI_INVALID_INPUT',
    })

    const deleteTempFile = vi.fn().mockResolvedValue(undefined)
    const failingHandler = createAiImportHandler(baseDeps({
      deleteTempFile,
      createAiClient: () => ({
        completeJson: vi.fn().mockRejectedValue(new Error('upstream down')),
      }),
    }))

    await expect(failingHandler({ mode: 'image', fileId: 'cloud://env/tmp-imports/test.png', center })).resolves.toMatchObject({
      status: 'unavailable',
      reason: 'AI_UNAVAILABLE',
    })
    expect(deleteTempFile).toHaveBeenCalledWith('cloud://env/tmp-imports/test.png')
  })

  it('degrades to search when no center is available or no POI matched', async () => {
    const handler = createAiImportHandler(baseDeps({
      searchPlaces: vi.fn().mockResolvedValue({ items: [], sourceUpdatedAt: 'now', stale: false }),
    }))

    await expect(handler({ mode: 'text', text: '想去吃潮汕火锅', center, city: '上海' })).resolves.toMatchObject({
      status: 'search',
      keywords: '潮汕火锅',
    })
  })

  it('ships a deployable CommonJS entrypoint', () => {
    const packageRoot = resolve(process.cwd(), 'cloudfunctions/ai-import')
    const manifest = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8')) as { main: string }
    const entry = resolve(packageRoot, manifest.main)

    expect(existsSync(entry)).toBe(true)
    expect(require(entry).main).toBeTypeOf('function')
  })
})
