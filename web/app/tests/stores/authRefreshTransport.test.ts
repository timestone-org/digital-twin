/** @fileoverview 令牌刷新遇传输错误时的会话保留、重试与失败提示测试。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useToast } from '@dt/ui'

import * as authApi from '@/api/auth'
import { BizError, request, TransportError } from '@/api/client'
import { STORAGE_KEYS } from '@/features/auth/tokenStore'
import { resetEmbedContext } from '@/features/embed/context'
import { setUnauthorizedRedirect, useAuthStore } from '@/stores/auth'

/**
 * 构造普通会话响应夹具。
 * @param access 访问令牌
 * @param refresh 刷新令牌
 */
function session(access: string, refresh: string) {
  return {
    token: {
      access_token: access,
      refresh_token: refresh,
      token_type: 'bearer',
      expires_in_s: 900,
    },
    user: { id: 'u1', username: 'admin', permissions: [] } as never,
  }
}

beforeEach(() => {
  resetEmbedContext()
  localStorage.clear()
  setActivePinia(createPinia())
  setUnauthorizedRedirect(() => undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** 验证令牌刷新遭遇网络异常与业务拒绝时的不同处理。 */
describe('auth store 刷新遇到传输错误', () => {
  /** 验证传输错误时保留登录态并自动重试刷新。 */
  it('保留登录态，稍后自动重试并换上新令牌', async () => {
    vi.useFakeTimers()
    vi.spyOn(authApi, 'createSession').mockResolvedValue(session('a1', 'r1'))
    const spy = vi
      .spyOn(authApi, 'refreshSession')
      .mockRejectedValueOnce(new TransportError(0, '无法连接服务器'))
      .mockResolvedValue(session('a2', 'r2'))
    const auth = useAuthStore()
    await auth.login('admin', 'pw')
    await expect(auth.refresh()).resolves.toBe(false)
    expect(auth.accessToken).toBe('a1')
    expect(localStorage.getItem(STORAGE_KEYS.refreshToken)).toBe('r1')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(spy).toHaveBeenCalledTimes(2)
    expect(auth.accessToken).toBe('a2')
  })

  /** 验证服务端返回业务拒绝错误时清空登录态。 */
  it('服务端明确拒绝仍然清空登录态', async () => {
    vi.spyOn(authApi, 'createSession').mockResolvedValue(session('a1', 'r1'))
    vi.spyOn(authApi, 'refreshSession').mockRejectedValue(
      new BizError(40101, '令牌失效', 401, 't'),
    )
    const auth = useAuthStore()
    await auth.login('admin', 'pw')
    await expect(auth.refresh()).resolves.toBe(false)
    expect(auth.isAuthenticated).toBe(false)
  })

  /** 验证请求触发 401 后刷新遇传输错误不弹提示也不跳转登录页。 */
  it('接口 401 后刷新撞上 TransportError 保留会话，不误弹窗也不踢回登录页', async () => {
    const redirect = vi.fn()
    setUnauthorizedRedirect(redirect)
    const toast = useToast()
    toast.clear()
    vi.spyOn(authApi, 'createSession').mockResolvedValue(session('a1', 'r1'))
    vi.spyOn(authApi, 'refreshSession').mockRejectedValue(
      new TransportError(0, '无法连接服务器'),
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              code: 40101,
              message: '未登录',
              data: null,
              trace_id: 't1',
            }),
            { status: 401, headers: { 'content-type': 'application/json' } },
          ),
        ),
      ),
    )

    const auth = useAuthStore()
    await auth.login('admin', 'pw')
    await expect(request('/me')).rejects.toBeInstanceOf(BizError)

    expect(auth.isAuthenticated).toBe(true)
    expect(auth.isRefreshRetryPending).toBe(true)
    expect(localStorage.getItem(STORAGE_KEYS.refreshToken)).toBe('r1')
    expect(redirect).not.toHaveBeenCalled()
    expect(toast.toasts.value).toHaveLength(0)
    vi.unstubAllGlobals()
  })

  /** 验证请求触发 401 后刷新返回业务错误会提示过期并跳转登录页。 */
  it('接口 401 后刷新返回 BizError 会弹出一次过期提示并跳转登录页', async () => {
    const redirect = vi.fn()
    setUnauthorizedRedirect(redirect)
    const toast = useToast()
    toast.clear()
    vi.spyOn(authApi, 'createSession').mockResolvedValue(session('a1', 'r1'))
    vi.spyOn(authApi, 'refreshSession').mockRejectedValue(
      new BizError(40101, '刷新令牌已失效', 401, 't'),
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              code: 40101,
              message: '未登录',
              data: null,
              trace_id: 't1',
            }),
            { status: 401, headers: { 'content-type': 'application/json' } },
          ),
        ),
      ),
    )

    const auth = useAuthStore()
    await auth.login('admin', 'pw')
    await expect(request('/me')).rejects.toBeInstanceOf(BizError)

    expect(auth.isAuthenticated).toBe(false)
    expect(redirect).toHaveBeenCalledTimes(1)
    expect(
      toast.toasts.value.filter((item) =>
        item.message.includes('登录状态已过期'),
      ),
    ).toHaveLength(1)
    vi.unstubAllGlobals()
  })
})
