/** @fileoverview 管理全局主题偏好及跟随系统时的实际生效主题。 */

import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'
import { DEFAULT_THEME_ID, listThemes, type ThemeDefinition } from '@dt/tokens'

const STORAGE_KEY = 'dt.theme' // 主题偏好的存储键
const LIGHT_QUERY = '(prefers-color-scheme: light)' // 系统浅色偏好媒体查询
const LIGHT_THEME_ID = 'light' // 跟随系统浅色时的主题标识

export const SYSTEM_PREFERENCE = 'system' // 跟随系统偏好的标识值

/** 主题标识或跟随系统偏好值。 */
export type ThemePreference = string

/**
 * 判断主题偏好值是否受支持。
 * @param id 待校验的主题偏好值
 */
function isKnownPreference(id: string): boolean {
  return (
    id === SYSTEM_PREFERENCE || listThemes().some((theme) => theme.id === id)
  )
}

/** 读取已保存且有效的主题偏好值。 */
function read(): ThemePreference {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw !== null && isKnownPreference(raw) ? raw : DEFAULT_THEME_ID
  } catch {
    return DEFAULT_THEME_ID
  }
}

const preference: Ref<ThemePreference> = ref(read())

watch(
  preference,
  (next) => {
    try {
      localStorage.setItem(STORAGE_KEY, next)
      // eslint-disable-next-line no-empty
    } catch {}
  },
  { flush: 'sync' },
)

const systemPrefersLight = ref(false)
let systemWatched = false

/** 启动对系统深浅色偏好的监听。 */
function watchSystemScheme(): void {
  if (systemWatched) return
  systemWatched = true
  if (typeof window === 'undefined') return
  if (typeof window.matchMedia !== 'function') return
  const query = window.matchMedia(LIGHT_QUERY)
  systemPrefersLight.value = query.matches
  if (typeof query.addEventListener !== 'function') return
  query.addEventListener('change', (event) => {
    systemPrefersLight.value = event.matches
  })
}

const resolvedId: ComputedRef<string> = computed(() => {
  if (preference.value !== SYSTEM_PREFERENCE) return preference.value
  return systemPrefersLight.value ? LIGHT_THEME_ID : DEFAULT_THEME_ID
})

const options: ComputedRef<readonly ThemeDefinition[]> = computed(() =>
  listThemes(),
)

/**
 * 更新当前主题偏好，无效值回退为默认主题。
 * @param id 主题标识或跟随系统偏好值
 */
function setPreference(id: ThemePreference): void {
  preference.value = isKnownPreference(id) ? id : DEFAULT_THEME_ID
}

/** 主题偏好状态与操作句柄。 */
export interface ThemePreferenceHandle {
  /** 当前选择的主题偏好值。 */
  preference: Ref<ThemePreference>
  /** 实际生效的主题标识。 */
  resolvedId: ComputedRef<string>
  setPreference: (id: ThemePreference) => void
  options: ComputedRef<readonly ThemeDefinition[]>
}

/** 获取全局主题偏好句柄。 */
export function useThemePreference(): ThemePreferenceHandle {
  watchSystemScheme()
  return { preference, resolvedId, setPreference, options }
}
