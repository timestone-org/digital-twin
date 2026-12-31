/** @fileoverview 子编辑器的模块预览使用所在大屏的主题、底纹和卡片缺省。 */
import type { DashboardPayload } from '@dt/contracts'
import { mergeCardChrome } from '@dt/runtime'
import { computed, ref } from 'vue'
import { useDashboardTheme } from './useDashboardTheme'

/** 子编辑器可继承的大屏外观字段。 */
export type SubEditorAppearance = Pick<
  DashboardPayload,
  'themeJson' | 'chromeJson'
>

/**
 * 将大屏外观应用到预览舞台。
 * @param source 返回当前大屏外观数据的函数
 */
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
