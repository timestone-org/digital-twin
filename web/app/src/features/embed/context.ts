/** @fileoverview 嵌入页面的文档级状态，管理外壳形态、主题覆盖与不可用原因。 */

import { readonly, ref, type DeepReadonly, type Ref } from 'vue'
import { DEFAULT_THEME_ID, listThemes } from '@dt/tokens'

export const EMBED_MARKER_QUERY = 'embed' // 嵌入模式标记查询参数名
export const EMBED_TOKEN_QUERY = 'token' // 嵌入凭据查询参数名
export const EMBED_THEME_QUERY = 'theme' // 嵌入主题查询参数名
export const EMBED_MARKER_VALUE = '1' // 嵌入模式启用标记值

// 刷新后缺失嵌入凭据时展示的错误提示
export const EMBED_RELOAD_ERROR =
  '嵌入凭据只在当前页面内有效，请由宿主页面重新加载此内容'

const THEME_IDS = new Set(listThemes().map((theme) => theme.id)) // 支持的内置主题标识集合

/** 嵌入模式只读上下文状态。 */
interface EmbedContext {
  isEmbedded: DeepReadonly<Ref<boolean>>
  themeId: DeepReadonly<Ref<string | null>>
  error: DeepReadonly<Ref<string | null>>
}

/** 读取当前页面初始查询参数。 */
function initialQuery(): URLSearchParams | null {
  if (typeof window === 'undefined') return null
  return new URLSearchParams(window.location.search)
}

const query = initialQuery()
const startsWithToken = query?.has(EMBED_TOKEN_QUERY) ?? false
const startsWithMarker = query?.get(EMBED_MARKER_QUERY) === EMBED_MARKER_VALUE
const startsEmbedded = startsWithToken || startsWithMarker

const isEmbedded = ref(startsEmbedded)
const themeId = ref<string | null>(
  startsEmbedded ? normalizeEmbedTheme(query?.get(EMBED_THEME_QUERY)) : null,
)
const error = ref<string | null>(
  startsWithMarker && !startsWithToken ? EMBED_RELOAD_ERROR : null,
)

const context: EmbedContext = {
  isEmbedded: readonly(isEmbedded),
  themeId: readonly(themeId),
  error: readonly(error),
}

/**
 * 规范化嵌入主题标识，缺失或无效时回落为默认主题。
 * @param raw 外部传入的主题值
 */
export function normalizeEmbedTheme(raw: unknown): string {
  return typeof raw === 'string' && THEME_IDS.has(raw) ? raw : DEFAULT_THEME_ID
}

/**
 * 启用嵌入模式并设置主题覆盖。
 * @param theme 外部传入的主题值
 */
export function activateEmbed(theme: unknown): void {
  isEmbedded.value = true
  themeId.value = normalizeEmbedTheme(theme)
  error.value = null
}

/**
 * 以指定错误原因将页面切换为嵌入不可用状态。
 * @param message 对外展示的错误提示
 */
export function showEmbedError(message: string): void {
  isEmbedded.value = true
  error.value = message
}

/** 清掉错误但保留嵌入形态与主题，重新交换凭据时使用。 */
export function clearEmbedError(): void {
  error.value = null
}

/** 恢复普通页面形态。主要供隔离测试与同文档退出嵌入时使用。 */
export function resetEmbedContext(): void {
  isEmbedded.value = false
  themeId.value = null
  error.value = null
}

/** 返回嵌入模式只读上下文。 */
export function useEmbedContext(): EmbedContext {
  return context
}
