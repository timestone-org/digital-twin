/** @fileoverview 验证认证会话与用户自服务接口的请求路径、方法与认证选项。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as authApi from '@/api/auth'
import * as client from '@/api/client'

let requestMock: ReturnType<typeof vi.fn<typeof client.request>>

beforeEach(() => {
  requestMock = vi.fn<typeof client.request>().mockResolvedValue({})
  vi.spyOn(client, 'request').mockImplementation(requestMock)
  vi.spyOn(client, 'requestData').mockImplementation(requestMock)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 获取最近一次模拟请求的路径与选项。 */
function lastCall(): [string, Record<string, unknown>] {
  const call = requestMock.mock.calls.at(-1)
  return [call?.[0] as string, (call?.[1] ?? {}) as Record<string, unknown>]
}

/** 会话生命周期接口契约。 */
describe('会话接口', () => {
  /** 验证登录请求以匿名方式提交凭证。 */
  it('登录打 POST /sessions 且匿名', async () => {
    await authApi.createSession('admin', 'pw')
    const [path, options] = lastCall()
    expect(path).toBe('/sessions')
    expect(options.method).toBe('POST')
    expect(options.anonymous).toBe(true)
    expect(options.body).toEqual({ username: 'admin', password: 'pw' })
  })

  /** 验证令牌刷新以匿名方式调用动作端点。 */
  it('刷新打动作端点且匿名', async () => {
    await authApi.refreshSession('r1')
    const [path, options] = lastCall()
    expect(path).toBe('/sessions:refresh')
    expect(options.anonymous).toBe(true)
    expect(options.body).toEqual({ refresh_token: 'r1' })
  })

  /** 验证 API 密钥换取会话时通过显式认证凭据覆盖。 */
  it('API Key 交换走显式 Bearer override，不进 body 也不走匿名请求', async () => {
    await authApi.createSessionFromApiKey('dtk_prefix_secret')
    const [path, options] = lastCall()
    expect(path).toBe('/sessions:from-api-key')
    expect(options.method).toBe('POST')
    expect(options.body).toBeUndefined()
    expect(options.anonymous).toBeUndefined()
    expect(options.credentialOverride).toEqual({
      bearerToken: 'dtk_prefix_secret',
    })
  })

  /** 验证登出以匿名方式调用吊销端点。 */
  it('登出打吊销端点且匿名', async () => {
    await authApi.revokeSession('r1')
    const [path, options] = lastCall()
    expect(path).toBe('/sessions:revoke')
    expect(options.anonymous).toBe(true)
  })
})

/** 当前用户自服务接口契约。 */
describe('自服务接口', () => {
  /** 验证查询当前用户信息接口路径。 */
  it('取当前用户走 /users/me', async () => {
    await authApi.fetchMe()
    expect(lastCall()[0]).toBe('/users/me')
  })

  /** 验证修改个人资料使用 PATCH 并仅提交指定字段。 */
  it('改资料用 PATCH，只带给出的字段', async () => {
    await authApi.updateMe({ full_name: '张三' })
    const [path, options] = lastCall()
    expect(path).toBe('/users/me')
    expect(options.method).toBe('PATCH')
    expect(options.body).toEqual({ full_name: '张三' })
  })

  /** 验证修改密码调用动作端点并携带原密码与新密码。 */
  it('改密码走动作端点并带旧密码', async () => {
    await authApi.changeMyPassword('old', 'new')
    const [path, options] = lastCall()
    expect(path).toBe('/users/me:change-password')
    expect(options.body).toEqual({
      current_password: 'old',
      new_password: 'new',
    })
  })

  /** 验证查询权限目录接口路径。 */
  it('权限目录走 /permissions', async () => {
    await authApi.fetchPermissionCatalog()
    expect(lastCall()[0]).toBe('/permissions')
  })
})
