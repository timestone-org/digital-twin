/** @fileoverview 安装路由鉴权守卫，统一处理登录态权限校验与 API Key 嵌入会话准入。 */

import type {
  LocationQuery,
  LocationQueryRaw,
  RouteLocationNormalized,
  RouteLocationRaw,
  Router,
} from 'vue-router'

import { REFRESH_SKEW_S } from '@/config/app'
import { isTokenExpired } from '@/features/auth/jwt'
import { isAllowed } from '@/features/auth/permissions'
import {
  activateEmbed,
  clearEmbedError,
  EMBED_MARKER_QUERY,
  EMBED_MARKER_VALUE,
  EMBED_RELOAD_ERROR,
  EMBED_THEME_QUERY,
  EMBED_TOKEN_QUERY,
  normalizeEmbedTheme,
  showEmbedError,
  useEmbedContext,
} from '@/features/embed/context'
import { setUnauthorizedRedirect, useAuthStore } from '@/stores/auth'

const EMBED_UNSUPPORTED_ERROR = '当前页面不支持嵌入，请在数字孪生平台中直接打开' // 嵌入模式不支持目标页面时的提示
const EMBED_INVALID_TOKEN_ERROR = '嵌入地址中的 API Key 格式不正确' // 嵌入令牌格式无效时的提示
const EMBED_PERMISSION_ERROR = 'API Key 对应用户没有访问此页面所需的权限' // 嵌入会话权限不足时的提示

// 不允许通过 API Key 嵌入访问的路由名集合
const EMBED_EXCLUDED_ROUTES = new Set([
  'login',
  'public-dashboard',
  'profile',
  'forbidden',
  'not-found',
])

declare module 'vue-router' {
  /** 路由元信息扩展字段。 */
  interface RouteMeta {
    /** 是否允许匿名访问。 */
    anonymous?: boolean
    /** 访问路由所需的权限码列表。 */
    permissions?: readonly string[]
    /** 多权限码校验模式。 */
    permissionMode?: 'all' | 'any'
    /** 页面标题。 */
    title?: string
  }
}

/**
 * 校验并规范化回跳地址，仅允许站内相对路径。
 * @param raw 原始回跳参数
 */
export function safeReturnTarget(raw: unknown): string {
  if (typeof raw !== 'string' || raw === '') return '/'
  return raw.startsWith('/') && !raw.startsWith('//') ? raw : '/'
}

/**
 * 从查询参数值中提取单一字符串，非字符串返回 null。
 * @param raw 原始查询参数值
 */
function singleQueryValue(raw: unknown): string | null {
  return typeof raw === 'string' ? raw : null
}

/**
 * 判断查询参数对象是否自身包含指定键。
 * @param query 路由查询参数对象
 * @param key 待检查的键名
 */
function hasQuery(query: LocationQuery, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(query, key)
}

/**
 * 判断目标路由是否允许通过嵌入会话访问。
 * @param to 目标路由对象
 */
export function isEmbeddableRoute(to: RouteLocationNormalized): boolean {
  if (to.path === '/profile' || to.path.startsWith('/system/')) return false
  if (to.meta.anonymous) return false
  return !EMBED_EXCLUDED_ROUTES.has(String(to.name ?? ''))
}

/**
 * 生成移除嵌入令牌并写入嵌入标记与主题参数后的替换地址。
 * @param to 目标路由对象
 * @param themeId 生效的嵌入主题标识
 */
function cleanedEmbedLocation(
  to: RouteLocationNormalized,
  themeId: string,
): { path: string; query: LocationQueryRaw; hash: string; replace: true } {
  const query: LocationQueryRaw = { ...to.query }
  delete query[EMBED_TOKEN_QUERY]
  query[EMBED_MARKER_QUERY] = EMBED_MARKER_VALUE
  query[EMBED_THEME_QUERY] = themeId
  return { path: to.path, query, hash: to.hash, replace: true }
}

/** 认证状态仓库类型。 */
type AuthStore = ReturnType<typeof useAuthStore>
/** 嵌入上下文类型。 */
type EmbedContext = ReturnType<typeof useEmbedContext>
/** 路由守卫返回值类型。 */
type GuardResult = true | RouteLocationRaw

/** 嵌入查询参数检查结果。 */
interface EmbedQueryState {
  hasToken: boolean
}

/** 在途嵌入会话兑换任务信息。 */
interface PendingEmbedExchange {
  generation: number
  result: Promise<boolean>
}

/** 嵌入导航代际与在途兑换任务状态。 */
interface EmbedNavigationState {
  generation: number
  pending: PendingEmbedExchange | null
}

/**
 * 根据路由查询参数预置嵌入模式与刷新错误状态。
 * @param to 目标路由对象
 * @param embed 嵌入上下文
 */
function prepareEmbedQuery(
  to: RouteLocationNormalized,
  embed: EmbedContext,
): EmbedQueryState {
  const hasToken = hasQuery(to.query, EMBED_TOKEN_QUERY)
  const hasMarker =
    singleQueryValue(to.query[EMBED_MARKER_QUERY]) === EMBED_MARKER_VALUE
  if (hasToken) activateEmbed(singleQueryValue(to.query[EMBED_THEME_QUERY]))
  if (hasMarker && !embed.isEmbedded.value) {
    activateEmbed(singleQueryValue(to.query[EMBED_THEME_QUERY]))
    showEmbedError(EMBED_RELOAD_ERROR)
  }
  return { hasToken }
}

/**
 * 基于查询参数中的 API Key 启动嵌入会话并返回脱敏后的目标地址。
 * @param to 目标路由对象
 * @param auth 认证状态仓库
 * @param embed 嵌入上下文
 * @param navigation 嵌入导航状态
 */
function startEmbedFromQuery(
  to: RouteLocationNormalized,
  auth: AuthStore,
  embed: EmbedContext,
  navigation: EmbedNavigationState,
): RouteLocationRaw {
  const apiKey = singleQueryValue(to.query[EMBED_TOKEN_QUERY])
  const generation = navigation.generation + 1
  navigation.generation = generation
  navigation.pending = null
  if (!isEmbeddableRoute(to)) {
    auth.clear()
    showEmbedError(EMBED_UNSUPPORTED_ERROR)
  } else if (apiKey === null || !apiKey.startsWith('dtk_')) {
    auth.clear()
    showEmbedError(EMBED_INVALID_TOKEN_ERROR)
  } else {
    navigation.pending = {
      generation,
      result: auth.startEmbedSession(
        apiKey,
        singleQueryValue(to.query[EMBED_THEME_QUERY]),
      ),
    }
  }
  const cleaned = cleanedEmbedLocation(
    to,
    embed.themeId.value ?? normalizeEmbedTheme(null),
  )
  persistEmbedAddress(embed, to.fullPath)
  return cleaned
}

/**
 * 等待当前最新的在途嵌入会话兑换完成。
 * @param navigation 嵌入导航状态
 */
async function awaitPendingEmbedExchange(
  navigation: EmbedNavigationState,
): Promise<void> {
  for (;;) {
    const pending = navigation.pending
    if (pending === null) return
    await pending.result
    if (navigation.pending?.generation !== pending.generation) continue
    navigation.pending = null
    return
  }
}

/**
 * 执行已激活嵌入模式下的路由准入、续期与权限校验。
 * @param to 目标路由对象
 * @param auth 认证状态仓库
 * @param embed 嵌入上下文
 * @param navigation 嵌入导航状态
 */
async function guardEmbeddedRoute(
  to: RouteLocationNormalized,
  auth: AuthStore,
  embed: EmbedContext,
  navigation: EmbedNavigationState,
): Promise<GuardResult> {
  await awaitPendingEmbedExchange(navigation)
  if (!isEmbeddableRoute(to)) {
    showEmbedError(EMBED_UNSUPPORTED_ERROR)
    return true
  }
  if (!auth.isAuthenticated) {
    if (embed.error.value === null) showEmbedError(EMBED_RELOAD_ERROR)
    return true
  }
  if (
    isTokenExpired(auth.accessToken, REFRESH_SKEW_S) &&
    !(await auth.refresh())
  ) {
    return true
  }
  const required = to.meta.permissions ?? []
  if (!isAllowed(auth.permissions, required, to.meta.permissionMode)) {
    showEmbedError(EMBED_PERMISSION_ERROR)
    return true
  }
  if (embed.error.value !== null) clearEmbedError()
  return true
}

/**
 * 处理嵌入模式下的导航判定；非嵌入访问返回 null。
 * @param to 目标路由对象
 * @param auth 认证状态仓库
 * @param embed 嵌入上下文
 * @param query 嵌入查询参数检查结果
 * @param navigation 嵌入导航状态
 */
async function guardEmbedMode(
  to: RouteLocationNormalized,
  auth: AuthStore,
  embed: EmbedContext,
  query: EmbedQueryState,
  navigation: EmbedNavigationState,
): Promise<GuardResult | null> {
  if (query.hasToken) return startEmbedFromQuery(to, auth, embed, navigation)
  if (!embed.isEmbedded.value) return null
  return await guardEmbeddedRoute(to, auth, embed, navigation)
}

/**
 * 将当前地址规范化为不含 API Key 的嵌入地址。
 * @param embed 嵌入上下文
 * @param address 待规范化的地址字符串
 */
function persistEmbedAddress(
  embed: EmbedContext,
  address = window.location.href,
): void {
  if (!embed.isEmbedded.value) return
  const themeId = embed.themeId.value ?? normalizeEmbedTheme(null)
  const url = new URL(address, window.location.origin)
  if (
    !url.searchParams.has(EMBED_TOKEN_QUERY) &&
    url.searchParams.get(EMBED_MARKER_QUERY) === EMBED_MARKER_VALUE &&
    url.searchParams.get(EMBED_THEME_QUERY) === themeId
  ) {
    return
  }
  url.searchParams.delete(EMBED_TOKEN_QUERY)
  url.searchParams.set(EMBED_MARKER_QUERY, EMBED_MARKER_VALUE)
  url.searchParams.set(EMBED_THEME_QUERY, themeId)
  const target = `${url.pathname}${url.search}${url.hash}`
  const state: unknown = window.history.state
  window.history.replaceState(state, '', target)
}

/**
 * 执行普通浏览器访问下的登录态、令牌续期与权限校验。
 * @param to 目标路由对象
 * @param auth 认证状态仓库
 */
async function guardBrowserRoute(
  to: RouteLocationNormalized,
  auth: AuthStore,
): Promise<GuardResult> {
  if (to.meta.anonymous) {
    if (
      to.name === 'login' &&
      auth.isAuthenticated &&
      !auth.isRefreshRetryPending &&
      !isTokenExpired(auth.accessToken, REFRESH_SKEW_S)
    ) {
      return safeReturnTarget(to.query.returnUrl)
    }
    return true
  }
  if (!auth.isAuthenticated) {
    return { name: 'login', query: { returnUrl: to.fullPath } }
  }
  if (
    isTokenExpired(auth.accessToken, REFRESH_SKEW_S) &&
    !(await auth.refresh())
  ) {
    if (!auth.isRefreshRetryPending) {
      return { name: 'login', query: { returnUrl: to.fullPath } }
    }
  }
  const required = to.meta.permissions ?? []
  return isAllowed(auth.permissions, required, to.meta.permissionMode)
    ? true
    : { name: 'forbidden' }
}

/**
 * 在路由实例上注册认证、权限与嵌入会话守卫及标题同步钩子。
 * @param router 应用路由实例
 */
export function installAuthGuard(router: Router): void {
  const embedNavigation: EmbedNavigationState = {
    generation: 0,
    pending: null,
  }
  setUnauthorizedRedirect(() => {
    void router.replace({
      name: 'login',
      query: { returnUrl: router.currentRoute.value.fullPath },
    })
  })

  router.beforeEach(async (to) => {
    const embed = useEmbedContext()
    const query = prepareEmbedQuery(to, embed)
    const auth = useAuthStore()
    const embedResult = await guardEmbedMode(
      to,
      auth,
      embed,
      query,
      embedNavigation,
    )
    return embedResult ?? (await guardBrowserRoute(to, auth))
  })

  router.afterEach((to, _from, failure) => {
    if (failure !== undefined) return
    persistEmbedAddress(useEmbedContext())
    const title = to.meta.title
    document.title = title ? `${title} · 数字孪生平台` : '数字孪生平台'
  })
}
