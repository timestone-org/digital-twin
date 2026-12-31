/** @fileoverview 每个 AppShell 单独保存当前页面仍生效的警告。 */
import { inject, onBeforeUnmount, provide, shallowRef, useId, watch } from 'vue'
import type { InjectionKey, ShallowRef } from 'vue'

/** 单个页面警告条目的数据结构。 */
export interface PageWarningItem {
  id: string
  title: string
  message: string
}

// 页面警告注入键
const PAGE_WARNINGS: InjectionKey<ShallowRef<readonly PageWarningItem[]>> =
  Symbol('page-warnings')

/** 在当前外壳作用域提供页面警告列表。 */
export function providePageWarnings(): void {
  provide(PAGE_WARNINGS, shallowRef<readonly PageWarningItem[]>([]))
}

/** 读取当前外壳作用域的页面警告列表。 */
export function usePageWarnings() {
  return inject(PAGE_WARNINGS, null)
}

/** 将页面警告注册到所属外壳并随来源更新或卸载同步；无宿主时返回 false。
 * @param source 页面当前的警告内容
 */
export function usePageWarning(
  source: Pick<PageWarningItem, 'title' | 'message'>,
) {
  const warnings = usePageWarnings()
  if (!warnings) return false
  const id = useId()
  /** 返回排除当前警告后的其余警告列表。 */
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
