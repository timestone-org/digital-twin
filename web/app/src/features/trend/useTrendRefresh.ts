/** @fileoverview 趋势页签切回时仅重查已提交条件，并将查询完成时间与采样时间分离。 */
import { onActivated, onDeactivated, ref, watch, type Ref } from 'vue'
import { formatTimeOfDay } from '@/utils/datetime'

/** 趋势图表查询状态与控制接口。 */
interface TrendRequest {
  loading: Ref<boolean>
  selected: Readonly<Ref<readonly string[]>>
  dirty: Readonly<Ref<boolean>>
  failure: Readonly<Ref<string | null>>
  dispose: () => void
  query: () => Promise<void>
}

/**
 * 管理趋势页签离开时的请求释放与返回时的条件重查。
 * @param trend 当前点位或台账图的查询状态
 * @param options 参与本次查询的时间范围和统计条件
 */
export function useTrendRefresh(trend: TrendRequest, options: () => unknown) {
  const completedAt = ref('')
  let resume = false
  let active = true
  /** 生成当前选择与查询条件的对比标识。 */
  const choice = () => JSON.stringify([trend.selected.value, options()])
  let submitted = ''

  watch(
    trend.loading,
    (loading) => {
      if (!active) return
      if (loading) {
        submitted = choice()
        return
      }
      completedAt.value = trend.failure.value ? '' : formatTimeOfDay()
    },
    { flush: 'sync' },
  )

  onDeactivated(() => {
    active = false
    resume =
      trend.selected.value.length > 0 &&
      (trend.loading.value
        ? submitted === choice()
        : !trend.dirty.value && !!completedAt.value)
    trend.dispose()
    trend.loading.value = false
  })
  onActivated(() => {
    active = true
    if (!resume) return
    resume = false
    void trend.query()
  })
  return completedAt
}
