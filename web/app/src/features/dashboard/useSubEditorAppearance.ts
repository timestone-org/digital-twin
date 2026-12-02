/** @fileoverview 子编辑器的模块预览使用所在大屏的主题、底纹和卡片缺省。 */
import type { DashboardPayload } from '@dt/contracts'
import { mergeCardChrome } from '@dt/runtime'
import { computed, ref } from 'vue'
import { useDashboardTheme } from './useDashboardTheme'

export type SubEditorAppearance = Pick<
  DashboardPayload,
  'themeJson' | 'chromeJson'
>

/** 将大屏外观应用到预览舞台，节点覆盖仍由 ModuleRenderer 合并。 */
export function useSubEditorAppearance(
  source: () => SubEditorAppearance | null | undefined,
) {
  const stage = ref<HTMLElement | null>(null)
  useDashboardTheme(stage, () => source()?.themeJson)
  const cardChrome = computed(() => {
    const dashboard = source()
    return dashboard
      ? mergeCardChrome(dashboard.chromeJson.card, null)
      : undefined
  })
  return { stage, cardChrome }
}
