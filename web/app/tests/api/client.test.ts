/** @fileoverview 验证 HTTP 客户端的信封解包、令牌刷新重试、取消处理与字节下载行为。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  BizError,
  TransportError,
  configureApiClient,
  request,
  requestBytes,
  requestData,
} from '@/api/client'

/**
 * 构造 JSON 格式的模拟 HTTP 响应。
 * @param body 响应体对象
 * @param status HTTP 状态码
 */
function envelope(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const ok = { code: 0, message: 'ok', data: { id: 1 }, trace_id: 't1' }

let fetchMock: ReturnType<typeof vi.fn>

/** 创建可由外部手动决议的延迟承诺对象。 */
function deferred<T>() {
  let settle: ((value: T) => void) | null = null
  const promise = new Promise<T>((resolve) => {
    settle = resolve
  })
  return {
    promise,
    /**
     * 以指定结果完成延迟承诺。
     * @param value 决议值
     */
    resolve(value: T): void {
      if (settle === null) throw new Error('deferred 尚未初始化')
      settle(value)
    },
  }
}

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  configureApiClient({
    getToken: () => 'tok',
    getSessionIdentity: () => null,
    onRefresh: () => Promise.resolve(false),
    onUnauthorized: () => undefined,
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** 通用请求与认证重试契约。 */
describe('request', () => {
  /** 验证成功响应会解包并返回业务数据。 */
  it('解包信封只返回 data', async () => {
    fetchMock.mockResolvedValue(envelope(ok))
    await expect(request('/x')).resolves.toEqual({ id: 1 })
  })

  /** 验证默认超时预算与显式长超时配置均可生效。 */
  it('默认使用20秒预算，显式MCP预算45秒不会重试', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    fetchMock.mockResolvedValue(envelope(ok))
    await request('/x')
    expect(timeout).toHaveBeenLastCalledWith(20_000)
    fetchMock.mockResolvedValue(envelope(ok))
    await request('/x', { timeoutMs: 45_000 })
    expect(timeout).toHaveBeenLastCalledWith(45_000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  /** 验证默认请求使用认证服务前缀。 */
  it('请求打到 auth 前缀上', async () => {
    fetchMock.mockResolvedValue(envelope(ok))
    await request('/sessions')
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/auth/sessions')
  })

  /** 验证非匿名请求自动附带访问令牌。 */
  it('注入 Bearer 令牌', async () => {
    fetchMock.mockResolvedValue(envelope(ok))
    await request('/x')
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect((init.headers as Record<string, string>).Authorization).toBe(
      'Bearer tok',
    )
  })

  /** 验证匿名请求不附带访问令牌。 */
  it('anonymous 时不注入令牌', async () => {
    fetchMock.mockResolvedValue(envelope(ok))
    await request('/x', { anonymous: true })
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect(
      (init.headers as Record<string, string>).Authorization,
    ).toBeUndefined()
  })

  /** 验证显式凭据会覆盖本次请求的认证令牌。 */
  it('显式凭据只覆盖本次请求的 Bearer', async () => {
    fetchMock.mockResolvedValue(envelope(ok))
    await request('/sessions:from-api-key', {
      method: 'POST',
      credentialOverride: { bearerToken: 'dtk_prefix_secret' },
    })
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect((init.headers as Record<string, string>).Authorization).toBe(
      'Bearer dtk_prefix_secret',
    )
  })

  /** 验证查询参数中的未定义字段会被剔除。 */
  it('query 里的 undefined 被丢掉', async () => {
    fetchMock.mockResolvedValue(envelope(ok))
    await request('/x', { query: { a: 1, b: undefined } })
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/auth/x?a=1')
  })

  /** 验证无内容响应直接返回空值。 */
  it('204 返回 null 而不是尝试解 JSON', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
    await expect(request('/x', { method: 'DELETE' })).resolves.toBeNull()
  })

  /** 验证错误状态信封转换为含错误码与链路标识的业务错误。 */
  it('非 2xx 抛 BizError 并带上错误码与 trace', async () => {
    fetchMock.mockResolvedValue(
      envelope(
        { code: 40106, message: '没有权限', data: null, trace_id: 'tr' },
        403,
      ),
    )
    await expect(request('/x')).rejects.toMatchObject({
      name: 'BizError',
      code: 40106,
      status: 403,
      traceId: 'tr',
    })
  })

  /** 验证成功状态码但业务码非零时仍抛出业务错误。 */
  it('HTTP 200 但信封 code 非 0 同样是业务错误', async () => {
    fetchMock.mockResolvedValue(
      envelope({ code: 40001, message: '参数错', data: null, trace_id: 't' }),
    )
    await expect(request('/x')).rejects.toBeInstanceOf(BizError)
  })

  /** 验证非 JSON 响应体抛出传输错误。 */
  it('响应不是 JSON 时抛 TransportError', async () => {
    fetchMock.mockResolvedValue(new Response('<html>', { status: 502 }))
    await expect(request('/x')).rejects.toBeInstanceOf(TransportError)
  })

  /** 验证网关返回非 JSON 413 时提示请求体超限。 */
  it('网关返回非 JSON 413 时提示请求体超限而非格式异常', async () => {
    fetchMock.mockResolvedValue(
      new Response('<html>413 Request Entity Too Large</html>', {
        status: 413,
      }),
    )
    await expect(request('/x')).rejects.toMatchObject({
      name: 'TransportError',
      status: 413,
      message: '请求体超出大小上限，请缩小后重试',
    })
  })

  /** 验证网络请求异常转换为状态为零的传输错误。 */
  it('网络不可达时抛 TransportError', async () => {
    fetchMock.mockRejectedValue(new TypeError('failed'))
    await expect(request('/x')).rejects.toMatchObject({
      name: 'TransportError',
      status: 0,
    })
  })

  /** 验证未授权响应先尝试刷新令牌并重试一次。 */
  it('401 时先刷新再重试一次，成功则返回重试的结果', async () => {
    const onRefresh = vi.fn().mockResolvedValue(true)
    configureApiClient({ onRefresh })
    fetchMock
      .mockResolvedValueOnce(
        envelope(
          { code: 40102, message: '过期', data: null, trace_id: 't' },
          401,
        ),
      )
      .mockResolvedValueOnce(envelope(ok))
    await expect(request('/x')).resolves.toEqual({ id: 1 })
    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  /** 验证令牌已变化后的延迟未授权响应不触发刷新或登出。 */
  it('旧请求的 401 晚到时不刷新也不退出新会话', async () => {
    const response = deferred<Response>()
    let token = 'old-token'
    const onRefresh = vi.fn().mockResolvedValue(false)
    const onUnauthorized = vi.fn()
    configureApiClient({
      getToken: () => token,
      onRefresh,
      onUnauthorized,
    })
    fetchMock.mockReturnValue(response.promise)

    const running = request('/x')
    token = 'new-token'
    response.resolve(
      envelope(
        { code: 40102, message: '过期', data: null, trace_id: 't' },
        401,
      ),
    )

    await expect(running).rejects.toBeInstanceOf(BizError)
    expect(onRefresh).not.toHaveBeenCalled()
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  /** 验证刷新失败时触发登出且不再发起重试。 */
  it('刷新失败才触发登出，且不再重试', async () => {
    const onUnauthorized = vi.fn()
    configureApiClient({
      onRefresh: () => Promise.resolve(false),
      onUnauthorized,
    })
    fetchMock.mockResolvedValue(
      envelope(
        { code: 40102, message: '过期', data: null, trace_id: 't' },
        401,
      ),
    )
    await expect(request('/x')).rejects.toBeInstanceOf(BizError)
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  /** 验证匿名请求返回未授权时不触发刷新。 */
  it('anonymous 的 401 不触发刷新，避免刷新自身递归', async () => {
    const onRefresh = vi.fn()
    configureApiClient({ onRefresh })
    fetchMock.mockResolvedValue(
      envelope(
        { code: 40101, message: '密码错', data: null, trace_id: 't' },
        401,
      ),
    )
    await expect(request('/x', { anonymous: true })).rejects.toBeInstanceOf(
      BizError,
    )
    expect(onRefresh).not.toHaveBeenCalled()
  })

  /** 验证使用显式凭据的未授权响应不触发刷新或登出。 */
  it('显式凭据的 401 不触发普通刷新与登出', async () => {
    const onRefresh = vi.fn()
    const onUnauthorized = vi.fn()
    configureApiClient({ onRefresh, onUnauthorized })
    fetchMock.mockResolvedValue(
      envelope(
        { code: 40102, message: '密钥无效', data: null, trace_id: 't' },
        401,
      ),
    )

    await expect(
      request('/sessions:from-api-key', {
        method: 'POST',
        credentialOverride: { bearerToken: 'dtk_prefix_secret' },
      }),
    ).rejects.toBeInstanceOf(BizError)
    expect(onRefresh).not.toHaveBeenCalled()
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  /** 验证外部取消信号触发时原样抛出取消原因。 */
  it('外部取消信号中止请求时按取消原因抛出，不误判为网络断连', async () => {
    const controller = new AbortController()
    const customFetch = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              const reason: unknown = init.signal?.reason
              reject(
                reason instanceof Error
                  ? reason
                  : new DOMException('已取消', 'AbortError'),
              )
            },
            { once: true },
          )
        }),
    )
    vi.stubGlobal('fetch', customFetch)

    const running = request('/x', { signal: controller.signal })
    controller.abort()

    const caught = await running.catch((error: unknown) => error)
    expect(caught).not.toBeInstanceOf(TransportError)
    expect(caught).toBe(controller.signal.reason)
  })

  /** 验证传入已中止信号时直接抛出取消原因且不发请求。 */
  it('已中止的外部取消信号直接按取消原因抛出且不发起网络请求', async () => {
    const controller = new AbortController()
    controller.abort(new DOMException('已取消', 'AbortError'))

    const caught = await request('/x', { signal: controller.signal }).catch(
      (error: unknown) => error,
    )

    expect(caught).toBe(controller.signal.reason)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  /** 验证同会话主体已刷新令牌时迟到的未授权响应直接使用新令牌重试。 */
  it('同会话主体并发请求已完成刷新后，后返回的 401 直接用新令牌重试一次', async () => {
    const firstResponse = deferred<Response>()
    let token = 'old-token'
    const onRefresh = vi.fn().mockResolvedValue(true)
    const onUnauthorized = vi.fn()
    configureApiClient({
      getToken: () => token,
      getSessionIdentity: () => '0:u1',
      onRefresh,
      onUnauthorized,
    })
    fetchMock
      .mockReturnValueOnce(firstResponse.promise)
      .mockResolvedValueOnce(envelope(ok))

    const running = request('/x')
    token = 'new-token'
    firstResponse.resolve(
      envelope(
        { code: 40102, message: '过期', data: null, trace_id: 't' },
        401,
      ),
    )

    await expect(running).resolves.toEqual({ id: 1 })
    expect(onRefresh).not.toHaveBeenCalled()
    expect(onUnauthorized).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const retryInit = fetchMock.mock.calls[1]?.[1] as RequestInit
    expect((retryInit.headers as Record<string, string>).Authorization).toBe(
      'Bearer new-token',
    )
  })

  /** 验证同会话主体使用新令牌重试仍未授权时停止重试。 */
  it('同会话主体使用新令牌重试仍返回 401 时不再循环重试', async () => {
    const firstResponse = deferred<Response>()
    let token = 'old-token'
    const onRefresh = vi.fn().mockResolvedValue(true)
    configureApiClient({
      getToken: () => token,
      getSessionIdentity: () => '0:u1',
      onRefresh,
    })
    fetchMock
      .mockReturnValueOnce(firstResponse.promise)
      .mockResolvedValueOnce(
        envelope(
          { code: 40102, message: '仍未授权', data: null, trace_id: 't2' },
          401,
        ),
      )

    const running = request('/x')
    token = 'new-token'
    firstResponse.resolve(
      envelope(
        { code: 40102, message: '过期', data: null, trace_id: 't1' },
        401,
      ),
    )

    await expect(running).rejects.toBeInstanceOf(BizError)
    expect(onRefresh).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  /** 验证会话主体已切换后旧未授权响应不影响新会话。 */
  it('不同会话主体的旧 401 晚到时不重试也不退出新会话', async () => {
    const firstResponse = deferred<Response>()
    let token = 'user-a-token'
    let session = '0:user-a'
    const onRefresh = vi.fn().mockResolvedValue(true)
    const onUnauthorized = vi.fn()
    configureApiClient({
      getToken: () => token,
      getSessionIdentity: () => session,
      onRefresh,
      onUnauthorized,
    })
    fetchMock.mockReturnValueOnce(firstResponse.promise)

    const running = request('/x')
    token = 'user-b-token'
    session = '1:user-b'
    firstResponse.resolve(
      envelope(
        { code: 40102, message: '过期', data: null, trace_id: 't' },
        401,
      ),
    )

    await expect(running).rejects.toBeInstanceOf(BizError)
    expect(onRefresh).not.toHaveBeenCalled()
    expect(onUnauthorized).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

/** 响应信封与网关错误校验契约。 */
describe('信封校验', () => {
  /** 验证读取响应体超时报超时错误并保留响应状态码。 */
  it('读响应体时超时报超时，不报格式异常', async () => {
    const response = new Response('{}')
    vi.spyOn(response, 'json').mockRejectedValue(
      new DOMException('timed out', 'TimeoutError'),
    )
    fetchMock.mockResolvedValue(response)

    const caught = await request('/x').catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(TransportError)
    expect((caught as TransportError).message).toBe('请求超时，请稍后重试')
    expect((caught as TransportError).status).toBe(200)
  })

  /** 验证读取响应体时被外部中止会原样抛出取消原因。 */
  it('读响应体时外部信号取消，原样抛出取消原因而不是格式异常', async () => {
    const controller = new AbortController()
    const response = new Response('{}')
    vi.spyOn(response, 'json').mockImplementation(() => {
      controller.abort()
      const reason: unknown = controller.signal.reason
      return Promise.reject(
        reason instanceof Error
          ? reason
          : new DOMException('已取消', 'AbortError'),
      )
    })
    fetchMock.mockResolvedValue(response)

    const caught = await request('/x', { signal: controller.signal }).catch(
      (error: unknown) => error,
    )

    expect(caught).toBe(controller.signal.reason)
  })

  /** 验证不符合信封结构的 JSON 响应被判为格式异常。 */
  it('不是信封形状的 JSON 一律判格式异常', async () => {
    fetchMock.mockResolvedValue(envelope({ detail: 'Not Found' }, 404))
    await expect(request('/x')).rejects.toBeInstanceOf(TransportError)
  })

  /** 验证非 JSON 错误页被判为服务端响应格式异常。 */
  it('响应根本不是 JSON 时也判格式异常', async () => {
    fetchMock.mockResolvedValue(
      new Response('<html>502</html>', { status: 502 }),
    )
    await expect(request('/x')).rejects.toThrow('服务端响应格式异常')
  })

  /** 验证常见网关错误状态码映射为对应可读提示。 */
  it.each([
    [403, '没有权限执行该操作'],
    [429, '请求过于频繁，请稍后再试'],
    [503, '服务暂不可用或请求过于频繁，请稍后再试'],
  ])('网关 %i 的 HTML 页按状态码说人话', async (status, message) => {
    fetchMock.mockResolvedValue(new Response('<html>nginx</html>', { status }))
    const caught: unknown = await request('/x').catch((error: unknown) => error)
    expect(caught).toBeInstanceOf(TransportError)
    expect((caught as TransportError).message).toBe(message)
    expect((caught as TransportError).status).toBe(status)
  })

  /** 验证缺少链路标识的响应不视为合法信封。 */
  it('缺 trace_id 的响应不算信封——链路 id 是必填项', async () => {
    fetchMock.mockResolvedValue(envelope({ code: 0, message: 'ok', data: {} }))
    await expect(request('/x')).rejects.toBeInstanceOf(TransportError)
  })

  /** 验证数组与原始值 JSON 响应均判为格式异常。 */
  it.each([
    ['数组', []],
    ['空值', null],
    ['原始数值', 42],
  ])('响应 JSON 为%s时判格式异常', async (_label, payload) => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    await expect(request('/x')).rejects.toBeInstanceOf(TransportError)
  })

  /** 验证合法冻结信封直接解包返回原数据引用且不篡改信封。 */
  it('合法信封直接解包返回原 data 引用而不篡改信封对象', async () => {
    const payload = Object.freeze({ id: 7 })
    const raw = Object.freeze({
      code: 0,
      message: 'ok',
      data: payload,
      trace_id: 't-direct',
    })
    const response = new Response('{}', {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
    vi.spyOn(response, 'json').mockResolvedValue(raw)
    fetchMock.mockResolvedValue(response)

    await expect(request('/x')).resolves.toBe(payload)
  })
})

/** 非空业务数据请求辅助函数契约。 */
describe('requestData', () => {
  /** 验证包含非空数据时原样返回。 */
  it('有 data 时原样返回', async () => {
    fetchMock.mockResolvedValue(envelope(ok))
    await expect(requestData('/x')).resolves.toEqual({ id: 1 })
  })

  /** 验证无响应体状态抛出未返回数据错误。 */
  it('204 无 body 时报错，而不是把 null 当对象往下传', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
    await expect(requestData('/x')).rejects.toThrow('服务端未返回数据')
  })

  /** 验证信封数据为空值时抛出传输错误。 */
  it('信封里 data 是 null 时同样报错', async () => {
    fetchMock.mockResolvedValue(envelope({ ...ok, data: null }))
    await expect(requestData('/x')).rejects.toBeInstanceOf(TransportError)
  })

  /** 验证信封缺少数据字段时抛出未返回数据错误。 */
  it('信封里缺少 data（undefined）时同样报错', async () => {
    fetchMock.mockResolvedValue(
      envelope({ code: 0, message: 'ok', trace_id: 't1' }),
    )
    await expect(requestData('/x')).rejects.toThrow('服务端未返回数据')
  })
})

/** 二进制文件下载请求契约。 */
describe('取字节', () => {
  /** 验证下载请求附带认证令牌并返回二进制数据。 */
  it('回的是 Blob 而不是信封', async () => {
    fetchMock.mockResolvedValue(
      new Response(new Blob(['JPEGISH']), {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg' },
      }),
    )

    const made = await requestBytes('/documents/d1/figures/f1')

    expect(await made.text()).toBe('JPEGISH')
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    const headers = init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer tok')
  })

  /** 验证下载遇到未授权响应时先刷新令牌再重试一次。 */
  it('401 时先刷新再重试一次', async () => {
    configureApiClient({ onRefresh: () => Promise.resolve(true) })
    fetchMock
      .mockResolvedValueOnce(new Response('', { status: 401 }))
      .mockResolvedValueOnce(new Response(new Blob(['second'])))

    const made = await requestBytes('/documents/d1/figures/f1')

    expect(await made.text()).toBe('second')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  /** 验证令牌变化后迟到的未授权下载响应不影响新会话。 */
  it('取字节的旧 401 晚到时不碰新会话', async () => {
    const response = deferred<Response>()
    let token = 'old-token'
    const onRefresh = vi.fn().mockResolvedValue(false)
    const onUnauthorized = vi.fn()
    configureApiClient({
      getToken: () => token,
      onRefresh,
      onUnauthorized,
    })
    fetchMock.mockReturnValue(response.promise)

    const running = requestBytes('/documents/d1/figures/f1')
    token = 'new-token'
    response.resolve(new Response('', { status: 401 }))

    await expect(running).rejects.toBeInstanceOf(TransportError)
    expect(onRefresh).not.toHaveBeenCalled()
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  /** 验证下载刷新失败时通知会话过期。 */
  it('刷新也失败时把会话过期报上去', async () => {
    const seen: string[] = []
    configureApiClient({
      onRefresh: () => Promise.resolve(false),
      onUnauthorized: () => seen.push('out'),
    })
    fetchMock.mockResolvedValue(new Response('', { status: 401 }))

    await expect(requestBytes('/x')).rejects.toBeInstanceOf(TransportError)
    expect(seen).toEqual(['out'])
  })

  /** 验证读取字节流超时时抛出带状态码的超时错误。 */
  it('读字节时超时报超时', async () => {
    const response = new Response(
      new ReadableStream<Uint8Array>({
        /**
         * 立即以超时异常终止流。
         * @param controller 可读流控制器
         */
        start(controller) {
          controller.error(new DOMException('timed out', 'TimeoutError'))
        },
      }),
    )
    fetchMock.mockResolvedValue(response)

    const caught = await requestBytes('/x').catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(TransportError)
    expect((caught as TransportError).message).toBe('请求超时，请稍后重试')
    expect((caught as TransportError).status).toBe(200)
  })

  /** 验证读取字节流被取消时原样抛出取消错误。 */
  it('读字节时被调用方中止，原样抛出', async () => {
    const aborted = new DOMException('aborted', 'AbortError')
    const response = new Response(
      new ReadableStream<Uint8Array>({
        /**
         * 立即以取消异常终止流。
         * @param controller 可读流控制器
         */
        start(controller) {
          controller.error(aborted)
        },
      }),
    )
    fetchMock.mockResolvedValue(response)

    await expect(requestBytes('/x')).rejects.toBe(aborted)
  })

  /** 验证非成功状态码抛出传输错误。 */
  it('非 2xx 一律抛，不把错误页当成图', async () => {
    fetchMock.mockResolvedValue(
      new Response('<html>403</html>', {
        status: 403,
      }),
    )

    await expect(requestBytes('/x')).rejects.toBeInstanceOf(TransportError)
  })

  /** 验证失败响应携带标准信封时透传业务错误详情。 */
  it('⚠ 拒绝里带信封时，把后端写给用户的那句话原样抛上去', async () => {
    fetchMock.mockResolvedValue(
      envelope(
        {
          code: 42303,
          message: '这份文档来自外部系统，没有可看的原件',
          data: null,
          trace_id: 't9',
        },
        404,
      ),
    )

    const caught = await requestBytes('/documents/d1/raw').catch(
      (error: unknown) => error,
    )

    expect(caught).toBeInstanceOf(BizError)
    if (!(caught instanceof BizError)) throw new Error('缺少业务错误')
    expect(caught.code).toBe(42303)
    expect(caught.message).toBe('这份文档来自外部系统，没有可看的原件')
    expect(caught.status).toBe(404)
    expect(caught.traceId).toBe('t9')
  })

  /** 验证失败响应不符合信封格式时返回通用下载失败提示。 */
  it('body 不是信封时退回通用话，而不是把网关的错误页当成正文', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ detail: 'nginx' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      }),
    )

    const caught = await requestBytes('/x').catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(TransportError)
    if (!(caught instanceof TransportError)) throw new Error('缺少传输错误')
    expect(caught.message).toBe('文件下载失败')
  })
})
