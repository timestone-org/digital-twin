/** @fileoverview 点位替换校验状态，输入改变或关闭时作废旧结果。 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { describeError } from '@/composables/useAsyncList'
import {
  validateReplacementPoints,
  type PointValidation,
} from './pointBatchValidation'
import type { PointReplacement } from './batchConfig'
/**
 * 判断当前替换方案的校验结果是否完整且全部通过。
 * @param checked 已完成校验的方案快照键
 * @param key 当前方案快照键
 * @param results 校验结果列表
 */
function isValid(
  checked: string,
  key: string,
  results: readonly PointValidation[],
): boolean {
  return (
    checked === key &&
    results.length > 0 &&
    results.every((result) => result.valid)
  )
}
/**
 * 将校验异常转换为可读错误文案。
 * @param caught 捕获的异常值
 */
function failureMessage(caught: unknown): string {
  return caught instanceof Error
    ? caught.message || '校验失败'
    : describeError(caught)
}
/**
 * 创建批量点位替换校验状态与触发器。
 * @param plan 获取当前替换方案列表
 * @param open 获取弹窗是否打开
 */
export function usePointBatchCheck(
  plan: () => readonly PointReplacement[],
  open: () => boolean,
) {
  const loading = ref(false),
    error = ref(''),
    results = ref<PointValidation[]>([])
  const checked = ref('')
  const key = computed(() => JSON.stringify(plan()))
  const raced = useRacedFetch()
  /** 取消在途校验并重置结果状态。 */
  function cancel(): void {
    raced.cancel()
    loading.value = false
    checked.value = ''
    error.value = ''
    results.value = []
  }
  watch([key, open], cancel)
  onBeforeUnmount(cancel)
  /** 执行当前替换方案的批量点位校验。 */
  async function check(): Promise<void> {
    if (!open() || plan().length === 0) return
    const snapshot = key.value
    loading.value = true
    error.value = ''
    results.value = []
    checked.value = ''
    await raced.run(
      (signal) =>
        validateReplacementPoints(
          plan().map((row) => row.after),
          signal,
        ),
      {
        ok: (value) => {
          results.value = value
          checked.value = snapshot
        },
        fail: (caught) => {
          error.value = failureMessage(caught)
        },
        settled: () => {
          loading.value = false
        },
      },
    )
  }
  const valid = computed(() => isValid(checked.value, key.value, results.value))
  return { loading, error, results, valid, check }
}
