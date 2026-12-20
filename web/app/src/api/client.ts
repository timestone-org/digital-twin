/** @fileoverview HTTP 请求封装，负责令牌注入、统一信封解析、鉴权续期与流式响应读取。 */

import type { ApiEnvelope, FieldError } from '@dt/contracts'
import { SUCCESS_CODE } from '@dt/contracts'

import { isAiApiPath } from '@/config/aiFeatures'
import { AI_ENABLED, AUTH_BASE_URL, REQUEST_TIMEOUT_MS } from '@/config/app'
import { ByteTransfer } from './byteTransfer'
import { sameRequestOwner } from './requestOwner'

/** 表示服务端返回的业务层错误。 */
export class BizError extends Error {
  readonly code: number
  readonly status: number
  readonly traceId: string
  /** 信封中的字段级错误明细。 */
  readonly details: readonly FieldError[]

  /**
   * 创建业务错误实例。
   * @param code 业务错误码
   * @param message 错误提示文本
   * @param status HTTP 响应状态码
   * @param traceId 链路追踪 ID
   * @param details 字段级错误明细列表
   */
  constructor(
    code: number,
    message: string,
    status: number,
    traceId: string,
    details: readonly FieldError[] = [],
  ) {
    super(message || `业务错误 code=${code}`)
    this.name = 'BizError'
    this.code = code
    this.status = status
    this.traceId = traceId
    this.details = details
  }
}

/** 表示网络、超时或响应格式异常等传输层错误。 */
export class TransportError extends Error {
  readonly status: number

  /**
   * 创建传输层错误实例。
   * @param status HTTP 响应状态码，未收到响应时为 0
   * @param message 错误提示文本
   */
  constructor(status: number, message: string) {
    super(message)
    this.name = 'TransportError'
    this.status = status
  }
}

/** 客户端运行时鉴权回调钩子集合。 */
interface ClientHooks {
  getToken: () => string | null
  getSessionIdentity: () => string | null
  onRefresh: () => Promise<boolean>
  onUnauthorized: (attemptedToken: string | null) => void
}

let hooks: ClientHooks = {
  getToken: () => null,
  getSessionIdentity: () => null,
  onRefresh: () => Promise.resolve(false),
  onUnauthorized: () => undefined,
}

/**
 * 注入 API 客户端所需的运行时鉴权钩子。
 * @param next 需要覆盖的钩子回调
 */
export function configureApiClient(next: Partial<ClientHooks>): void {
  hooks = { ...hooks, ...next }
}

/** 通用 HTTP 请求选项。 */
export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | undefined
  body?: unknown
  query?: Record<string, string | number | boolean | undefined> | undefined
  /** 目标服务 API 前缀。 */
  baseUrl?: string | undefined
  /** 是否跳过鉴权令牌注入与未授权续期。 */
  anonymous?: boolean | undefined
  signal?: AbortSignal | undefined
  /** 请求总时限或文件传输空闲时限（毫秒）。 */
  timeoutMs?: number | undefined
  /** 附加请求头。 */
  headers?: Record<string, string> | undefined
  /** 引导请求使用的临时凭据覆盖项，不触发普通会话续期与登出。 */
  credentialOverride?: { bearerToken: string } | undefined
}

/**
 * 拼接请求目标地址与查询参数。
 * @param path 相对服务前缀的路径
 * @param options 请求选项
 */
function buildUrl(path: string, options: RequestOptions): string {
  const { query } = options
  const url = `${options.baseUrl ?? AUTH_BASE_URL}${path}`
  if (!AI_ENABLED && isAiApiPath(url)) {
    throw new BizError(40003, '当前部署未启用 AI', 404, '')
  }
  if (!query) return url
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value))
  }
  const search = params.toString()
  return search ? `${url}?${search}` : url
}

/**
 * 解析当前请求应使用的 Bearer 令牌。
 * @param options 请求选项
 */
function bearerToken(options: RequestOptions): string | null {
  if (options.anonymous) return null
  return options.credentialOverride?.bearerToken ?? hooks.getToken()
}

/**
 * 判断错误是否为超时中止异常。
 * @param error 待检查的错误对象
 */
function isTimeout(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'TimeoutError'
}

/**
 * 判断错误是否为主动取消异常。
 * @param error 待检查的错误对象
 */
function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

/**
 * 提取取消信号的原因，缺失时回退为标准中止错误。
 * @param signal 已取消的信号对象
 * @param fallback 原始捕获到的异常
 */
function abortReason(signal: AbortSignal, fallback?: unknown): unknown {
  if (signal.reason !== undefined) return signal.reason
  return fallback instanceof Error
    ? fallback
    : new DOMException('请求已取消', 'AbortError')
}

/**
 * 构造表示请求超时的传输层错误。
 * @param status HTTP 响应状态码，未收到响应时为 0
 */
function timeoutError(status: number): TransportError {
  return new TransportError(status, '请求超时，请稍后重试')
}

/**
 * 校验响应体是否符合统一信封契约。
 * @param body 已解析的响应 JSON 对象
 */
function isEnvelope(body: unknown): body is ApiEnvelope<unknown> {
  if (typeof body !== 'object' || body === null) return false
  const shape: Record<string, unknown> = { ...body }
  return (
    typeof shape.code === 'number' &&
    typeof shape.message === 'string' &&
    typeof shape.trace_id === 'string'
  )
}

// 非信封响应状态码对应的默认错误提示文本
const GATEWAY_STATUS_TEXT: Readonly<Record<number, string>> = {
  401: '登录状态已失效，请重新登录',
  403: '没有权限执行该操作',
  413: '请求体超出大小上限，请缩小后重试',
  429: '请求过于频繁，请稍后再试',
  503: '服务暂不可用或请求过于频繁，请稍后再试',
}

/**
 * 构造表示响应格式异常的传输层错误。
 * @param status HTTP 响应状态码
 */
function malformedError(status: number): TransportError {
  return new TransportError(
    status,
    GATEWAY_STATUS_TEXT[status] ?? '服务端响应格式异常',
  )
}

/**
 * 解析 HTTP 响应体中的统一信封。
 * @param response HTTP 响应对象
 * @param signal 外部取消信号
 */
async function readEnvelope<T>(
  response: Response,
  signal?: AbortSignal,
): Promise<ApiEnvelope<T> | null> {
  if (response.status === 204) return null
  let body: unknown
  try {
    body = await response.json()
  } catch (error) {
    if (signal?.aborted) throw abortReason(signal, error)
    if (isTimeout(error)) throw timeoutError(response.status)
    throw malformedError(response.status)
  }
  if (!isEnvelope(body)) throw malformedError(response.status)
  return { ...body, data: body.data as T }
}

/**
 * 组合超时与外部取消信号。
 * @param options 请求选项
 */
function requestSignal(options: RequestOptions): AbortSignal {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS)
  return options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
}

/**
 * 按类型序列化请求体并补充 Content-Type 头。
 * @param body 原始请求体
 * @param headers 可变的请求头字典
 */
function serializeBody(
  body: unknown,
  headers: Record<string, string>,
): BodyInit | null {
  if (body === undefined) return null
  if (body instanceof Blob || body instanceof ArrayBuffer) {
    if (!headers['Content-Type']) {
      headers['Content-Type'] =
        body instanceof Blob && body.type
          ? body.type
          : 'application/octet-stream'
    }
    return body
  }
  if (ArrayBuffer.isView(body)) {
    if (!headers['Content-Type']) {
      headers['Content-Type'] = 'application/octet-stream'
    }
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
  }
  headers['Content-Type'] = 'application/json'
  return JSON.stringify(body)
}

/**
 * 发送单次 HTTP 请求并映射取消、超时与网络异常。
 * @param path 相对服务前缀的路径
 * @param options 请求选项
 * @param token 注入的鉴权令牌
 * @param byteSignal 字节传输专用取消信号
 */
async function send(
  path: string,
  options: RequestOptions,
  token: string | null,
  byteSignal?: AbortSignal,
): Promise<Response> {
  if (options.signal?.aborted) throw abortReason(options.signal)
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...options.headers,
  }
  const serialized = serializeBody(options.body, headers)
  if (token !== null) headers.Authorization = `Bearer ${token}`
  const signal = byteSignal ?? requestSignal(options)
  const url = buildUrl(path, options)
  try {
    return await fetch(url, {
      method: options.method ?? 'GET',
      headers,
      body: serialized,
      signal,
    })
  } catch (error) {
    if (options.signal?.aborted) throw abortReason(options.signal, error)
    if (isTimeout(error)) throw timeoutError(0)
    if (byteSignal?.aborted) throw byteSignal.reason
    if (isAbortError(error)) throw error
    throw new TransportError(0, '无法连接服务器，请检查网络')
  }
}

/**
 * 从响应信封中筛选合法的字段级错误明细。
 * @param body 已校验的响应信封对象
 */
function readDetails(body: ApiEnvelope<unknown>): FieldError[] {
  const given: unknown = body.details
  if (!Array.isArray(given)) return []
  return given.filter(
    (item): item is FieldError =>
      typeof item === 'object' &&
      item !== null &&
      typeof Reflect.get(item, 'field') === 'string' &&
      typeof Reflect.get(item, 'code') === 'string' &&
      typeof Reflect.get(item, 'message') === 'string',
  )
}

/**
 * 解包响应信封并在业务失败时抛出异常。
 * @param response HTTP 响应对象
 * @param signal 外部取消信号
 */
async function unwrap<T>(
  response: Response,
  signal?: AbortSignal,
): Promise<T | null> {
  const envelope = await readEnvelope<T>(response, signal)
  if (envelope === null) return null
  if (!response.ok || envelope.code !== SUCCESS_CODE) {
    throw new BizError(
      envelope.code,
      envelope.message,
      response.status,
      envelope.trace_id,
      readDetails(envelope),
    )
  }
  return envelope.data
}

/**
 * 发送请求并解包统一信封结果。
 * @param path 相对服务前缀的路径
 * @param options 请求配置选项
 */
export async function request<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T | null> {
  const response = await authorizedResponse(options, (token) =>
    send(path, options, token),
  )
  return unwrap<T>(response, options.signal)
}

/**
 * 发送请求并在原会话未授权时尝试续期与复试。
 * @param options 请求配置选项
 * @param attempt 使用指定令牌执行请求的函数
 * @param refresh 会话续期函数
 */
async function authorizedResponse(
  options: RequestOptions,
  attempt: (token: string | null) => Promise<Response>,
  refresh: () => Promise<boolean> = () => hooks.onRefresh(),
): Promise<Response> {
  const before = {
    token: bearerToken(options),
    session: hooks.getSessionIdentity(),
  }
  const first = await attempt(before.token)
  if (!canHandleUnauthorized(first, options)) return first
  const current = {
    token: bearerToken(options),
    session: hooks.getSessionIdentity(),
  }
  if (current.token !== before.token) {
    if (!sameRequestOwner(before, current) || current.token === null) {
      return first
    }
    discardBody(first)
    return attempt(current.token)
  }
  let renewed: boolean
  try {
    renewed = await refresh()
  } catch (error) {
    discardBody(first)
    throw error
  }
  const after = {
    token: bearerToken(options),
    session: hooks.getSessionIdentity(),
  }
  const sameOwner = sameRequestOwner(before, after)
  if (!renewed) {
    if (after.session === null || sameOwner) hooks.onUnauthorized(before.token)
    return first
  }
  if (!sameOwner) return first
  discardBody(first)
  return attempt(after.token)
}

/**
 * 判断响应是否允许进入未授权续期流程。
 * @param response HTTP 响应对象
 * @param options 请求配置选项
 */
function canHandleUnauthorized(
  response: Response,
  options: RequestOptions,
): boolean {
  return (
    response.status === 401 &&
    !options.anonymous &&
    options.credentialOverride === undefined
  )
}

/**
 * 丢弃被替代响应的响应体以释放连接资源。
 * @param response 需要丢弃主体的 HTTP 响应对象
 */
function discardBody(response: Response): void {
  void response.body?.cancel().catch(() => undefined)
}

/**
 * 请求二进制资源并以 Blob 形式返回。
 * @param path 相对服务前缀的路径
 * @param options 请求配置选项
 */
export async function requestBytes(
  path: string,
  options: RequestOptions = {},
): Promise<Blob> {
  const transfer = new ByteTransfer(
    options.timeoutMs ?? REQUEST_TIMEOUT_MS,
    options.signal,
  )
  let status = 0
  try {
    const response = await authorizedResponse(
      options,
      (token) =>
        transfer.headers((signal) => send(path, options, token, signal)),
      () => transfer.refresh(() => hooks.onRefresh()),
    )
    status = response.status
    return await unwrapBytes(transfer.monitor(response))
  } catch (error) {
    if (transfer.signal.aborted) {
      if (isTimeout(transfer.signal.reason)) throw timeoutError(status)
      throw transfer.signal.reason
    }
    throw error
  } finally {
    transfer.clear()
  }
}

/**
 * 将成功响应读取为 Blob，并在失败时尽量解析业务错误信封。
 * @param response HTTP 响应对象
 */
async function unwrapBytes(response: Response): Promise<Blob> {
  if (response.ok) return await readBlob(response)
  const envelope = await readErrorEnvelope(response)
  if (envelope === null) {
    throw new TransportError(response.status, '文件下载失败')
  }
  throw new BizError(
    envelope.code,
    envelope.message,
    response.status,
    envelope.trace_id,
    readDetails(envelope),
  )
}

/**
 * 读取二进制响应体并映射超时错误。
 * @param response HTTP 响应对象
 */
async function readBlob(response: Response): Promise<Blob> {
  try {
    return await response.blob()
  } catch (error) {
    if (isTimeout(error)) throw timeoutError(response.status)
    throw error
  }
}

/**
 * 尝试将失败响应体解析为统一信封，非信封时返回 null。
 * @param response HTTP 响应对象
 */
async function readErrorEnvelope(
  response: Response,
): Promise<ApiEnvelope<unknown> | null> {
  try {
    return await readEnvelope<unknown>(response)
  } catch {
    return null
  }
}

/**
 * 发送请求并要求响应信封必须包含非空数据载荷。
 * @param path 相对服务前缀的路径
 * @param options 请求配置选项
 */
export async function requestData<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const data = await request<T>(path, options)
  if (data == null) {
    throw new TransportError(0, '服务端未返回数据')
  }
  return data
}

/**
 * 请求事件流或同地址 JSON 信封并返回最终结果。
 * @param path 相对服务前缀的路径
 * @param options 请求配置选项
 * @param read 消费文本流并产出结果的解析函数
 */
export async function requestEventData<T>(
  path: string,
  options: RequestOptions,
  read: (chunks: AsyncIterable<string>) => Promise<T>,
): Promise<T> {
  const streaming = {
    ...options,
    headers: { ...options.headers, Accept: 'text/event-stream' },
  }
  const response = await authorizedResponse(streaming, (token) =>
    send(path, streaming, token),
  )
  const mediaType = response.headers.get('content-type')?.split(';')[0]
  if (response.ok && mediaType === 'text/event-stream' && response.body) {
    try {
      return await read(streamChunks(response.body))
    } catch (error) {
      if (isTimeout(error)) throw timeoutError(response.status)
      throw error
    }
  }
  const data = await unwrap<T>(response, options.signal)
  if (data == null)
    throw new TransportError(response.status, '服务端未返回数据')
  return data
}

/**
 * 发起流式请求并逐块产出响应文本。
 * @param path 相对服务前缀的路径
 * @param options 流式请求选项
 */
export async function* openStream(
  path: string,
  options: StreamOptions = {},
): AsyncGenerator<string> {
  const response = await sendStream(path, options)
  if (!response.ok || response.body === null) {
    throw new TransportError(
      response.status,
      `事件流打不开（HTTP ${response.status}）`,
    )
  }
  yield* streamChunks(response.body)
}

/**
 * 将字节流按文本解码并逐块产出。
 * @param body 响应体字节流
 */
async function* streamChunks(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<string> {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      if (value !== undefined) yield value
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

/** 流式请求配置选项。 */
export interface StreamOptions {
  baseUrl?: string | undefined
  body?: unknown
  signal?: AbortSignal | undefined
}

/**
 * 发起支持未授权续期的流式 HTTP 请求。
 * @param path 相对服务前缀的路径
 * @param options 流式请求选项
 */
async function sendStream(
  path: string,
  options: StreamOptions,
): Promise<Response> {
  return authorizedResponse(options, (token) =>
    fetchStream(path, options, token),
  )
}

/**
 * 执行单次事件流请求并映射中止与网络错误。
 * @param path 相对服务前缀的路径
 * @param options 流式请求选项
 * @param token 注入的鉴权令牌
 */
async function fetchStream(
  path: string,
  options: StreamOptions,
  token: string | null,
): Promise<Response> {
  if (options.signal?.aborted) throw abortReason(options.signal)
  const headers: Record<string, string> = {
    Accept: 'text/event-stream',
    'Content-Type': 'application/json',
  }
  if (token !== null) headers.Authorization = `Bearer ${token}`
  const url = buildUrl(path, options)
  try {
    return await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(options.body ?? {}),
      signal: options.signal ?? null,
    })
  } catch (error) {
    if (options.signal?.aborted) throw abortReason(options.signal, error)
    if (isAbortError(error)) throw error
    throw new TransportError(0, '无法连接服务器，请检查网络')
  }
}
