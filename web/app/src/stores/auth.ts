/** @fileoverview 登录会话状态管理，负责令牌与用户信息维护、普通与嵌入会话切换及权限判断。 */

import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { AuthUser } from '@dt/contracts'
import { useToast } from '@dt/ui'

import * as authApi from '@/api/auth'
import { TransportError, configureApiClient } from '@/api/client'
import { MAX_TIMEOUT_MS, REFRESH_SKEW_S } from '@/config/app'
import { isTokenExpired, readTokenExpiry } from '@/features/auth/jwt'
import { isAllowed } from '@/features/auth/permissions'
import { withSessionLock } from '@/features/auth/sessionLock'
import {
  STORAGE_KEYS,
  readItem,
  readJson,
  removeItem,
  subscribeSessionChange,
  writeItem,
} from '@/features/auth/tokenStore'
import {
  activateEmbed,
  clearEmbedError,
  showEmbedError,
  useEmbedContext,
} from '@/features/embed/context'

const REFRESH_RETRY_MS = 5_000 // 刷新遇到网络故障后的重试间隔（毫秒）

/** 未授权时的跳转回调。 */
let redirectToLogin: (() => void) | null = null

/** 页面级监听的注销回调。 */
let detachPageListeners: (() => void) | null = null

/**
 * 注册未授权时的登录页跳转动作。
 * @param fn 跳转回调
 */
export function setUnauthorizedRedirect(fn: () => void): void {
  redirectToLogin = fn
}

export const useAuthStore = defineStore('auth', () => {
  const embed = useEmbedContext()
  const accessToken = ref<string | null>(
    embed.isEmbedded.value ? null : readItem(STORAGE_KEYS.accessToken),
  )
  const refreshToken = ref<string | null>(
    embed.isEmbedded.value ? null : readItem(STORAGE_KEYS.refreshToken),
  )
  const user = ref<AuthUser | null>(
    embed.isEmbedded.value ? null : readJson<AuthUser>(STORAGE_KEYS.user),
  )

  const isAuthenticated = computed(() => accessToken.value !== null)
  const permissions = computed(() => new Set(user.value?.permissions ?? []))
  const displayName = computed(
    () => user.value?.full_name || user.value?.username || '',
  )

  let refreshTimer: ReturnType<typeof setTimeout> | null = null
  let inFlightRefresh: Promise<boolean> | null = null
  let embedApiKey: string | null = null
  let embedExpiresAtMs: number | null = null
  const isRefreshRetryPending = ref(false)
  let hasExpiredNoticePending = false
  let sessionGeneration = 0

  /** 取消已安排的定时刷新任务。 */
  function cancelScheduledRefresh(): void {
    if (refreshTimer !== null) {
      clearTimeout(refreshTimer)
      refreshTimer = null
    }
  }

  /** 根据当前会话有效期安排下一次主动刷新。 */
  function scheduleRefresh(): void {
    cancelScheduledRefresh()
    const token = accessToken.value
    if (token === null) return
    const expiry = embed.isEmbedded.value
      ? embedExpiresAtMs === null
        ? null
        : embedExpiresAtMs / 1000
      : readTokenExpiry(token)
    if (!embed.isEmbedded.value && refreshToken.value === null) return
    if (embed.isEmbedded.value && embedApiKey === null) return
    if (expiry === null) return
    const delay = (expiry - REFRESH_SKEW_S) * 1000 - Date.now()
    refreshTimer = setTimeout(
      () => {
        void refresh()
      },
      Math.min(Math.max(delay, 0), MAX_TIMEOUT_MS),
    )
  }

  /** 安排刷新失败后的短间隔重试。 */
  function scheduleRetry(): void {
    cancelScheduledRefresh()
    if (refreshToken.value === null) return
    refreshTimer = setTimeout(() => {
      void refresh()
    }, REFRESH_RETRY_MS)
  }

  /**
   * 写入并持久化普通登录会话。
   * @param result 登录或刷新返回的会话结果
   */
  function setSession(result: authApi.SessionResult): void {
    if (embed.isEmbedded.value) return
    isRefreshRetryPending.value = false
    hasExpiredNoticePending = false
    accessToken.value = result.token.access_token
    refreshToken.value = result.token.refresh_token
    user.value = result.user
    writeItem(STORAGE_KEYS.accessToken, result.token.access_token)
    writeItem(STORAGE_KEYS.refreshToken, result.token.refresh_token)
    writeItem(STORAGE_KEYS.user, JSON.stringify(result.user))
    scheduleRefresh()
  }

  /**
   * 写入仅在当前页面生命周期内有效的嵌入会话。
   * @param result 嵌入授权交换结果
   */
  function setEmbedSession(result: authApi.EmbedSessionResult): void {
    isRefreshRetryPending.value = false
    hasExpiredNoticePending = false
    accessToken.value = result.token.access_token
    refreshToken.value = null
    user.value = result.user
    embedExpiresAtMs = Date.now() + result.token.expires_in_s * 1000
    clearEmbedError()
    scheduleRefresh()
  }

  /** 从本地存储采纳最新的登录会话。 */
  function adoptStoredSession(): void {
    if (embed.isEmbedded.value) return
    isRefreshRetryPending.value = false
    hasExpiredNoticePending = false
    accessToken.value = readItem(STORAGE_KEYS.accessToken)
    refreshToken.value = readItem(STORAGE_KEYS.refreshToken)
    user.value = readJson<AuthUser>(STORAGE_KEYS.user)
    scheduleRefresh()
  }

  /** 与其他标签页同步登录状态及用户信息。 */
  function syncFromStorage(): void {
    if (embed.isEmbedded.value) return
    const stored = readItem(STORAGE_KEYS.accessToken)
    if (stored === accessToken.value) {
      const raw = readItem(STORAGE_KEYS.user)
      if (raw !== null && raw !== JSON.stringify(user.value)) {
        user.value = readJson<AuthUser>(STORAGE_KEYS.user)
      }
      return
    }
    if (stored !== null) {
      adoptStoredSession()
      return
    }
    if (accessToken.value === null) return
    clear()
    useToast().info('已在其他标签页退出登录')
    redirectToLogin?.()
  }

  /** 清空内存中的会话信息与刷新计划。 */
  function clearMemory(): void {
    isRefreshRetryPending.value = false
    hasExpiredNoticePending = false
    accessToken.value = null
    refreshToken.value = null
    user.value = null
    embedExpiresAtMs = null
    cancelScheduledRefresh()
  }

  /** 使当前进行中的会话请求失效。 */
  function invalidatePendingSession(): void {
    sessionGeneration += 1
    inFlightRefresh = null
  }

  /** 清除内存及持久化存储中的普通登录会话。 */
  function clearBrowserSession(): void {
    invalidatePendingSession()
    clearMemory()
    removeItem(STORAGE_KEYS.accessToken)
    removeItem(STORAGE_KEYS.refreshToken)
    removeItem(STORAGE_KEYS.user)
  }

  /** 清除当前活跃会话（兼容普通模式与嵌入模式）。 */
  function clear(): void {
    if (embed.isEmbedded.value) {
      invalidatePendingSession()
      clearMemory()
      embedApiKey = null
      return
    }
    clearBrowserSession()
  }

  /**
   * 使用账号密码建立登录会话。
   * @param username 用户名
   * @param password 密码
   */
  async function login(username: string, password: string): Promise<AuthUser> {
    const generation = sessionGeneration
    const result = await authApi.createSession(username, password)
    if (generation === sessionGeneration && !embed.isEmbedded.value) {
      setSession(result)
    }
    return result.user
  }

  /**
   * 判断指定代次的普通会话是否已被替换或切入嵌入模式。
   * @param generation 发起请求时的会话代次
   */
  function browserSessionWasReplaced(generation: number): boolean {
    return generation !== sessionGeneration || embed.isEmbedded.value
  }

  /** 轮换普通会话令牌。 */
  async function rotate(): Promise<boolean> {
    if (embed.isEmbedded.value) return false
    isRefreshRetryPending.value = false
    const generation = sessionGeneration
    const stored = readItem(STORAGE_KEYS.refreshToken)
    if (stored !== null && stored !== refreshToken.value) {
      adoptStoredSession()
      return accessToken.value !== null
    }
    const token = refreshToken.value
    if (token === null) return false
    try {
      const result = await authApi.refreshSession(token)
      if (browserSessionWasReplaced(generation)) return false
      setSession(result)
      return true
    } catch (caught) {
      if (browserSessionWasReplaced(generation)) return false
      if (caught instanceof TransportError) {
        isRefreshRetryPending.value = true
        scheduleRetry()
        return false
      }
      if (readItem(STORAGE_KEYS.refreshToken) !== token) {
        adoptStoredSession()
        return accessToken.value !== null
      }
      clearBrowserSession()
      hasExpiredNoticePending = true
      return false
    }
  }

  /**
   * 清理嵌入会话并展示失败提示。
   * @param isRenewal 是否为续期阶段失败
   */
  function failEmbedSession(isRenewal: boolean): false {
    clearMemory()
    showEmbedError(
      isRenewal
        ? '嵌入授权已失效，请由宿主页面重新加载此内容'
        : '嵌入授权建立失败，请检查 API Key 是否有效且有权访问此页面',
    )
    return false
  }

  /**
   * 使用当前 API Key 交换或续期嵌入会话。
   * @param isRenewal 是否为续期请求
   * @param generation 发起请求时的会话代次
   */
  async function exchangeEmbedSession(
    isRenewal: boolean,
    generation: number,
  ): Promise<boolean> {
    const apiKey = embedApiKey
    if (apiKey === null) return failEmbedSession(isRenewal)
    try {
      const result = await authApi.createSessionFromApiKey(apiKey)
      if (
        generation !== sessionGeneration ||
        embedApiKey !== apiKey ||
        !embed.isEmbedded.value
      ) {
        return false
      }
      setEmbedSession(result)
      return true
    } catch {
      if (generation !== sessionGeneration || embedApiKey !== apiKey)
        return false
      return failEmbedSession(isRenewal)
    }
  }

  /**
   * 启动并建立嵌入模式会话。
   * @param apiKey 嵌入访问密钥
   * @param theme 宿主传递的主题参数
   */
  async function startEmbedSession(
    apiKey: string,
    theme: unknown,
  ): Promise<boolean> {
    activateEmbed(theme)
    sessionGeneration += 1
    inFlightRefresh = null
    clearMemory()
    embedApiKey = apiKey
    return await exchangeEmbedSession(false, sessionGeneration)
  }

  /** 刷新当前会话令牌，并发请求共享同一次刷新结果。 */
  function refresh(): Promise<boolean> {
    if (inFlightRefresh !== null) return inFlightRefresh
    const running = embed.isEmbedded.value
      ? exchangeEmbedSession(true, sessionGeneration)
      : withSessionLock(rotate)
    const tracked = running.finally(() => {
      if (inFlightRefresh === tracked) inFlightRefresh = null
    })
    inFlightRefresh = tracked
    return tracked
  }

  /** 静默同步当前用户的最新信息与权限。 */
  async function syncMe(): Promise<void> {
    if (embed.isEmbedded.value) return
    if (accessToken.value === null) return
    const generation = sessionGeneration
    try {
      const fresh = await authApi.fetchMe()
      if (generation !== sessionGeneration || embed.isEmbedded.value) return
      user.value = fresh
      writeItem(STORAGE_KEYS.user, JSON.stringify(fresh))
      // eslint-disable-next-line no-empty
    } catch {}
  }

  /** 退出当前会话并尽力通知服务端吊销刷新令牌。 */
  async function logout(): Promise<void> {
    if (embed.isEmbedded.value) {
      clear()
      showEmbedError('嵌入会话已结束，请由宿主页面重新加载此内容')
      return
    }
    const token = refreshToken.value
    clearBrowserSession()
    if (token !== null) {
      try {
        await authApi.revokeSession(token)
        // eslint-disable-next-line no-empty
      } catch {}
    }
  }

  /**
   * 判断当前用户是否具备指定权限集合。
   * @param codes 所需权限编码列表
   * @param mode 匹配模式，默认要求全部满足
   */
  function can(codes: readonly string[], mode: 'all' | 'any' = 'all'): boolean {
    return isAllowed(permissions.value, codes, mode)
  }

  /** 页面恢复可见时同步会话状态并检查刷新时机。 */
  function onPageVisible(): void {
    if (document.visibilityState !== 'visible') return
    if (embed.isEmbedded.value) {
      if (accessToken.value === null) return
      if (isTokenExpired(accessToken.value, REFRESH_SKEW_S)) {
        void refresh()
        return
      }
      scheduleRefresh()
      return
    }
    syncFromStorage()
    if (accessToken.value === null) return
    if (isTokenExpired(accessToken.value, REFRESH_SKEW_S)) {
      void refresh()
      return
    }
    scheduleRefresh()
  }

  detachPageListeners?.()
  const detachStorage = subscribeSessionChange(syncFromStorage)
  document.addEventListener('visibilitychange', onPageVisible)
  detachPageListeners = () => {
    detachStorage()
    document.removeEventListener('visibilitychange', onPageVisible)
  }

  configureApiClient({
    getToken: () => accessToken.value,
    getSessionIdentity: () =>
      user.value ? `${sessionGeneration}:${user.value.id}` : null,
    onRefresh: refresh,
    onUnauthorized: (attemptedToken) => {
      if (embed.isEmbedded.value) {
        if (accessToken.value === attemptedToken) failEmbedSession(true)
        return
      }
      if (isRefreshRetryPending.value) return
      if (accessToken.value !== null && accessToken.value !== attemptedToken) {
        return
      }
      if (accessToken.value !== null || hasExpiredNoticePending) {
        hasExpiredNoticePending = false
        useToast().warning('登录状态已过期，请重新登录')
      }
      clear()
      redirectToLogin?.()
    },
  })

  scheduleRefresh()

  return {
    accessToken,
    refreshToken,
    user,
    isAuthenticated,
    isRefreshRetryPending,
    permissions,
    displayName,
    login,
    logout,
    refresh,
    startEmbedSession,
    syncMe,
    clear,
    scheduleRefresh,
    can,
  }
})
