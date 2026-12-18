/**
 * @fileoverview 原生 fetch 封装：注入令牌、解统一信封、401 先刷新再重试一次。
 *
 * ⚠ 信封里的 `code` 与 HTTP 状态码**都要看**：状态码给基础设施（重试、告警、
 * `response.ok`），`code` 给业务分支。前端一律按 `code` 分支，绝不按 message。
 */

import type { ApiEnvelope, FieldError } from '@dt/contracts'
import { SUCCESS_CODE } from '@dt/contracts'

import { isAiApiPath } from '@/config/aiFeatures'
import { AI_ENABLED, AUTH_BASE_URL, REQUEST_TIMEOUT_MS } from '@/config/app'
import { ByteTransfer } from './byteTransfer'
import { sameRequestOwner } from './requestOwner'

/** 业务错误：HTTP 2xx 之外或信封 code 非 0。 */
export class BizError extends Error {
  readonly code: number
  readonly status: number
  readonly traceId: string
  /**
   * 信封里的字段级说明。
   * ⚠ 有几条拒绝的**具体内容只在这里**：删列被公式引用时，后端把引用它的
   * 那几列逐条摊在 `details` 里，`message` 只说得出一个条数。丢掉它，二次
   * 确认就只能问「仍然删吗」，答不出「会坏掉哪几条公式」。
   */
  readonly details: readonly FieldError[]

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

/** 传输层错误：网络不可达、超时、响应不是 JSON。 */
export class TransportError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'TransportError'
    this.status = status
  }
}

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

/** 注入运行时钩子。auth store 创建时调用一次。 */
export function configureApiClient(next: Partial<ClientHooks>): void {
  hooks = { ...hooks, ...next }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | undefined
  body?: unknown
  query?: Record<string, string | number | boolean | undefined> | undefined
  /**
   * 后端服务前缀，缺省打 auth-server。
   * ⚠ 取值只从 `config/app.ts` 的常量里来，不在调用处拼字符串——前缀是边缘的
   * 路由键，写歪一个字符会被反代兜底成前端静态资源，拿到的是一段 HTML。
   */
  baseUrl?: string | undefined
  /** 跳过令牌注入与 401 重试（登录、刷新自己走这条）。 */
  anonymous?: boolean | undefined
  signal?: AbortSignal | undefined
  /** 普通请求的总时限或文件传输的空闲时限，单位毫秒。 */
  timeoutMs?: number | undefined
  /** 附加请求头，如 `Idempotency-Key`。不许在这里塞 Authorization。 */
  headers?: Record<string, string> | undefined
  /**
   * 仅给凭据交换这类引导请求使用。它覆盖当前会话 Bearer，且 401 不触发普通
   * refresh/logout 链路，避免拿 API Key 交换失败时误登出同源的正常用户。
   */
  credentialOverride?: { bearerToken: string } | undefined
}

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

/** 匿名请求无 Bearer；显式引导凭据优先于当前会话。 */
function bearerToken(options: RequestOptions): string | null {
  if (options.anonymous) return null
  return options.credentialOverride?.bearerToken ?? hooks.getToken()
}

/** 取回的错误是不是超时信号；响应体读取阶段同样会被它中断。 */
function isTimeout(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'TimeoutError'
}

/** 取回的错误是不是中止信号。 */
function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

/** 取外部取消信号的中止原因；缺少 reason 时回退到标准 AbortError。 */
function abortReason(signal: AbortSignal, fallback?: unknown): unknown {
  if (signal.reason !== undefined) return signal.reason
  return fallback instanceof Error
    ? fallback
    : new DOMException('请求已取消', 'AbortError')
}

/**
 * 超时的传输层错误。
 * @param status 响应头已到时的 HTTP 状态码，还没到时给 0
 */
function timeoutError(status: number): TransportError {
  return new TransportError(status, '请求超时，请稍后重试')
}

/**
 * 校验响应体确实是统一信封。
 * ⚠ 不用 `as` 断言：反代挂了会返回一段 HTML 或别的形状的 JSON，断言会让它
 * 一路流进业务层，最后崩在某个深层组件里，而不是在这里报「格式异常」。
 * @param body 已解析的 JSON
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

/** 网关自己回的非信封错误页（鉴权拒绝、限流）按状态码给出的说法。 */
const GATEWAY_STATUS_TEXT: Readonly<Record<number, string>> = {
  401: '登录状态已失效，请重新登录',
  403: '没有权限执行该操作',
  413: '请求体超出大小上限，请缩小后重试',
  429: '请求过于频繁，请稍后再试',
  503: '服务暂不可用或请求过于频繁，请稍后再试',
}

function malformedError(status: number): TransportError {
  return new TransportError(
    status,
    GATEWAY_STATUS_TEXT[status] ?? '服务端响应格式异常',
  )
}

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
  // HTTP 信封唯一一处对后端数据的断言：形状由 openapi 契约测试锁，见
  // app/tests/contract/openapi-shapes.contract.spec.ts。调用侧一律不许再断言。
  return { ...body, data: body.data as T }
}

function requestSignal(options: RequestOptions): AbortSignal {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS)
  return options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
}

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

async function send(
  path: string,
  options: RequestOptions,
  token: string | null,
  byteSignal?: AbortSignal,
): Promise<Response> {
  // ⚠ 外部已取消时直接按取消抛出，避免发出无用请求或被误判为网络断连。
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
 * 取信封里的字段级说明。
 * ⚠ 逐条筛形状而不是整块透传：`isEnvelope` 只认得 code / message / trace_id
 * 三个键，`details` 是什么样它一概不知。原样交出去，某个缺字段的条目会崩在
 * 二次确认的文案拼接里，而那里离真正的原因已经很远。
 * @param body 已确认是信封的响应体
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
 * 发一个请求并解包。
 * ⚠ 401 时先尝试刷新令牌再重试一次；刷新也失败才交给 onUnauthorized——
 * 会话过期与网络抖动必须区分，否则抖一下就把人踢下线。
 * @param path 相对 auth 前缀的路径
 * @param options 方法、请求体、query、是否匿名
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

/** 只在原账号的首个 401 上续期或复试一次。 */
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
    // ⚠ 并发请求之一已为同一会话主体换出新令牌：直接用新令牌重试一次，不再重复刷新。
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

function discardBody(response: Response): void {
  // 已选定续期结果，释放被替代响应占用的连接。
  void response.body?.cancel().catch(() => undefined)
}

/**
 * 取一段**字节**而不是信封。
 *
 * ⚠ 有这一条是因为 `<img src>` 带不上 `Authorization`：浏览器给图片请求发不了
 * 自定义头，而知识库的图不匿名可读（走的是同一条要认人的 API 前缀）。直接把
 * 端点地址写进 `src` 的表现是**整张图 401、界面上一个碎图标**，而且不报错。
 * 取回来的 Blob 由调用方转成 object URL，并在卸载时 revoke。
 *
 * ⚠ 401 的重试与 `request` 同一条口径：抖一下不该把人踢下线。
 * 等响应和两次收到字节之间分别限时，持续传输可超过这个时长。
 * @param path 相对前缀的路径
 * @param options 前缀、query、空闲时限与中止信号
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
 * 把一个字节响应拆成 Blob；非 2xx 一律抛。
 *
 * ⚠ 失败时**先把信封里那句话读出来**再抛：这条路上的拒绝都是后端写给最终
 * 用户的（「这份文档来自外部系统，没有可看的原件」），扔掉它之后界面上只剩
 * 一句与所有失败都长得一样的通用话，用户看不出到底出了什么事。
 * body 不是信封（网关的 HTML 错误页之类）时才退回那句通用话。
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

async function readBlob(response: Response): Promise<Blob> {
  try {
    return await response.blob()
  } catch (error) {
    if (isTimeout(error)) throw timeoutError(response.status)
    throw error
  }
}

/** 失败响应体是不是一个信封；不是就给 null，由调用方退回通用话。 */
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
 * 发一个**必须带 data** 的请求。
 * ⚠ 用它而不是 `(await request(...)) as T`：断言会把 204 或空 data 当成对象放行，
 * 真正的崩溃点跑到几层之外的渲染里，看不出是接口没给数据。
 * @param path 相对 auth 前缀的路径
 * @param options 方法、请求体、query、是否匿名
 */
export async function requestData<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const data = await request<T>(path, options)
  // ⚠ 同时拦截 null 与缺省 data（undefined），避免空值渗入业务层。
  if (data == null) {
    throw new TransportError(0, '服务端未返回数据')
  }
  return data
}

/** 请求事件流，兼容同一地址上的 JSON 信封。 */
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
 * 发一个**流式**请求，把响应体逐块交出去。
 *
 * ⚠ 它**不走统一信封**：流一旦开始就没法再改状态码，所以这里只在开流之前判
 * 一次「受不受理」，之后的失败由载荷自己表达（见 ai-server 的 `error` 事件）。
 * ⚠ 它**不套 `REQUEST_TIMEOUT_MS`**：那个 20 秒是给一问一答用的，而一次模型
 * 回合可能跑几分钟。这条流的寿命由调用方的 `signal` 决定——**调用方必须在
 * 卸载时 abort**，否则组件没了而读取还在，一路写进已经销毁的状态。
 * @param path 相对前缀的路径
 * @param options 前缀、请求体、中止信号
 */
export async function* openStream(
  path: string,
  options: StreamOptions = {},
): AsyncGenerator<string> {
  const response = await sendStream(path, options)
  if (!response.ok || response.body === null) {
    // ⚠ 状态码要进这句话：它是用户唯一看得见的线索，而这几种失败的处置完全
    // 不同——400 是这次请求本身不合法（重发多少次都一样），502 是服务暂时
    // 不在（过一会儿就好）。只说「打不开」的话，两种都长成「助手坏了」
    throw new TransportError(
      response.status,
      `事件流打不开（HTTP ${response.status}）`,
    )
  }
  yield* streamChunks(response.body)
}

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
    // ⚠ 必须取消：不取消的话，调用方 abort 之后底层连接仍挂着，
    // 而服务端那边的回合会一直跑到自己结束
    await reader.cancel().catch(() => undefined)
  }
}

export interface StreamOptions {
  baseUrl?: string | undefined
  body?: unknown
  signal?: AbortSignal | undefined
}

async function sendStream(
  path: string,
  options: StreamOptions,
): Promise<Response> {
  return authorizedResponse(options, (token) =>
    fetchStream(path, options, token),
  )
}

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
    // ⚠ 中止不是故障：调用方卸载时 abort 是常态，把它当网络错会在界面上
    // 弹一条「无法连接服务器」，而其实只是用户关掉了面板
    if (options.signal?.aborted) throw abortReason(options.signal, error)
    if (isAbortError(error)) throw error
    throw new TransportError(0, '无法连接服务器，请检查网络')
  }
}
