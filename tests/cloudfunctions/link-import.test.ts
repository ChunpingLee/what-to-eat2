import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Place } from '../../src/domain/favorites'
import {
  createImageOcrHandler,
  createLinkImporter,
  createRuleTextImporter,
} from '../../cloudfunctions/link-import/index'
import { parseImportEntries, parseShareText } from '../../cloudfunctions/link-import/share-text'
import {
  buildTencentCloudAuthHeaders,
  createTencentOcrClient,
  extractOcrTextLines,
  OcrError,
  resolveTencentOcrConfig,
} from '../../cloudfunctions/link-import/tencent-ocr'
import {
  MAX_RESPONSE_BYTES,
  createPinnedHttpsRequest,
  createSafePageFetcher,
  parseAllowedUrl,
  resolveAllowedUrl,
  type AddressLookup,
  type HttpsTransport,
  type SafeHttpRequest,
} from '../../cloudfunctions/link-import/url-policy'

const publicLookup: AddressLookup = async () => [{ address: '93.184.216.34', family: 4 }]
const encoded = (value: string) => new TextEncoder().encode(value)
const chunks = (...values: Uint8Array[]): AsyncIterable<Uint8Array> => ({
  async *[Symbol.asyncIterator]() { yield* values },
})

function response(
  status: number,
  body = '',
  headers: Record<string, string | string[] | undefined> = {},
) {
  return { status, headers, body: chunks(encoded(body)) }
}

function place(poiId: string, name = '示例火锅'): Place {
  return { poiId, name, location: { latitude: 31.23, longitude: 121.47 } }
}

describe('link import URL policy', () => {
  it.each([
    'https://constructor/',
    'https://CONSTRUCTOR/',
    'https://constructor./',
    'https://__proto__/',
    'https://__PROTO__/',
    'https://__proto__./',
  ])('rejects prototype-chain hostname %s before DNS or HTTP', async url => {
    const lookup = vi.fn<AddressLookup>().mockResolvedValue([{ address: '8.8.8.8', family: 4 }])
    const request = vi.fn<SafeHttpRequest>().mockResolvedValue(response(200, '<title>must not load</title>'))

    expect(() => parseAllowedUrl(url)).toThrow('UNSUPPORTED_LINK')
    await expect(resolveAllowedUrl(url, lookup)).rejects.toMatchObject({ code: 'UNSUPPORTED_LINK' })
    await expect(createSafePageFetcher({ lookup, request })(url)).rejects.toMatchObject({ code: 'UNSUPPORTED_LINK' })
    expect(lookup).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
  })

  it.each([
    'http://www.dianping.com/shop/abc',
    'https://evil.example/a',
    'file:///etc/passwd',
    'https://dianping.com.evil.example/shop/abc',
    'https://user@www.dianping.com/shop/abc',
    'https://anything.meituan.com/meishi/1',
    'https://anything.dianping.com/shop/abc',
    'https://anything.amap.com/place/xyz',
    'https://meituan.com/meishi/1',
    'https://dianping.com/shop/abc',
    'https://amap.com/place/xyz',
  ])('rejects unsupported URL %s', async url => {
    await expect(resolveAllowedUrl(url, publicLookup)).rejects.toMatchObject({ code: 'UNSUPPORTED_LINK' })
  })

  it.each([
    ['美团', 'https://www.meituan.com/meishi/123'],
    ['美团', 'https://m.meituan.com/meishi/123'],
    ['点评', 'https://www.dianping.com/shop/abc'],
    ['点评', 'https://m.dianping.com/shop/abc'],
    ['点评', 'https://dpurl.cn/QKRQmerz'],
    ['点评', 'https://w.dianping.com/cube/evoke/meituan.html?url=x'],
    ['高德', 'https://www.amap.com/place/xyz'],
    ['高德', 'https://ditu.amap.com/place/xyz'],
    ['高德', 'https://uri.amap.com/marker?position=116.3,39.9&src=share'],
    ['高德', 'https://surl.amap.com/kiaY4iCd0ek'],
  ])('accepts the explicit %s share host %s and resolves it before connecting', async (_platform, url) => {
    await expect(resolveAllowedUrl(url, publicLookup)).resolves.toMatchObject({
      url: new URL(url), address: '93.184.216.34', family: 4,
    })
  })

  it.each([
    '0.0.0.0', '10.0.0.8', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.2',
    '192.0.0.1', '192.0.2.1', '192.168.1.2', '198.18.0.1', '198.51.100.1', '203.0.113.1',
    '224.0.0.1', '240.0.0.1',
    '::', '::1', 'fe80::1', 'fec0::1', 'fc00::1', 'ff02::1', '100::1', '2001:db8::1',
    '2001::1', '2001:20::1', '2002:0808:0808::1', '64:ff9b::808:808', '64:ff9b:1::808:808',
    '::ffff:7f00:1', '::ffff:0808:0808', '::ffff:8.8.8.8', '::ffff:0:808:808',
  ])
  ('rejects every address that is not explicit global unicast: %s', async address => {
    const lookup: AddressLookup = async () => [{ address, family: address.includes(':') ? 6 : 4 }]
    await expect(resolveAllowedUrl('https://www.dianping.com/shop/abc', lookup))
      .rejects.toMatchObject({ code: 'UNSUPPORTED_LINK' })
  })

  it.each(['8.8.8.8', '1.1.1.1', '2001:4860:4860::8888', '2606:4700:4700::1111'])
  ('allows ordinary global-unicast DNS addresses: %s', async address => {
    const lookup: AddressLookup = async () => [{ address, family: address.includes(':') ? 6 : 4 }]
    await expect(resolveAllowedUrl('https://www.dianping.com/shop/abc', lookup))
      .resolves.toMatchObject({ address })
  })

  it('rejects the whole host when any returned DNS address is private', async () => {
    const lookup: AddressLookup = async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ]
    await expect(resolveAllowedUrl('https://www.dianping.com/shop/abc', lookup))
      .rejects.toMatchObject({ code: 'UNSUPPORTED_LINK' })
  })

  it('rejects the whole DNS answer set when any address has a mismatched family', async () => {
    const lookup: AddressLookup = async () => [
      { address: '8.8.8.8', family: 4 },
      { address: '2001:4860:4860::8888', family: 4 },
    ]
    await expect(resolveAllowedUrl('https://www.dianping.com/shop/abc', lookup))
      .rejects.toMatchObject({ code: 'UNSUPPORTED_LINK' })
  })

  it('revalidates every redirect and never requests a redirect whose DNS becomes private', async () => {
    const lookup = vi.fn<AddressLookup>()
      .mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }])
      .mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }])
    const request = vi.fn<SafeHttpRequest>()
      .mockResolvedValueOnce(response(302, '', { location: 'https://m.dianping.com/shop/private' }))
    const fetchPage = createSafePageFetcher({ lookup, request })

    await expect(fetchPage('https://www.dianping.com/shop/start')).rejects.toMatchObject({ code: 'UNSUPPORTED_LINK' })
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0][0]).toMatchObject({ address: '93.184.216.34', family: 4 })
  })

  it('allows at most three redirects', async () => {
    const request = vi.fn<SafeHttpRequest>()
      .mockImplementation(async target => response(302, '', { location: new URL(`/next${request.mock.calls.length}`, target.url).href }))
    const fetchPage = createSafePageFetcher({ lookup: publicLookup, request })

    await expect(fetchPage('https://www.dianping.com/start')).rejects.toMatchObject({ code: 'LINK_UNAVAILABLE' })
    expect(request).toHaveBeenCalledTimes(4)
  })

  it('limits the complete response body to one MiB', async () => {
    const request: SafeHttpRequest = async () => ({
      status: 200,
      headers: {},
      body: chunks(new Uint8Array(MAX_RESPONSE_BYTES), new Uint8Array([1])),
    })
    const fetchPage = createSafePageFetcher({ lookup: publicLookup, request })

    await expect(fetchPage('https://www.meituan.com/meishi/1')).rejects.toMatchObject({ code: 'LINK_UNAVAILABLE' })
  })

  it('applies the one-MiB limit to redirect responses too', async () => {
    const request = vi.fn<SafeHttpRequest>().mockResolvedValue({
      status: 302,
      headers: { location: 'https://m.meituan.com/meishi/2' },
      body: chunks(new Uint8Array(MAX_RESPONSE_BYTES + 1)),
    })
    const fetchPage = createSafePageFetcher({ lookup: publicLookup, request })

    await expect(fetchPage('https://www.meituan.com/meishi/1')).rejects.toMatchObject({ code: 'LINK_UNAVAILABLE' })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('applies one five-second deadline across DNS, redirects, connection, and reading', async () => {
    vi.useFakeTimers()
    try {
      const request: SafeHttpRequest = (_target, signal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('socket details'), { name: 'AbortError' })))
      })
      const fetchPage = createSafePageFetcher({ lookup: publicLookup, request })
      const result = fetchPage('https://www.amap.com/place/1')
      const rejection = expect(result).rejects.toMatchObject({ code: 'LINK_UNAVAILABLE', message: 'Link import is temporarily unavailable' })
      await vi.advanceTimersByTimeAsync(5_001)
      await rejection
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not start an HTTPS request when DNS completes after the total deadline', async () => {
    vi.useFakeTimers()
    try {
      let finishLookup!: (addresses: Array<{ address: string; family: number }>) => void
      const lookup: AddressLookup = () => new Promise(resolve => { finishLookup = resolve })
      const request = vi.fn<SafeHttpRequest>()
      const fetchPage = createSafePageFetcher({ lookup, request })
      const result = fetchPage('https://www.dianping.com/shop/slow')
      const rejection = expect(result).rejects.toMatchObject({ code: 'LINK_UNAVAILABLE' })

      await vi.advanceTimersByTimeAsync(5_001)
      await rejection
      finishLookup([{ address: '8.8.8.8', family: 4 }])
      await vi.runAllTimersAsync()
      await Promise.resolve()
      expect(request).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('pins a fresh TLS connection to the validated address without the global Agent', async () => {
    let options: Record<string, unknown> | undefined
    let onSocket: ((socket: unknown) => void) | undefined
    const transport = ((
      _url: URL,
      requestOptions: Record<string, unknown>,
      onResponse: (response: unknown) => void,
    ) => {
      options = requestOptions
      const request = {
        once(event: string, listener: (value: unknown) => void) {
          if (event === 'socket') onSocket = listener
          return request
        },
        destroy() {},
        end() {
          onSocket?.({
            remoteAddress: '8.8.8.8',
            once(event: string, listener: () => void) { if (event === 'secureConnect') listener() },
          })
          onResponse({ statusCode: 200, headers: {}, body: chunks(encoded('ok')), [Symbol.asyncIterator]: chunks(encoded('ok'))[Symbol.asyncIterator] })
        },
      }
      return request
    }) as unknown as HttpsTransport
    const request = createPinnedHttpsRequest(transport)

    await expect(request({ url: new URL('https://www.amap.com/place/1'), address: '8.8.8.8', family: 4 }, new AbortController().signal))
      .resolves.toMatchObject({ status: 200 })
    expect(options).toMatchObject({ agent: false, servername: 'www.amap.com', rejectUnauthorized: true })
    const pinnedLookup = options?.lookup as (host: string, settings: unknown, callback: (error: null, address: string, family: number) => void) => void
    let resolved: [string, number] | undefined
    pinnedLookup('ignored.example', {}, (_error, address, family) => { resolved = [address, family] })
    expect(resolved).toEqual(['8.8.8.8', 4])
  })

  it('rejects a connected socket whose normalized remote address differs from the validated address', async () => {
    let onSocket: ((socket: unknown) => void) | undefined
    let onError: ((error: unknown) => void) | undefined
    const transport = ((
      _url: URL,
      _requestOptions: Record<string, unknown>,
      _onResponse: (response: unknown) => void,
    ) => {
      const request = {
        once(event: string, listener: (value: unknown) => void) {
          if (event === 'socket') onSocket = listener
          if (event === 'error') onError = listener
          return request
        },
        destroy(error: unknown) { onError?.(error) },
        end() {
          onSocket?.({
            remoteAddress: '1.1.1.1',
            once(event: string, listener: () => void) { if (event === 'secureConnect') listener() },
          })
        },
      }
      return request
    }) as unknown as HttpsTransport
    const request = createPinnedHttpsRequest(transport)

    await expect(request({ url: new URL('https://www.amap.com/place/1'), address: '8.8.8.8', family: 4 }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'LINK_UNAVAILABLE' })
  })
})

describe('share text extraction', () => {
  it('reads the bracketed shop name and the normalized https url from a pasted Meituan share message', () => {
    expect(parseShareText('【示例火锅（静安店）】超值双人餐快来抢购 http://dpurl.cn/QKRQmerz'))
      .toEqual({ url: 'https://dpurl.cn/QKRQmerz', name: '示例火锅（静安店）' })
    expect(parseShareText('「某某烤肉」好吃的 https://m.dianping.com/shopinfo/k60XNhiYbUuyG6c4?cityid=1'))
      .toEqual({ url: 'https://m.dianping.com/shopinfo/k60XNhiYbUuyG6c4?cityid=1', name: '某某烤肉' })
  })

  it('reads the bracketed name from a multi-line Dianping share card with rating and price lines', () => {
    expect(parseShareText(
      '【懂你吉林烧烤·小龙虾·东北菜(广兰路店)】\n★★★★☆ 4.1\n¥71/人\n张江商圈 烤串\n青桐路618弄40号\n'
      + 'https://m.dianping.com/shopinfo/H1Lvn7mz3qFITNcj?msource=Appshare2021&utm_source=shop_share&shoptype=10&shopcategoryid=4449&cityid=1&isoversea=0',
    )).toEqual({
      url: 'https://m.dianping.com/shopinfo/H1Lvn7mz3qFITNcj?msource=Appshare2021&utm_source=shop_share&shoptype=10&shopcategoryid=4449&cityid=1&isoversea=0',
      name: '懂你吉林烧烤·小龙虾·东北菜(广兰路店)',
    })
  })

  it('falls back to the unbracketed first-line shop name of an AMap share message', () => {
    expect(parseShareText('懂你吉林烧烤·小龙虾·东北菜(广兰路店)\n¥62/人·烤肉\n张江镇青铜路720号1层-1室\nhttps://surl.amap.com/kiaY4iCd0ek'))
      .toEqual({ url: 'https://surl.amap.com/kiaY4iCd0ek', name: '懂你吉林烧烤·小龙虾·东北菜(广兰路店)' })
  })

  it('does not treat price or address lines as the shop name for AMap messages without a name line', () => {
    expect(parseShareText('¥62/人·烤肉\nhttps://surl.amap.com/kiaY4iCd0ek'))
      .toEqual({ url: 'https://surl.amap.com/kiaY4iCd0ek' })
  })

  it('normalizes scheme-less and plain-http pastes to https', () => {
    expect(parseShareText('dpurl.cn/QKRQmerz')).toEqual({ url: 'https://dpurl.cn/QKRQmerz' })
    expect(parseShareText('http://dpurl.cn/QKRQmerz')).toEqual({ url: 'https://dpurl.cn/QKRQmerz' })
    expect(parseShareText('https://www.amap.com/place/B0FF0123X4')).toEqual({ url: 'https://www.amap.com/place/B0FF0123X4' })
  })

  it('skips non-platform urls and keeps the first supported link in free text', () => {
    expect(parseShareText('先看看 https://s.taobao.com/abcd 再看 dpurl.cn/QKRQmerz，结尾')).toEqual({
      url: 'https://dpurl.cn/QKRQmerz',
    })
  })

  it('returns the name alone when the message has no supported link', () => {
    expect(parseShareText('【示例火锅】约饭')).toEqual({ name: '示例火锅' })
  })

  it('ignores bracketed fragments that contain urls and rejects text without any name or supported link', () => {
    expect(parseShareText('【https://dpurl.cn/x】描述')).toEqual({ url: 'https://dpurl.cn/x' })
    expect(parseShareText('今晚吃什么')).toBeUndefined()
    expect(parseShareText('')).toBeUndefined()
  })
})

describe('link import parsing and fallback', () => {
  it.each([
    ['https://www.meituan.com/meishi/1', '<meta property="og:title" content="示例火锅（静安店）"><meta name="description" content="上海市静安区示例路1号">', '示例火锅（静安店）'],
    ['https://www.dianping.com/shop/abc', '<script type="application/ld+json">{"@type":"Restaurant","name":"示例火锅（静安店）","address":{"addressLocality":"上海市","streetAddress":"示例路1号"}}</script>', '示例火锅（静安店）'],
    ['https://www.amap.com/place/xyz', '<title>示例火锅(静安店) - 高德地图</title><meta name="description" content="地址：上海市静安区示例路1号">', '示例火锅(静安店)'],
  ])('extracts a minimal shop clue and returns search keywords for %s when no POI matches', async (url, html, expectedName) => {
    const matchPlaces = vi.fn().mockResolvedValue([])
    const importLink = createLinkImporter({ fetchPage: vi.fn().mockResolvedValue({ url, body: html }), matchPlaces })

    await expect(importLink(url)).resolves.toEqual({ status: 'search', keywords: expectedName })
    expect(matchPlaces).toHaveBeenCalledWith(expect.objectContaining({ name: expectedName }))
  })

  it('returns a unique matched POI from the existing place-search matcher', async () => {
    const candidate = place('p1')
    const importLink = createLinkImporter({
      fetchPage: vi.fn().mockResolvedValue({
        url: 'https://www.dianping.com/shop/abc', body: '<title>示例火锅 - 大众点评</title>',
      }),
      matchPlaces: vi.fn().mockResolvedValue([candidate]),
    })

    await expect(importLink('https://www.dianping.com/shop/abc')).resolves.toEqual({ status: 'matched', candidates: [candidate] })
  })

  it('returns every candidate so the existing multi-branch picker can disambiguate', async () => {
    const candidates = [place('p1', '示例火锅（静安店）'), place('p2', '示例火锅（徐汇店）')]
    const importLink = createLinkImporter({
      fetchPage: vi.fn().mockResolvedValue({ url: 'https://m.meituan.com/meishi/1', body: '<title>示例火锅 - 美团</title>' }),
      matchPlaces: vi.fn().mockResolvedValue(candidates),
    })

    await expect(importLink('https://m.meituan.com/meishi/1')).resolves.toEqual({ status: 'matched', candidates })
  })

  it('falls back to manual entry when a supported page contains no safe shop name', async () => {
    const importLink = createLinkImporter({
      fetchPage: vi.fn().mockResolvedValue({ url: 'https://www.amap.com/', body: '<html><body>登录后查看</body></html>' }),
      matchPlaces: vi.fn(),
    })

    await expect(importLink('https://www.amap.com/')).resolves.toEqual({ status: 'manual' })
  })

  it('does not expose low-level fetch errors or source page content', async () => {
    const importLink = createLinkImporter({
      fetchPage: vi.fn().mockRejectedValue(new Error('ECONNRESET secret page fragment')),
      matchPlaces: vi.fn(),
    })

    await expect(importLink('https://www.dianping.com/shop/abc')).rejects.toMatchObject({
      code: 'LINK_UNAVAILABLE', message: 'Link import is temporarily unavailable',
    })
    await expect(importLink('https://www.dianping.com/shop/abc')).rejects.not.toThrow('secret')
  })

  it('imports from the bracketed name in a share message without fetching the gated page', async () => {
    const fetchPage = vi.fn()
    const matchPlaces = vi.fn().mockResolvedValue([place('p1')])
    const importLink = createLinkImporter({ fetchPage, matchPlaces })

    await expect(importLink('【示例火锅（静安店）】超值双人餐 http://dpurl.cn/QKRQmerz')).resolves.toEqual({
      status: 'matched', candidates: [place('p1')],
    })
    expect(fetchPage).not.toHaveBeenCalled()
    expect(matchPlaces).toHaveBeenCalledWith({ name: '示例火锅（静安店）' })
  })

  it('imports an AMap share message from its first-line name without fetching the short link', async () => {
    const fetchPage = vi.fn()
    const matchPlaces = vi.fn().mockResolvedValue([place('p1')])
    const importLink = createLinkImporter({ fetchPage, matchPlaces })

    await expect(importLink('懂你吉林烧烤·小龙虾·东北菜(广兰路店)\n¥62/人·烤肉\n张江镇青铜路720号1层-1室\nhttps://surl.amap.com/kiaY4iCd0ek'))
      .resolves.toEqual({ status: 'matched', candidates: [place('p1')] })
    expect(fetchPage).not.toHaveBeenCalled()
    expect(matchPlaces).toHaveBeenCalledWith({ name: '懂你吉林烧烤·小龙虾·东北菜(广兰路店)' })
  })

  it('falls back to keyword search from the share-message name when no POI matches', async () => {
    const fetchPage = vi.fn()
    const importLink = createLinkImporter({ fetchPage, matchPlaces: vi.fn().mockResolvedValue([]) })

    await expect(importLink('【示例火锅】快来 https://m.dianping.com/shopinfo/k60XNhiYbUuyG6c4')).resolves.toEqual({
      status: 'search', keywords: '示例火锅',
    })
    expect(fetchPage).not.toHaveBeenCalled()
  })

  it('upgrades a pasted http dpurl link and degrades to manual entry when the landing page carries no name', async () => {
    const fetchPage = vi.fn().mockResolvedValue({
      url: 'https://w.dianping.com/cube/evoke/meituan.html?url=x',
      body: '<html><body>app evoke shell without a shop name</body></html>',
    })
    const importLink = createLinkImporter({ fetchPage, matchPlaces: vi.fn() })

    await expect(importLink('http://dpurl.cn/QKRQmerz')).resolves.toEqual({ status: 'manual' })
    expect(fetchPage).toHaveBeenCalledWith('https://dpurl.cn/QKRQmerz')
  })

  it('answers keyword search for a pasted message that only carries the bracketed name', async () => {
    const fetchPage = vi.fn()
    const importLink = createLinkImporter({ fetchPage, matchPlaces: vi.fn().mockRejectedValue(new Error('boom')) })

    await expect(importLink('【示例火锅】约饭')).resolves.toEqual({ status: 'search', keywords: '示例火锅' })
    expect(fetchPage).not.toHaveBeenCalled()
  })

  it('rejects pasted text without any supported link or bracketed name', async () => {
    const importLink = createLinkImporter({ fetchPage: vi.fn(), matchPlaces: vi.fn() })
    await expect(importLink('今晚吃什么')).rejects.toMatchObject({ code: 'UNSUPPORTED_LINK' })
  })

  it('provides a deployable CloudBase entrypoint', () => {
    const packageRoot = resolve(process.cwd(), 'cloudfunctions/link-import')
    const manifest = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8')) as { main: string }
    const entry = resolve(packageRoot, manifest.main)

    expect(existsSync(entry)).toBe(true)
    expect(require(entry).main).toBeTypeOf('function')
  })
})

describe('rule-based batch text import and printed-text OCR', () => {
  it('parses multi-line checklists, multiple bracketed shops, plain names and recommended dishes without AI', () => {
    expect(parseImportEntries([
      '周末推荐这几家：',
      '1. 八合里牛肉火锅 必点：鲜切吊龙 炸腐竹',
      '2. 【费大厨辣椒炒肉】',
      '必点：辣椒炒肉、擂辣椒皮蛋',
      '店名：老盛昌汤包',
      '¥68/人',
      'https://m.dianping.com/shopinfo/123',
    ].join('\n'))).toEqual([
      { name: '八合里牛肉火锅', recommendedDishes: ['鲜切吊龙', '炸腐竹'] },
      { name: '费大厨辣椒炒肉', recommendedDishes: ['辣椒炒肉', '擂辣椒皮蛋'] },
      { name: '老盛昌汤包', recommendedDishes: [] },
    ])
  })

  it('keeps single AMap/Dianping share card intact without treating address lines as extra shops', () => {
    expect(parseImportEntries(
      '懂你吉林烧烤·小龙虾·东北菜(广兰路店)\n¥62/人·烤肉\n张江镇青铜路720号1层-1室\nhttps://surl.amap.com/kiaY4iCd0ek',
    )).toEqual([
      {
        name: '懂你吉林烧烤·小龙虾·东北菜(广兰路店)',
        recommendedDishes: [],
        url: 'https://surl.amap.com/kiaY4iCd0ek',
      },
    ])
  })

  it('matches multiple shops cleanly in rule text importer and degrades gracefully', async () => {
    const matchPlaces = vi.fn()
      .mockResolvedValueOnce([place('p1', '八合里(静安店)')])
      .mockResolvedValueOnce([place('p2', '费大厨(人民广场店)')])
    const importer = createRuleTextImporter({
      fetchPage: vi.fn(),
      matchPlaces,
    })

    const matched = await importer({
      text: '1. 八合里牛肉火锅 必点：鲜切吊龙\n2. 费大厨辣椒炒肉',
      center: { latitude: 31.23, longitude: 121.47 },
    })
    expect(matched).toEqual({
      status: 'matched',
      groups: [
        { shop: { name: '八合里牛肉火锅', recommendedDishes: ['鲜切吊龙'] }, candidates: [place('p1', '八合里(静安店)')] },
        { shop: { name: '费大厨辣椒炒肉', recommendedDishes: [] }, candidates: [place('p2', '费大厨(人民广场店)')] },
      ],
    })

    const fallback = await createRuleTextImporter({
      fetchPage: vi.fn(),
      matchPlaces: vi.fn().mockResolvedValue([]),
    })({ text: '巷子深老火锅 必点：嫩牛肉' })
    expect(fallback).toEqual({
      status: 'search',
      keywords: '巷子深老火锅',
      recommendedDishes: ['嫩牛肉'],
    })
  })

  it('builds valid TC3-HMAC-SHA256 headers and filters mobile UI chrome lines from OCR output', () => {
    const config = resolveTencentOcrConfig({
      OCR_SECRET_ID: 'ak-id',
      OCR_SECRET_KEY: 'ak-secret',
      OCR_REGION: 'ap-shanghai',
      OCR_DAILY_BUDGET_LIMIT: '25',
    })
    expect(config).toEqual({
      secretId: 'ak-id',
      secretKey: 'ak-secret',
      region: 'ap-shanghai',
      dailyBudgetLimit: 25,
    })

    const fallbackConfig = resolveTencentOcrConfig({
      TENCENTCLOUD_SECRET_ID: 'legacy-id',
      TENCENTCLOUD_SECRET_KEY: 'legacy-key',
    })
    expect(fallbackConfig).toEqual({
      secretId: 'legacy-id',
      secretKey: 'legacy-key',
      region: 'ap-guangzhou',
      dailyBudgetLimit: 30,
    })

    const headers = buildTencentCloudAuthHeaders({
      secretId: 'ak-id',
      secretKey: 'ak-secret',
      region: 'ap-guangzhou',
      payload: '{"ImageBase64":"abc"}',
      timestampSec: 1733550000,
    })
    expect(headers['content-type']).toBe('application/json; charset=utf-8')
    expect(headers['x-tc-action']).toBe('GeneralBasicOCR')
    expect(headers.authorization).toMatch(/^TC3-HMAC-SHA256 Credential=ak-id\/2024-12-07\/ocr\/tc3_request, SignedHeaders=content-type;host;x-tc-action, Signature=[a-f0-9]{64}$/)

    expect(extractOcrTextLines({
      Response: {
        TextDetections: [
          { DetectedText: '14:22' },
          { DetectedText: '5G' },
          { DetectedText: '88%' },
          { DetectedText: '首页' },
          { DetectedText: '八合里牛肉火锅(静安店)' },
          { DetectedText: '  八合里牛肉火锅(静安店) ' },
          { DetectedText: '鲜切吊龙' },
          { DetectedText: '点赞' },
        ],
      },
    })).toEqual(['八合里牛肉火锅(静安店)', '鲜切吊龙'])
  })

  it('deletes temporary OCR image in finally across success, quota exceeded, and missing config', async () => {
    const deleteTempFile = vi.fn().mockResolvedValue(undefined)
    const ok = await createImageOcrHandler({
      getOpenId: () => 'u1',
      getOcrConfig: () => ({ secretId: 'id', secretKey: 'key', region: 'ap-guangzhou', dailyBudgetLimit: 10 }),
      consumeQuota: async () => ({ allowed: true, count: 1, limit: 10 }),
      downloadTempFile: async () => Buffer.from('fake-jpg'),
      deleteTempFile,
      recognizePrintedText: async () => ['费大厨辣椒炒肉', '擂辣椒皮蛋'],
    })({ fileId: 'cloud://tmp/1.jpg' })
    expect(ok).toEqual({
      status: 'ok',
      lines: ['费大厨辣椒炒肉', '擂辣椒皮蛋'],
      fullText: '费大厨辣椒炒肉\n擂辣椒皮蛋',
    })
    expect(deleteTempFile).toHaveBeenCalledWith('cloud://tmp/1.jpg')

    deleteTempFile.mockClear()
    const quotaHit = await createImageOcrHandler({
      getOpenId: () => 'u1',
      getOcrConfig: () => ({ secretId: 'id', secretKey: 'key', region: 'ap-guangzhou', dailyBudgetLimit: 10 }),
      consumeQuota: async () => ({ allowed: false, count: 10, limit: 10 }),
      downloadTempFile: vi.fn(),
      deleteTempFile,
      recognizePrintedText: vi.fn(),
    })({ fileId: 'cloud://tmp/2.jpg' })
    expect(quotaHit.status).toBe('quota_exceeded')
    expect(deleteTempFile).toHaveBeenCalledWith('cloud://tmp/2.jpg')

    deleteTempFile.mockClear()
    const unconfigured = await createImageOcrHandler({
      getOpenId: () => 'u1',
      getOcrConfig: () => undefined,
      consumeQuota: vi.fn(),
      downloadTempFile: vi.fn(),
      deleteTempFile,
      recognizePrintedText: vi.fn(),
    })({ fileId: 'cloud://tmp/3.jpg' })
    expect(unconfigured).toMatchObject({ status: 'unavailable', reason: 'OCR_NOT_CONFIGURED' })
    expect(deleteTempFile).toHaveBeenCalledWith('cloud://tmp/3.jpg')

    const noText = await createTencentOcrClient({
      config: { secretId: 'ak-id', secretKey: 'ak-secret', region: 'ap-guangzhou', dailyBudgetLimit: 30 },
      postJson: async () => ({
        ok: true,
        statusCode: 200,
        json: async () => ({ Response: { Error: { Code: 'FailedOperation.ImageNoText', Message: 'no text' } } }),
      }),
    }).recognizePrintedText('abc')
    expect(noText).toEqual([])

    const failedProvider = createTencentOcrClient({
      config: { secretId: 'ak-id', secretKey: 'super-secret-key', region: 'ap-guangzhou', dailyBudgetLimit: 30 },
      postJson: async () => ({
        ok: true,
        statusCode: 200,
        json: async () => ({ Response: { Error: { Code: 'AuthFailure.SignatureFailure', Message: 'bad sig super-secret-key' } } }),
      }),
    })
    await expect(failedProvider.recognizePrintedText('abc')).rejects.toMatchObject({
      name: 'OcrError',
      code: 'OCR_PROVIDER_ERROR',
      providerCode: 'AuthFailure.SignatureFailure',
    })
    const caught = await failedProvider.recognizePrintedText('abc').catch((error: unknown) => error)
    expect(caught).toBeInstanceOf(OcrError)
    expect((caught as OcrError).message).not.toContain('super-secret-key')
  })
})
