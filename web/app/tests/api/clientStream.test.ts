/** @fileoverview 验证事件流客户端的分块读取、服务前缀、错误处理、取消语义与会话续期行为。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TransportError, configureApiClient, openStream } from '@/api/client'

/**
 * 构造按分块输出的模拟事件流响应。
 * @param chunks 待写入的数据分块列表
 * @param status HTTP 响应状态码
 */
function streaming(chunks: string[], status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    /**
     * 依次写入模拟分块并关闭流。
     * @param controller 可读流控制器
     */
    start(controller) {
      const encoder = new TextEncoder()
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(status === 200 ? body : null, { status })
}

/**
 * 收集异步字符串流产生的全部数据分块。
 * @param stream 待消费的异步字符流
 */
async function collect(stream: AsyncGenerator<string>): Promise<string[]> {
  const seen: string[] = []
  for await (const chunk of stream) seen.push(chunk)
  return seen
}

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

let fetchMock: ReturnType<typeof vi.fn>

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

/** 事件流建立与请求构造契约。 */
describe('开流', () => {
  /** 验证事件流按顺序逐块产出文本内容。 */
  it('逐块交出去', async () => {
    fetchMock.mockResolvedValue(streaming(['event: step\n', 'data: {}\n\n']))
    const seen = await collect(openStream('/x:advance'))
    expect(seen.join('')).toBe('event: step\ndata: {}\n\n')
  })

  /** 验证事件流请求使用 POST 并携带认证令牌与流接受头。 */
  it('是 POST，带令牌，且声明只收事件流', async () => {
    fetchMock.mockResolvedValue(streaming(['a']))
    await collect(openStream('/x:advance', { body: { q: 1 } }))
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{"q":1}')
    const headers = init.headers as Record<string, string>
    expect(headers.Accept).toBe('text/event-stream')
    expect(headers.Authorization).toBe('Bearer tok')
  })

  /** 验证事件流按传入服务前缀发送至目标地址。 */
  it('按 baseUrl 打到对应的服务上', async () => {
    fetchMock.mockResolvedValue(streaming(['a']))
    await collect(openStream('/x:advance', { baseUrl: '/api/v1/assistant' }))
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/assistant/x:advance')
  })
})

/** 事件流失败、取消与续期契约。 */
describe('开不起来的时候', () => {
  /** 验证建流失败错误信息包含 HTTP 状态码。 */
  it('话里带上状态码：400 与 502 的处置完全不同', async () => {
    fetchMock.mockResolvedValue(streaming([], 400))
    await expect(collect(openStream('/x:advance'))).rejects.toThrow(
      '事件流打不开（HTTP 400）',
    )
  })

  /** 验证非成功状态码抛出传输错误。 */
  it('非 2xx 一律抛传输错，而不是交出一段空流', async () => {
    fetchMock.mockResolvedValue(streaming([], 500))
    await expect(collect(openStream('/x:advance'))).rejects.toBeInstanceOf(
      TransportError,
    )
  })

  /** 验证未授权建流响应先刷新令牌再重试一次。 */
  it('401 先刷新再重来一次', async () => {
    configureApiClient({ onRefresh: () => Promise.resolve(true) })
    fetchMock
      .mockResolvedValueOnce(streaming([], 401))
      .mockResolvedValueOnce(streaming(['ok']))
    expect(await collect(openStream('/x:advance'))).toEqual(['ok'])
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  /** 验证令牌变化后迟到的未授权响应不影响新会话。 */
  it('开流请求的旧 401 晚到时不碰新会话', async () => {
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

    const running = collect(openStream('/x:advance'))
    token = 'new-token'
    response.resolve(streaming([], 401))

    await expect(running).rejects.toBeInstanceOf(TransportError)
    expect(onRefresh).not.toHaveBeenCalled()
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  /** 验证刷新失败时触发登出回调并抛出未授权错误。 */
  it('刷不动就交给登出钩子，并把 401 如实抛出去', async () => {
    const onUnauthorized = vi.fn()
    configureApiClient({
      onRefresh: () => Promise.resolve(false),
      onUnauthorized,
    })
    fetchMock.mockResolvedValue(streaming([], 401))
    await expect(collect(openStream('/x:advance'))).rejects.toBeInstanceOf(
      TransportError,
    )
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })

  /** 验证网络不可达时抛出传输错误。 */
  it('连不上是传输错，不是一段空流', async () => {
    fetchMock.mockRejectedValue(new TypeError('failed to fetch'))
    await expect(collect(openStream('/x:advance'))).rejects.toBeInstanceOf(
      TransportError,
    )
  })

  /** 验证中止错误原样抛出而不转换为网络错误。 */
  it('中止**原样抛 AbortError**，不当成网络故障', async () => {
    fetchMock.mockRejectedValue(new DOMException('aborted', 'AbortError'))
    await expect(collect(openStream('/x:advance'))).rejects.toThrow(/aborted/)
  })

  /** 验证预先已中止的取消信号直接抛出原因且不发请求。 */
  it('已中止的外部取消信号直接抛出原因，不发起流请求', async () => {
    const controller = new AbortController()
    controller.abort(new Error('panel closed'))

    const caught = await collect(
      openStream('/x:advance', { signal: controller.signal }),
    ).catch((error: unknown) => error)

    expect(caught).toBe(controller.signal.reason)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  /** 验证续期期间会话主体变更时不以新主体令牌重试旧流请求。 */
  it('开流续期期间会话主体切换时不拿新主体令牌重试旧流请求', async () => {
    const refreshDone = deferred<boolean>()
    let token = 'user-a-token'
    let session = '0:user-a'
    const onRefresh = vi.fn(() => refreshDone.promise)
    const onUnauthorized = vi.fn()
    configureApiClient({
      getToken: () => token,
      getSessionIdentity: () => session,
      onRefresh,
      onUnauthorized,
    })
    fetchMock
      .mockResolvedValueOnce(streaming([], 401))
      .mockResolvedValueOnce(streaming(['leaked-user-b']))

    const running = collect(openStream('/x:advance'))
    await vi.waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1))
    token = 'user-b-token'
    session = '1:user-b'
    refreshDone.resolve(true)

    await expect(running).rejects.toBeInstanceOf(TransportError)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  /** 验证同会话主体已取得新令牌时直接重试未授权流请求。 */
  it('同会话主体在途已换新令牌时，开流 401 直接用新令牌重试一次', async () => {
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
      .mockResolvedValueOnce(streaming(['ok']))

    const running = collect(openStream('/x:advance'))
    token = 'new-token'
    firstResponse.resolve(streaming([], 401))

    await expect(running).resolves.toEqual(['ok'])
    expect(onRefresh).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const retryInit = fetchMock.mock.calls[1]?.[1] as RequestInit
    expect((retryInit.headers as Record<string, string>).Authorization).toBe(
      'Bearer new-token',
    )
  })
})
