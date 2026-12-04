import { request as httpsRequest } from 'node:https'

export interface HttpsResponse {
  statusCode?: number
  on(event: 'data', listener: (chunk: Buffer | string) => void): this
  on(event: 'end', listener: () => void): this
  on(event: 'error', listener: (error: Error) => void): this
}

export interface HttpsRequest {
  once(event: 'error', listener: (error: Error) => void): this
  end(): void
}

export type HttpsRequester = (
  url: string,
  options: { method: 'GET'; signal: AbortSignal },
  onResponse: (response: HttpsResponse) => void,
) => HttpsRequest

export type JsonFetch = (
  input: string,
  init: { signal: AbortSignal },
) => Promise<{ ok: boolean; json(): Promise<unknown> }>

export interface HttpsPostOptions {
  method: 'POST'
  headers?: Record<string, string>
  signal: AbortSignal
}

export type HttpsPostRequester = (
  url: string,
  options: HttpsPostOptions,
  onResponse: (response: HttpsResponse) => void,
) => HttpsRequest & { write(chunk: string): boolean }

export type JsonPost = (
  input: string,
  init: { headers?: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ ok: boolean; statusCode?: number; json(): Promise<unknown> }>

const nativeRequester: HttpsRequester = (url, options, onResponse) =>
  httpsRequest(url, options, onResponse as never)

const nativePostRequester: HttpsPostRequester = (url, options, onResponse) =>
  httpsRequest(url, options, onResponse as never)

const MAX_POST_RESPONSE_BYTES = 2 * 1024 * 1024

export function createHttpsJsonFetch(requester: HttpsRequester = nativeRequester): JsonFetch {
  return (input, { signal }) => new Promise((resolve, reject) => {
    const request = requester(input, { method: 'GET', signal }, response => {
      const chunks: Buffer[] = []
      response.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
      response.on('error', reject)
      response.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        resolve({
          ok: response.statusCode !== undefined && response.statusCode >= 200 && response.statusCode < 300,
          async json() { return JSON.parse(body) as unknown },
        })
      })
    })
    request.once('error', reject)
    request.end()
  })
}

export function createHttpsJsonPost(requester: HttpsPostRequester = nativePostRequester): JsonPost {
  return (input, { headers, body, signal }) => new Promise((resolve, reject) => {
    let settled = false
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    const request = requester(input, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(body, 'utf8')),
        ...headers,
      },
      signal,
    }, response => {
      const chunks: Buffer[] = []
      let totalBytes = 0
      response.on('data', chunk => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        totalBytes += buffer.byteLength
        if (totalBytes > MAX_POST_RESPONSE_BYTES) {
          fail(new Error('RESPONSE_TOO_LARGE'))
          return
        }
        chunks.push(buffer)
      })
      response.on('error', fail)
      response.on('end', () => {
        if (settled) return
        settled = true
        const text = Buffer.concat(chunks).toString('utf8')
        resolve({
          ok: response.statusCode !== undefined && response.statusCode >= 200 && response.statusCode < 300,
          statusCode: response.statusCode,
          async json() { return JSON.parse(text) as unknown },
        })
      })
    })
    request.once('error', fail)
    request.write(body)
    request.end()
  })
}
