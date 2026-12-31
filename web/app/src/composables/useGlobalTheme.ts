/** @fileoverview 将当前生效主题同步应用到文档根元素。 */

import { watchEffect } from 'vue'
import { applyTheme } from '@dt/tokens'

import { useThemePreference } from './useThemePreference'
import { useEmbedContext } from '@/features/embed/context'

/** 监听主题偏好与嵌入上下文并应用对应主题。 */
export function useGlobalTheme(): void {
  const { resolvedId } = useThemePreference()
  const embed = useEmbedContext()
  watchEffect(() => {
    applyTheme(
      document.documentElement,
      embed.isEmbedded.value ? embed.themeId.value : resolvedId.value,
    )
  })
}
