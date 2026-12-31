/**
 * @fileoverview 路由守卫判定契约：未登录跳转登录、权限不足跳转 403、过期令牌刷新以及回跳地址安全校验。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createMemoryHistory,
  createRouter,
  type NavigationGuard,
  type Router,
} from 'vue-router'

import * as authApi from '@/api/auth'
import { TransportError } from '@/api/client'
import { resetEmbedContext, useEmbedContext } from '@/features/embed/context'
import { installAuthGuard, safeReturnTarget } from '@/router/guards'
import { useAuthStore } from '@/stores/auth'

const EXPIRED_TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJleHAiOiAxMDAwMDAwMDAwfQ.sig' // 已过期的测试访问令牌

/**
 * 构造测试用嵌入会话结果。
 * @param access 访问令牌
 * @param permissions 权限码列表
 */
function embedSession(access = 'embed-access', permissions: string[] = []) {
  return {
    token: { access_token: access, token_type: 'bearer', expires_in_s: 300 },
    user: { id: 'u1', username: 'embed', permissions } as never,
  }
}

/** 创建一个可由外部手动完成的延迟 Promise。 */
function deferred<T>() {
  let settle: ((value: T) => void) | null = null
  const promise = new Promise<T>((resolve) => {
    settle = resolve
  })
  return {
    promise,
    /**
     * 完成当前延迟 Promise。
     * @param value 解析值
     */
    resolve(value: T): void {
      if (settle === null) throw new Error('deferred 尚未初始化')
      settle(value)
    },
  }
}

/** 验证回跳地址安全校验函数。 */
describe('safeReturnTarget', () => {
  /** 验证站内相对路径原样保留。 */
  it('站内相对路径原样返回', () => {
    expect(safeReturnTarget('/profile')).toBe('/profile')
    expect(safeReturnTarget('/a/b?c=1')).toBe('/a/b?c=1')
  })

  /** 验证协议相对外部地址被拒绝并回落首页。 */
  it('协议相对的外部地址被拒', () => {
    expect(safeReturnTarget('//evil.example.com')).toBe('/')
  })

  /** 验证绝对 URL 与危险协议地址被拒绝并回落首页。 */
  it('绝对地址被拒', () => {
    expect(safeReturnTarget('https://evil.example.com')).toBe('/')
    expect(safeReturnTarget('javascript:alert(1)')).toBe('/')
  })

  /** 验证缺失与非字符串输入回落首页。 */
  it('缺省与非字符串回落首页', () => {
    expect(safeReturnTarget(undefined)).toBe('/')
    expect(safeReturnTarget('')).toBe('/')
    expect(safeReturnTarget(['/a', '/b'])).toBe('/')
    expect(safeReturnTarget(null)).toBe('/')
  })
})

/** 验证认证路由守卫的各项导航判定规则。 */
describe('installAuthGuard 的判定', () => {
  /** 构造仅挂载认证守卫的轻量路由替身。 */
  function fakeRouter() {
    let guard: NavigationGuard | null = null
    const router = {
      currentRoute: { value: { fullPath: '/now' } },
      replace: vi.fn(),
      beforeEach: (fn: NavigationGuard) => {
        guard = fn
      },
      afterEach: vi.fn(),
    }
    installAuthGuard(router as unknown as Router)
    return {
      router,
      run: (to: Record<string, unknown>) => {
        const target = {
          path: '/x',
          fullPath: '/x',
          hash: '',
          query: {},
          meta: {},
          name: 'x',
          ...to,
        }
        return guard?.(
          target as never,
          { fullPath: '/from' } as never,
          () => undefined,
        )
      },
    }
  }

  /**
   * 写入测试登录态与权限码。
   * @param codes 权限码列表
   * @param token 访问令牌
   */
  function signIn(codes: string[], token = 'header.payload.sig'): void {
    const auth = useAuthStore()
    auth.accessToken = token
    auth.user = { permissions: codes } as never
  }

  beforeEach(() => {
    resetEmbedContext()
    localStorage.clear()
    setActivePinia(createPinia())
  })

  afterEach(() => {
    vi.restoreAllMocks()
    resetEmbedContext()
  })

  /** 验证匿名路由直接放行。 */
  it('匿名路由直接放行', async () => {
    const { run } = fakeRouter()
    await expect(
      run({ meta: { anonymous: true }, name: 'not-found' }),
    ).resolves.toBe(true)
  })

  /** 验证未登录访问受保护路由时跳转登录页且不刷新令牌。 */
  it('未登录访问受管路由 → 跳登录页并带上回跳地址，且不去尝试换令牌', async () => {
    const refresh = vi.spyOn(useAuthStore(), 'refresh')
    const { run } = fakeRouter()
    await expect(run({ meta: {}, fullPath: '/system/users' })).resolves.toEqual(
      {
        name: 'login',
        query: { returnUrl: '/system/users' },
      },
    )
    expect(refresh).not.toHaveBeenCalled()
  })

  /** 验证已登录用户访问登录页时重定向至首页。 */
  it('已登录再去登录页 → 回落地页，而不是又看一遍登录页', async () => {
    signIn([])
    const { run } = fakeRouter()
    await expect(
      run({ meta: { anonymous: true }, name: 'login', query: {} }),
    ).resolves.toBe('/')
  })

  /** 验证登录页的站外回跳参数被安全回落至首页。 */
  it('登录页的 returnUrl 走 safeReturnTarget，站外地址被拒', async () => {
    signIn([])
    const { run } = fakeRouter()
    await expect(
      run({
        meta: { anonymous: true },
        name: 'login',
        query: { returnUrl: 'https://evil.example.com' },
      }),
    ).resolves.toBe('/')
  })

  /** 验证缺少所需权限时跳转 403 页面。 */
  it('权限不足 → 403，而不是放进去再让后端拒', async () => {
    signIn(['user:view'])
    const { run } = fakeRouter()
    await expect(
      run({
        meta: { permissions: ['role:manage'] },
        fullPath: '/system/roles',
      }),
    ).resolves.toEqual({ name: 'forbidden' })
  })

  /** 验证具备所需权限时正常放行。 */
  it('权限够 → 放行', async () => {
    signIn(['user:view'])
    const { run } = fakeRouter()
    await expect(
      run({ meta: { permissions: ['user:view'] }, fullPath: '/system/users' }),
    ).resolves.toBe(true)
  })

  /** 验证多权限默认按全部满足校验且 any 模式按任一满足校验。 */
  it('多码默认按「全都要」判，any 模式才放宽', async () => {
    signIn(['user:view'])
    const { run } = fakeRouter()
    const codes = ['user:view', 'role:manage']
    await expect(
      run({ meta: { permissions: codes }, fullPath: '/x' }),
    ).resolves.toEqual({ name: 'forbidden' })
    await expect(
      run({
        meta: { permissions: codes, permissionMode: 'any' },
        fullPath: '/x',
      }),
    ).resolves.toBe(true)
  })

  /** 验证令牌过期时先尝试刷新，成功后放行。 */
  it('令牌过期时先换一次，换到了就放行', async () => {
    signIn([], EXPIRED_TOKEN)
    const auth = useAuthStore()
    const refresh = vi.spyOn(auth, 'refresh').mockResolvedValue(true)
    const { run } = fakeRouter()
    await expect(run({ meta: {}, fullPath: '/x' })).resolves.toBe(true)
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  /** 验证令牌过期且刷新失败时跳转登录页。 */
  it('令牌过期且换不到 → 跳登录页', async () => {
    signIn([], EXPIRED_TOKEN)
    const auth = useAuthStore()
    vi.spyOn(auth, 'refresh').mockResolvedValue(false)
    const { run } = fakeRouter()
    await expect(run({ meta: {}, fullPath: '/x' })).resolves.toEqual({
      name: 'login',
      query: { returnUrl: '/x' },
    })
  })

  /** 验证嵌入换票进行期间清除 URL 密钥并等待换票完成再放行。 */
  it('API Key 换票未完成时已经移除 token，第二航等它完成再放行', async () => {
    const result = deferred<ReturnType<typeof embedSession>>()
    const exchange = vi
      .spyOn(authApi, 'createSessionFromApiKey')
      .mockImplementation(() => result.promise)
    const { run } = fakeRouter()
    const route = {
      path: '/dashboards/d1',
      fullPath: '/dashboards/d1',
      name: 'dashboard-view',
      meta: { permissions: ['dashboard:view'] },
    }

    await expect(
      run({
        ...route,
        fullPath: '/dashboards/d1?token=secret&theme=emerald',
        query: { token: 'dtk_prefix_secret', theme: 'emerald', keep: 'yes' },
      }),
    ).resolves.toEqual({
      path: '/dashboards/d1',
      query: { theme: 'emerald', keep: 'yes', embed: '1' },
      hash: '',
      replace: true,
    })
    expect(exchange).toHaveBeenCalledWith('dtk_prefix_secret')
    expect(useAuthStore().accessToken).toBeNull()

    const continued = Promise.resolve(
      run({ ...route, query: { embed: '1', theme: 'emerald' } }),
    )
    const settled = vi.fn()
    void continued.then(settled)
    await Promise.resolve()
    expect(settled).not.toHaveBeenCalled()

    result.resolve(embedSession('embed-access', ['dashboard:view']))
    await expect(continued).resolves.toBe(true)
    expect(useAuthStore().accessToken).toBe('embed-access')
    expect(useEmbedContext().themeId.value).toBe('emerald')
  })

  /** 验证换票完成后的后续导航依据嵌入用户权限放行。 */
  it('交换后的第二次导航按嵌入用户权限放行', async () => {
    vi.spyOn(authApi, 'createSessionFromApiKey').mockResolvedValue(
      embedSession('embed-access', ['dashboard:view']),
    )
    const { run } = fakeRouter()
    const route = {
      path: '/dashboards/d1',
      fullPath: '/dashboards/d1',
      name: 'dashboard-view',
      meta: { permissions: ['dashboard:view'] },
    }
    await run({ ...route, query: { token: 'dtk_prefix_secret' } })

    await expect(run({ ...route, query: { embed: '1' } })).resolves.toBe(true)
  })

  /** 验证已处于嵌入态时站内跳转直接放行。 */
  it('嵌入态站内跳转直接放行，不启动第二次 Router 导航', async () => {
    vi.spyOn(authApi, 'createSessionFromApiKey').mockResolvedValue(
      embedSession('embed-access', ['dashboard:view']),
    )
    const { run } = fakeRouter()
    await run({
      path: '/dashboards/d1',
      name: 'dashboard-view',
      query: { token: 'dtk_prefix_secret', theme: 'light' },
      meta: { permissions: ['dashboard:view'] },
    })

    await expect(
      run({
        path: '/dashboards/d2',
        name: 'dashboard-view',
        query: {},
        meta: { permissions: ['dashboard:view'] },
      }),
    ).resolves.toBe(true)
  })

  /** 验证不支持嵌入的页面拒绝嵌入且不发起密钥交换。 */
  it.each(['/profile', '/system/users'])(
    '%s 集中拒绝嵌入，且不拿 API Key 发交换请求',
    async (path) => {
      const exchange = vi.spyOn(authApi, 'createSessionFromApiKey')
      const { run } = fakeRouter()

      await expect(
        run({
          path,
          name: path === '/profile' ? 'profile' : 'system-users',
          query: { token: 'dtk_prefix_secret', theme: 'light' },
        }),
      ).resolves.toMatchObject({
        query: { embed: '1', theme: 'light' },
        replace: true,
      })
      expect(exchange).not.toHaveBeenCalled()
      expect(useEmbedContext().error.value).toContain('不支持嵌入')
    },
  )

  /** 验证嵌入用户权限不足时记录错误而非跳转普通 403 页。 */
  it('嵌入用户权限不足显示明确错误，不跳普通 403 页面', async () => {
    vi.spyOn(authApi, 'createSessionFromApiKey').mockResolvedValue(
      embedSession('embed-access', []),
    )
    const { run } = fakeRouter()
    const route = {
      path: '/assets',
      name: 'assets',
      meta: { permissions: ['asset:view'] },
    }
    await run({ ...route, query: { token: 'dtk_prefix_secret' } })

    await expect(run({ ...route, query: { embed: '1' } })).resolves.toBe(true)
    expect(useEmbedContext().error.value).toContain('没有访问此页面所需的权限')
  })

  /** 验证嵌入态丢失内存凭据时不复用同源普通登录态。 */
  it('只有 embed 标记而内存凭据已丢失时不回落同源普通登录态', async () => {
    localStorage.setItem('dt.auth.access_token', 'normal-access')
    localStorage.setItem(
      'dt.auth.user',
      JSON.stringify({ permissions: ['dashboard:view'] }),
    )
    const { run } = fakeRouter()

    await expect(
      run({
        path: '/dashboards/d1',
        name: 'dashboard-view',
        query: { embed: '1', theme: 'emerald' },
        meta: { permissions: ['dashboard:view'] },
      }),
    ).resolves.toBe(true)
    expect(useAuthStore().accessToken).toBeNull()
    expect(useEmbedContext().error.value).toContain('宿主页面重新加载')
  })

  /** 验证重复或异常密钥参数不会触发交换且回落默认主题。 */
  it('伪造 query 或重复 token 不会绕过交换', async () => {
    const exchange = vi.spyOn(authApi, 'createSessionFromApiKey')
    const { run } = fakeRouter()

    await run({
      path: '/assets',
      name: 'assets',
      query: { token: ['dtk_one', 'dtk_two'], theme: 'not-a-theme' },
      meta: { permissions: ['asset:view'] },
    })

    expect(exchange).not.toHaveBeenCalled()
    expect(useEmbedContext().error.value).toContain('格式不正确')
    expect(useEmbedContext().themeId.value).toBe('dark-tech')
  })

  /** 验证刷新令牌遇网络错误时避免与登录页循环跳转。 */
  it('令牌过期且刷新撞上 TransportError 时不与登录页互跳死循环', async () => {
    const refreshSpy = vi
      .spyOn(authApi, 'refreshSession')
      .mockRejectedValue(new TransportError(0, '网络抖动'))
    const auth = useAuthStore()
    auth.accessToken = EXPIRED_TOKEN
    auth.refreshToken = 'r1'
    auth.user = { id: 'u1', username: 'admin', permissions: [] } as never

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/login',
          name: 'login',
          meta: { anonymous: true },
          component: { template: '<div />' },
        },
        {
          path: '/dashboards/:id',
          name: 'dashboard-view',
          component: { template: '<div />' },
        },
      ],
    })
    installAuthGuard(router)

    await router.push('/dashboards/d1')
    await router.isReady()
    expect(router.currentRoute.value.fullPath).toBe('/dashboards/d1')
    expect(refreshSpy).toHaveBeenCalledTimes(1)
    expect(auth.isRefreshRetryPending).toBe(true)

    await router.push('/login?returnUrl=/dashboards/d1')
    expect(router.currentRoute.value.name).toBe('login')
    expect(refreshSpy).toHaveBeenCalledTimes(1)
  })

  /** 验证嵌入态回到有权限的合法路由时清除此前错误提示。 */
  it('嵌入态访问无权限或不支持的路由后再跳回合法页面时清除 embed.error', async () => {
    vi.spyOn(authApi, 'createSessionFromApiKey').mockResolvedValue(
      embedSession('embed-access', ['dashboard:view']),
    )
    const { run } = fakeRouter()
    await run({
      path: '/dashboards/d1',
      name: 'dashboard-view',
      query: { token: 'dtk_prefix_secret' },
      meta: { permissions: ['dashboard:view'] },
    })
    await run({
      path: '/dashboards/d1',
      name: 'dashboard-view',
      query: { embed: '1' },
      meta: { permissions: ['dashboard:view'] },
    })
    expect(useEmbedContext().error.value).toBeNull()

    await run({
      path: '/system/users',
      name: 'system-users',
      query: {},
      meta: { permissions: ['user:view'] },
    })
    expect(useEmbedContext().error.value).toContain('不支持嵌入')

    await run({
      path: '/dashboards/d2',
      name: 'dashboard-view',
      query: {},
      meta: { permissions: ['dashboard:view'] },
    })
    expect(useEmbedContext().error.value).toBeNull()
  })
})
