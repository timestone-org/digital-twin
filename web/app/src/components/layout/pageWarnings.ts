/** @fileoverview 每个 AppShell 单独保存当前页面仍生效的警告。 */
import { inject, onBeforeUnmount, provide, shallowRef, useId, watch } from 'vue'
import type { InjectionKey, ShallowRef } from 'vue'

export interface PageWarningItem {
  id: string
  title: string
  message: string
}

const PAGE_WARNINGS: InjectionKey<ShallowRef<readonly PageWarningItem[]>> =
  Symbol('page-warnings')

export function providePageWarnings(): void {
  provide(PAGE_WARNINGS, shallowRef<readonly PageWarningItem[]>([]))
}

export function usePageWarnings() {
  return inject(PAGE_WARNINGS, null)
}

/** 警告随来源更新或撤下，独立渲染的面板保留行内提示。
 * @param source 页面当前的警告内容
 */
export function usePageWarning(
  source: Pick<PageWarningItem, 'title' | 'message'>,
) {
  const warnings = usePageWarnings()
  if (!warnings) return false
  const id = useId()
  const others = () => warnings.value.filter((item) => item.id !== id)
  watch(
    [() => source.title, () => source.message],
    ([title, message]) => {
      warnings.value = [{ id, title, message }, ...others()]
    },
    { immediate: true },
  )
  onBeforeUnmount(() => {
    warnings.value = others()
  })
  return true
}
