/** @fileoverview 登录态持久化、刷新互斥、错误处理、嵌入会话隔离与跨标签同步测试。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as authApi from '@/api/auth'
import { REFRESH_SKEW_S } from '@/config/app'
import { STORAGE_KEYS } from '@/features/auth/tokenStore'
import {
  activateEmbed,
  resetEmbedContext,
  useEmbedContext,
} from '@/features/embed/context'
import { setUnauthorizedRedirect, useAuthStore } from '@/stores/auth'

/**
 * 构造普通会话响应夹具。
 * @param access 访问令牌
 * @param refresh 刷新令牌
 * @param permissions 权限码列表
 */
function session(access = 'a1', refresh = 'r1', permissions: string[] = []) {
  return {
    token: {
      access_token: access,
      refresh_token: refresh,
      token_type: 'bearer',
      expires_in_s: 900,
    },
    user: { id: 'u1', username: 'admin', permissions } as never,
  }
}

/**
 * 构造嵌入会话响应夹具。
 * @param access 访问令牌
 * @param permissions 权限码列表
 */
function embedSession(access = 'e1', permissions: string[] = []) {
  return {
    token: {
      access_token: access,
      token_type: 'bearer',
      expires_in_s: 300,
    },
    user: { id: 'u1', username: 'embed', permissions } as never,
  }
}

/** 创建可由外部手动完成的 Promise 句柄。 */
function deferred<T>() {
  let settle: ((value: T) => void) | null = null
  const promise = new Promise<T>((resolve) => {
    settle = resolve
  })
  return {
    promise,
    /**
     * 以指定结果兑现 Promise。
     * @param value 兑现值
     */
    resolve(value: T): void {
      if (settle === null) throw new Error('deferred 尚未初始化')
      settle(value)
    },
  }
}

/**
 * 构造仅包含过期时间戳的测试 JWT 字符串。
 * @param expSeconds 过期时间秒级时间戳
 */
function jwt(expSeconds: number): string {
  const payload = btoa(JSON.stringify({ exp: expSeconds })).replace(/=+$/, '')
  return `header.${payload}.signature`
}

/**
 * 派发模拟其他标签页修改存储的事件。
 * @param key 发生变更的存储键名
 */
function otherTabWrote(key: string | null): void {
  window.dispatchEvent(new StorageEvent('storage', { key }))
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
  resetEmbedContext()
})

/** 验证登录态基础读写、刷新、登出与权限判定行为。 */
describe('auth store', () => {
  /** 验证初始状态为未登录且无权限。 */
  it('初始为未登录', () => {
    const auth = useAuthStore()
    expect(auth.isAuthenticated).toBe(false)
    expect(auth.permissions.size).toBe(0)
  })

  /** 验证登录成功后保存令牌与用户信息并持久化。 */
  it('登录后写入令牌与用户并持久化', async () => {
    vi.spyOn(authApi, 'createSession').mockResolvedValue(
      session('a1', 'r1', ['user:view']),
    )
    const auth = useAuthStore()
    await auth.login('admin', 'pw')
    expect(auth.isAuthenticated).toBe(true)
    expect(auth.permissions.has('user:view')).toBe(true)
    expect(localStorage.getItem(STORAGE_KEYS.accessToken)).toBe('a1')
    expect(localStorage.getItem(STORAGE_KEYS.refreshToken)).toBe('r1')
  })

  /** 验证展示名优先使用用户姓名。 */
  it('displayName 优先取姓名，缺省回落用户名', async () => {
    vi.spyOn(authApi, 'createSession').mockResolvedValue({
      ...session(),
      user: { username: 'admin', full_name: '张三', permissions: [] } as never,
    })
    const auth = useAuthStore()
    await auth.login('admin', 'pw')
    expect(auth.displayName).toBe('张三')
  })

  /** 验证初始化时从本地存储恢复登录态与权限。 */
  it('从 localStorage 恢复登录态', () => {
    localStorage.setItem(STORAGE_KEYS.accessToken, 'a1')
    localStorage.setItem(
      STORAGE_KEYS.user,
      JSON.stringify({ permissions: ['user:view'] }),
    )
    setActivePinia(createPinia())
    const auth = useAuthStore()
    expect(auth.isAuthenticated).toBe(true)
    expect(auth.permissions.has('user:view')).toBe(true)
  })

  /** 验证本地存储用户 JSON 损坏时安全回退为空。 */
  it('损坏的持久化用户不至于让应用起不来', () => {
    localStorage.setItem(STORAGE_KEYS.user, '{not json')
    setActivePinia(createPinia())
    expect(useAuthStore().user).toBeNull()
  })

  /** 验证刷新成功后更新访问令牌与刷新令牌。 */
  it('刷新成功后换成新令牌', async () => {
    vi.spyOn(authApi, 'createSession').mockResolvedValue(session())
    vi.spyOn(authApi, 'refreshSession').mockResolvedValue(session('a2', 'r2'))
    const auth = useAuthStore()
    await auth.login('admin', 'pw')
    await expect(auth.refresh()).resolves.toBe(true)
    expect(auth.accessToken).toBe('a2')
    expect(auth.refreshToken).toBe('r2')
  })

  /** 验证并发刷新合并为单次网络请求。 */
  it('并发刷新只发一次请求（single-flight）', async () => {
    vi.spyOn(authApi, 'createSession').mockResolvedValue(session())
    const spy = vi
      .spyOn(authApi, 'refreshSession')
      .mockResolvedValue(session('a2', 'r2'))
    const auth = useAuthStore()
    await auth.login('admin', 'pw')
    await Promise.all([auth.refresh(), auth.refresh(), auth.refresh()])
    expect(spy).toHaveBeenCalledTimes(1)
  })

  /** 验证刷新失败时清空内存与持久化登录态。 */
  it('刷新失败即清空登录态', async () => {
    vi.spyOn(authApi, 'createSession').mockResolvedValue(session())
    vi.spyOn(authApi, 'refreshSession').mockRejectedValue(new Error('gone'))
    const auth = useAuthStore()
    await auth.login('admin', 'pw')
    await expect(auth.refresh()).resolves.toBe(false)
    expect(auth.isAuthenticated).toBe(false)
    expect(localStorage.getItem(STORAGE_KEYS.accessToken)).toBeNull()
  })

  /** 验证缺少刷新令牌时跳过刷新请求。 */
  it('没有刷新令牌时不发请求', async () => {
    const spy = vi.spyOn(authApi, 'refreshSession')
    await expect(useAuthStore().refresh()).resolves.toBe(false)
    expect(spy).not.toHaveBeenCalled()
  })

  /** 验证登出清空本地登录态并调用令牌吊销接口。 */
  it('登出会清空本地并吊销刷新令牌', async () => {
    vi.spyOn(authApi, 'createSession').mockResolvedValue(session())
    const revoke = vi.spyOn(authApi, 'revokeSession').mockResolvedValue()
    const auth = useAuthStore()
    await auth.login('admin', 'pw')
    await auth.logout()
    expect(auth.isAuthenticated).toBe(false)
    expect(revoke).toHaveBeenCalledWith('r1')
  })

  /** 验证服务端吊销异常不阻碍本地登出完成。 */
  it('服务端吊销失败不阻断登出', async () => {
    vi.spyOn(authApi, 'createSession').mockResolvedValue(session())
    vi.spyOn(authApi, 'revokeSession').mockRejectedValue(new Error('down'))
    const auth = useAuthStore()
    await auth.login('admin', 'pw')
    await expect(auth.logout()).resolves.toBeUndefined()
    expect(auth.isAuthenticated).toBe(false)
  })

  /** 验证同步用户信息后更新权限集合。 */
  it('syncMe 拉到新权限就写回', async () => {
    vi.spyOn(authApi, 'createSession').mockResolvedValue(session())
    vi.spyOn(authApi, 'fetchMe').mockResolvedValue({
      permissions: ['role:manage'],
    } as never)
    const auth = useAuthStore()
    await auth.login('admin', 'pw')
    await auth.syncMe()
    expect(auth.permissions.has('role:manage')).toBe(true)
  })

  /** 验证同步用户信息失败时保留现有登录态与权限。 */
  it('syncMe 失败一律吞掉，不清登录态', async () => {
    vi.spyOn(authApi, 'createSession').mockResolvedValue(
      session('a1', 'r1', ['user:view']),
    )
    vi.spyOn(authApi, 'fetchMe').mockRejectedValue(new Error('flaky'))
    const auth = useAuthStore()
    await auth.login('admin', 'pw')
    await auth.syncMe()
    expect(auth.isAuthenticated).toBe(true)
    expect(auth.permissions.has('user:view')).toBe(true)
  })

  /** 验证未登录状态下不会发起用户信息同步请求。 */
  it('未登录时 syncMe 不发请求', async () => {
    const spy = vi.spyOn(authApi, 'fetchMe')
    await useAuthStore().syncMe()
    expect(spy).not.toHaveBeenCalled()
  })

  /** 验证权限校验按持有权限码支持全部与任一模式。 */
  it('can 是闸 3：按持有的码判定', async () => {
    vi.spyOn(authApi, 'createSession').mockResolvedValue(
      session('a1', 'r1', ['user:view']),
    )
    const auth = useAuthStore()
    await auth.login('admin', 'pw')
    expect(auth.can(['user:view'])).toBe(true)
    expect(auth.can(['role:manage'])).toBe(false)
    expect(auth.can(['user:view', 'role:manage'], 'any')).toBe(true)
  })
})

/** 验证跨标签页存储变更与令牌刷新冲突处理。 */
describe('auth store 跨标签同步', () => {
  /** 验证其他标签页更新令牌后本标签页同步最新状态。 */
  it('别的标签换了令牌就跟着换', async () => {
    vi.spyOn(authApi, 'createSession').mockResolvedValue(session())
    const auth = useAuthStore()
    await auth.login('admin', 'pw')

    localStorage.setItem(STORAGE_KEYS.accessToken, 'a2')
    localStorage.setItem(STORAGE_KEYS.refreshToken, 'r2')
    localStorage.setItem(
      STORAGE_KEYS.user,
      JSON.stringify({ username: 'admin', permissions: ['user:view'] }),
    )
    otherTabWrote(STORAGE_KEYS.accessToken)

    expect(auth.accessToken).toBe('a2')
    expect(auth.refreshToken).toBe('r2')
    expect(auth.permissions.has('user:view')).toBe(true)
  })

  /** 验证其他标签页登出后本标签页清空状态并跳转登录。 */
  it('别的标签登出后跟着清空并跳登录', async () => {
    const redirect = vi.fn()
    setUnauthorizedRedirect(redirect)
    vi.spyOn(authApi, 'createSession').mockResolvedValue(session())
    const auth = useAuthStore()
    await auth.login('admin', 'pw')

    localStorage.clear()
    otherTabWrote(null)

    expect(auth.isAuthenticated).toBe(false)
    expect(auth.user).toBeNull()
    expect(redirect).toHaveBeenCalledTimes(1)
  })

  /** 验证令牌未变但用户信息更新时同步新权限。 */
  it('令牌没变但别的标签对齐过权限时跟着换一份', async () => {
    vi.spyOn(authApi, 'createSession').mockResolvedValue(
      session('a1', 'r1', ['user:view']),
    )
    const auth = useAuthStore()
    await auth.login('admin', 'pw')

    localStorage.setItem(
      STORAGE_KEYS.user,
      JSON.stringify({ username: 'admin', permissions: ['role:manage'] }),
    )
    otherTabWrote(STORAGE_KEYS.user)

    expect(auth.accessToken).toBe('a1')
    expect(auth.permissions.has('role:manage')).toBe(true)
    expect(auth.permissions.has('user:view')).toBe(false)
  })

  /** 验证未登录状态下收到存储清空事件不触发登录跳转。 */
  it('本来就没登录时，别的标签登出不跳登录页', () => {
    const redirect = vi.fn()
    setUnauthorizedRedirect(redirect)
    useAuthStore()
    otherTabWrote(STORAGE_KEYS.accessToken)
    expect(redirect).not.toHaveBeenCalled()
  })

  /** 验证存储中已存在新令牌时直接复用而不发刷新请求。 */
  it('存储里已经是新令牌时不再发刷新请求', async () => {
    vi.spyOn(authApi, 'createSession').mockResolvedValue(session())
    const spy = vi.spyOn(authApi, 'refreshSession')
    const auth = useAuthStore()
    await auth.login('admin', 'pw')

    localStorage.setItem(STORAGE_KEYS.accessToken, 'a9')
    localStorage.setItem(STORAGE_KEYS.refreshToken, 'r9')

    await expect(auth.refresh()).resolves.toBe(true)
    expect(spy).not.toHaveBeenCalled()
    expect(auth.accessToken).toBe('a9')
  })

  /** 验证刷新冲突被拒后若存储已有新令牌则保留会话。 */
  it('撞车被服务端拒掉，但别的标签已写回新令牌时不登出', async () => {
    vi.spyOn(authApi, 'createSession').mockResolvedValue(session())
    vi.spyOn(authApi, 'refreshSession').mockImplementation(() => {
      localStorage.setItem(STORAGE_KEYS.accessToken, 'a9')
      localStorage.setItem(STORAGE_KEYS.refreshToken, 'r9')
      return Promise.reject(new Error('replayed'))
    })
    const auth = useAuthStore()
    await auth.login('admin', 'pw')

    await expect(auth.refresh()).resolves.toBe(true)
    expect(auth.accessToken).toBe('a9')
  })

  /** 验证刷新失败且其他标签页已登出时返回失败并清空状态。 */
  it('刷新失败且别的标签已登出时如实返回失败', async () => {
    vi.spyOn(authApi, 'createSession').mockResolvedValue(session())
    vi.spyOn(authApi, 'refreshSession').mockImplementation(() => {
      localStorage.clear()
      return Promise.reject(new Error('revoked'))
    })
    const auth = useAuthStore()
    await auth.login('admin', 'pw')

    await expect(auth.refresh()).resolves.toBe(false)
    expect(auth.isAuthenticated).toBe(false)
  })
})

/** 验证嵌入会话与普通登录态的隔离与竞态保护。 */
describe('auth store 嵌入会话', () => {
  /** 验证启用嵌入上下文后初始化时不读取本地存储。 */
  it('首航在创建 store 前标记后一个普通 storage 键都不读', () => {
    localStorage.setItem(STORAGE_KEYS.accessToken, 'normal-access')
    localStorage.setItem(STORAGE_KEYS.refreshToken, 'normal-refresh')
    localStorage.setItem(
      STORAGE_KEYS.user,
      JSON.stringify({ username: 'normal', permissions: ['user:view'] }),
    )
    activateEmbed('emerald')
    setActivePinia(createPinia())
    const read = vi.spyOn(Storage.prototype, 'getItem')

    const auth = useAuthStore()

    expect(read).not.toHaveBeenCalled()
    expect(auth.accessToken).toBeNull()
    expect(auth.user).toBeNull()
  })

  /** 验证嵌入会话令牌仅保存在内存且不影响本地普通会话。 */
  it('交换结果只写内存，不覆盖同源普通登录态', async () => {
    localStorage.setItem(STORAGE_KEYS.accessToken, 'normal-access')
    localStorage.setItem(STORAGE_KEYS.refreshToken, 'normal-refresh')
    localStorage.setItem(
      STORAGE_KEYS.user,
      JSON.stringify({ username: 'normal', permissions: ['user:view'] }),
    )
    activateEmbed('emerald')
    setActivePinia(createPinia())
    vi.spyOn(authApi, 'createSessionFromApiKey').mockResolvedValue(
      embedSession('embed-access', ['dashboard:view']),
    )

    const auth = useAuthStore()
    await expect(
      auth.startEmbedSession('dtk_prefix_secret', 'emerald'),
    ).resolves.toBe(true)

    expect(auth.accessToken).toBe('embed-access')
    expect(auth.permissions.has('dashboard:view')).toBe(true)
    expect(localStorage.getItem(STORAGE_KEYS.accessToken)).toBe('normal-access')
    expect(localStorage.getItem(STORAGE_KEYS.refreshToken)).toBe(
      'normal-refresh',
    )
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.user) ?? '{}')).toEqual(
      {
        username: 'normal',
        permissions: ['user:view'],
      },
    )
  })

  /** 验证嵌入会话续租复用内存密钥并更新短期访问令牌。 */
  it('续租复用内存 API Key，并替换短期 access token', async () => {
    const exchange = vi
      .spyOn(authApi, 'createSessionFromApiKey')
      .mockResolvedValueOnce(embedSession('embed-a'))
      .mockResolvedValueOnce(embedSession('embed-b'))
    const auth = useAuthStore()
    await auth.startEmbedSession('dtk_prefix_secret', 'light')

    await expect(auth.refresh()).resolves.toBe(true)

    expect(exchange).toHaveBeenNthCalledWith(1, 'dtk_prefix_secret')
    expect(exchange).toHaveBeenNthCalledWith(2, 'dtk_prefix_secret')
    expect(auth.accessToken).toBe('embed-b')
  })

  /** 验证并发嵌入续租合并为单次交换请求。 */
  it('嵌入续租仍按标签内 single-flight 合并并发', async () => {
    const next = deferred<ReturnType<typeof embedSession>>()
    const exchange = vi
      .spyOn(authApi, 'createSessionFromApiKey')
      .mockResolvedValueOnce(embedSession('embed-a'))
      .mockImplementationOnce(() => next.promise)
    const auth = useAuthStore()
    await auth.startEmbedSession('dtk_prefix_secret', 'light')

    const first = auth.refresh()
    const second = auth.refresh()
    next.resolve(embedSession('embed-b'))

    await expect(Promise.all([first, second])).resolves.toEqual([true, true])
    expect(exchange).toHaveBeenCalledTimes(2)
  })

  /** 验证嵌入续租失败时记录嵌入错误且不影响普通会话与跳转。 */
  it('续租失败显示嵌入错误，不跳登录也不清普通 storage', async () => {
    localStorage.setItem(STORAGE_KEYS.accessToken, 'normal-access')
    localStorage.setItem(STORAGE_KEYS.refreshToken, 'normal-refresh')
    const redirect = vi.fn()
    setUnauthorizedRedirect(redirect)
    vi.spyOn(authApi, 'createSessionFromApiKey')
      .mockResolvedValueOnce(embedSession('embed-a'))
      .mockRejectedValueOnce(new Error('revoked'))
    const auth = useAuthStore()
    await auth.startEmbedSession('dtk_prefix_secret', 'light')

    await expect(auth.refresh()).resolves.toBe(false)

    expect(useEmbedContext().error.value).toContain('嵌入授权已失效')
    expect(redirect).not.toHaveBeenCalled()
    expect(localStorage.getItem(STORAGE_KEYS.accessToken)).toBe('normal-access')
    expect(localStorage.getItem(STORAGE_KEYS.refreshToken)).toBe(
      'normal-refresh',
    )
  })

  /** 验证嵌入态下的清理、登出与页面事件不会影响普通登录态。 */
  it('嵌入态 clear、logout、storage 与前台事件都不碰普通登录态', async () => {
    localStorage.setItem(STORAGE_KEYS.accessToken, 'normal-access')
    localStorage.setItem(STORAGE_KEYS.refreshToken, 'normal-refresh')
    vi.spyOn(authApi, 'createSessionFromApiKey').mockResolvedValue(
      embedSession('embed-access'),
    )
    const revoke = vi.spyOn(authApi, 'revokeSession')
    const auth = useAuthStore()
    await auth.startEmbedSession('dtk_prefix_secret', 'light')

    const read = vi.spyOn(Storage.prototype, 'getItem')
    otherTabWrote(STORAGE_KEYS.accessToken)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(auth.accessToken).toBe('embed-access')
    expect(read).not.toHaveBeenCalled()

    auth.clear()
    expect(localStorage.getItem(STORAGE_KEYS.accessToken)).toBe('normal-access')
    await auth.startEmbedSession('dtk_prefix_secret', 'light')
    await auth.logout()

    expect(revoke).not.toHaveBeenCalled()
    expect(localStorage.getItem(STORAGE_KEYS.accessToken)).toBe('normal-access')
    expect(localStorage.getItem(STORAGE_KEYS.refreshToken)).toBe(
      'normal-refresh',
    )
  })

  /** 验证过期的普通刷新响应不会覆盖新建的嵌入会话。 */
  it('普通刷新晚返回不能覆盖后来建立的嵌入身份', async () => {
    vi.spyOn(authApi, 'createSession').mockResolvedValue(
      session('normal-a', 'r1'),
    )
    const oldRefresh = deferred<ReturnType<typeof session>>()
    vi.spyOn(authApi, 'refreshSession').mockImplementation(
      () => oldRefresh.promise,
    )
    vi.spyOn(authApi, 'createSessionFromApiKey').mockResolvedValue(
      embedSession('embed-access'),
    )
    const auth = useAuthStore()
    await auth.login('admin', 'pw')

    const stale = auth.refresh()
    await auth.startEmbedSession('dtk_prefix_secret', 'emerald')
    oldRefresh.resolve(session('stale-access', 'stale-refresh'))
    await stale

    expect(auth.accessToken).toBe('embed-access')
    expect(localStorage.getItem(STORAGE_KEYS.accessToken)).toBe('normal-a')
    expect(localStorage.getItem(STORAGE_KEYS.refreshToken)).toBe('r1')
  })

  /** 验证连续发起嵌入会话交换时仅采纳最新一次结果。 */
  it('连续两个 token 首航乱序返回时只采用最新一次', async () => {
    const first = deferred<ReturnType<typeof embedSession>>()
    const second = deferred<ReturnType<typeof embedSession>>()
    vi.spyOn(authApi, 'createSessionFromApiKey').mockImplementation((key) =>
      key === 'dtk_first_secret' ? first.promise : second.promise,
    )
    const auth = useAuthStore()

    const stale = auth.startEmbedSession('dtk_first_secret', 'emerald')
    const latest = auth.startEmbedSession('dtk_second_secret', 'light')
    second.resolve(embedSession('latest-access'))
    await latest
    first.resolve(embedSession('stale-access'))
    await stale

    expect(auth.accessToken).toBe('latest-access')
    expect(useEmbedContext().themeId.value).toBe('light')
    expect(useEmbedContext().error.value).toBeNull()
  })

  /** 验证嵌入会话模式下不会调用管理面用户信息接口。 */
  it('嵌入态不调用 auth 管理面的 users/me 对齐权限', async () => {
    vi.spyOn(authApi, 'createSessionFromApiKey').mockResolvedValue(
      embedSession(),
    )
    const fetchMe = vi.spyOn(authApi, 'fetchMe')
    const auth = useAuthStore()
    await auth.startEmbedSession('dtk_prefix_secret', 'light')

    await auth.syncMe()

    expect(fetchMe).not.toHaveBeenCalled()
  })
})

/** 验证登录态主动刷新调度与页面回前台补偿行为。 */
describe('auth store 主动刷新的排期', () => {
  /** 验证恢复登录态后会按令牌过期时间排期主动刷新。 */
  it('页面重载后为恢复出来的登录态重排主动刷新', async () => {
    vi.useFakeTimers()
    const expiry = Math.floor(Date.now() / 1000) + 600
    localStorage.setItem(STORAGE_KEYS.accessToken, jwt(expiry))
    localStorage.setItem(STORAGE_KEYS.refreshToken, 'r1')
    const spy = vi
      .spyOn(authApi, 'refreshSession')
      .mockResolvedValue(session('a2', 'r2'))

    setActivePinia(createPinia())
    const auth = useAuthStore()
    await vi.advanceTimersByTimeAsync((600 - REFRESH_SKEW_S) * 1000 + 10)

    expect(spy).toHaveBeenCalledTimes(1)
    expect(auth.accessToken).toBe('a2')
  })

  /** 验证页面回到前台时立即补触发已到期的刷新。 */
  it('回到前台补一次被节流掉的到期判定', async () => {
    vi.useFakeTimers()
    localStorage.setItem(
      STORAGE_KEYS.accessToken,
      jwt(Math.floor(Date.now() / 1000) - 10),
    )
    localStorage.setItem(STORAGE_KEYS.refreshToken, 'r1')
    const spy = vi
      .spyOn(authApi, 'refreshSession')
      .mockResolvedValue(session('a2', 'r2'))

    setActivePinia(createPinia())
    const auth = useAuthStore()
    document.dispatchEvent(new Event('visibilitychange'))

    expect(spy).toHaveBeenCalledTimes(1)
    await vi.runAllTimersAsync()
    expect(auth.accessToken).toBe('a2')
  })

  /** 验证令牌未临近过期时回到前台不触发刷新。 */
  it('令牌还早的时候回到前台不刷新', () => {
    vi.useFakeTimers()
    localStorage.setItem(
      STORAGE_KEYS.accessToken,
      jwt(Math.floor(Date.now() / 1000) + 3600),
    )
    localStorage.setItem(STORAGE_KEYS.refreshToken, 'r1')
    const spy = vi.spyOn(authApi, 'refreshSession')

    setActivePinia(createPinia())
    useAuthStore()
    document.dispatchEvent(new Event('visibilitychange'))

    expect(spy).not.toHaveBeenCalled()
  })
})
