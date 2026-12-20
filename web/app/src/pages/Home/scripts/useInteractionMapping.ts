/** @fileoverview 当前导入包的联动引用映射确认状态。 */
import { computed, ref, watch } from 'vue'
import type { DashboardExportPayload } from '@dt/contracts'
import { inspectImportInteractions } from '@/features/dashboard/importInteractions'

/**
 * 管理导入包中联动引用的目标节点映射。
 * @param payload 当前导入包的读取函数
 */
export function useInteractionMapping(
  payload: () => DashboardExportPayload | null,
) {
  const choices = ref(new Map<string, string>())
  const review = computed(() => {
    const packed = payload()
    return packed === null ? null : inspectImportInteractions(packed)
  })
  watch(
    payload,
    () => {
      choices.value = new Map()
    },
    { flush: 'sync' },
  )
  const ready = computed(() => {
    const current = review.value
    return (
      current !== null &&
      current.problems.length === 0 &&
      current.references.every(({ value }) => choices.value.has(value))
    )
  })
  const map = computed(() => {
    const references = review.value?.references
    if (!ready.value || references === undefined || references.length === 0)
      return undefined
    return Object.fromEntries(
      references.map(({ value }) => [value, choices.value.get(value) ?? '']),
    )
  })
  /**
   * 为指定联动引用设置或清除目标节点映射。
   * @param reference 待映射的旧引用标识
   * @param key 目标节点标识
   */
  function choose(reference: string, key: string): void {
    if (
      review.value?.references.some((item) => item.value === reference) !== true
    )
      return
    if (review.value.options.some((item) => item.value === key))
      choices.value.set(reference, key)
    else choices.value.delete(reference)
  }
  return { choices, review, ready, map, choose }
}
