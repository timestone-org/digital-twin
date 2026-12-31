/** @fileoverview 验证 API 密钥接口的请求路径、方法、请求体与查询参数处理。 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import * as apiKeys from '@/api/apiKeys'

/**
 * 模拟返回指定业务数据的成功响应。
 * @param data 模拟响应载荷
 */
function stubFetch(data: unknown): ReturnType<typeof vi.fn> {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(
      new Response(
        JSON.stringify({ code: 0, message: 'ok', data, trace_id: 't' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/**
 * 获取模拟请求收到的首个目标地址。
 * @param fetchMock 模拟请求函数
 */
function calledUrl(fetchMock: ReturnType<typeof vi.fn>): string {
  return String(fetchMock.mock.calls[0]?.[0])
}

/**
 * 获取模拟请求收到的首个配置对象。
 * @param fetchMock 模拟请求函数
 */
function calledInit(
  fetchMock: ReturnType<typeof vi.fn>,
): RequestInit | undefined {
  return fetchMock.mock.calls[0]?.[1] as RequestInit | undefined
}

/**
 * 获取模拟请求发送的字符串请求体。
 * @param fetchMock 模拟请求函数
 */
function calledBody(fetchMock: ReturnType<typeof vi.fn>): string {
  const body = calledInit(fetchMock)?.body
  return typeof body === 'string' ? body : ''
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** API 密钥接口契约。 */
describe('API 密钥接口', () => {
  /** 验证列表接口将筛选条件与分页参数编码为查询参数。 */
  it('列表打 /api-keys 并把筛选拼进 query', async () => {
    const fetchMock = stubFetch({ items: [], page: 1, size: 20, total: 0 })
    await apiKeys.listApiKeys({
      user_id: 'u1',
      should_include_revoked: true,
      page: 2,
    })
    const url = calledUrl(fetchMock)
    expect(url).toContain('/api-keys')
    expect(url).toContain('user_id=u1')
    expect(url).toContain('should_include_revoked=true')
    expect(url).toContain('page=2')
  })

  /** 验证未设置的筛选字段不会出现在查询参数中。 */
  it('undefined 的筛选不进 query——`?x=undefined` 在后端是个字符串', async () => {
    const fetchMock = stubFetch({ items: [], page: 1, size: 20, total: 0 })
    await apiKeys.listApiKeys({ should_include_revoked: undefined })
    expect(calledUrl(fetchMock)).not.toContain('should_include_revoked')
  })

  /** 验证签发接口使用 POST 并保留空过期天数字段。 */
  it('签发是 POST，且 expires_in_days 原样送出（null 要送出去）', async () => {
    const fetchMock = stubFetch({ api_key: {}, secret: 'dtk_x_y' })
    await apiKeys.issueApiKey({
      user_id: 'u1',
      name: '第三方',
      expires_in_days: null,
    })
    expect(calledInit(fetchMock)?.method).toBe('POST')
    expect(calledBody(fetchMock)).toContain('"expires_in_days":null')
  })

  /** 验证吊销接口使用动作端点与 POST 方法。 */
  it('吊销走 `:revoke` 动作端点，不是 DELETE', async () => {
    const fetchMock = stubFetch({ id: 'k1' })
    await apiKeys.revokeApiKey('k1')
    expect(calledUrl(fetchMock)).toContain('/api-keys/k1:revoke')
    expect(calledInit(fetchMock)?.method).toBe('POST')
  })
})
