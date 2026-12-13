/** @fileoverview 趋势页签切回时只重查已提交的条件，查询完成时间与采样时间分开。 */
import { onActivated, onDeactivated, ref, watch, type Ref } from 'vue'
import { formatTimeOfDay } from '@/utils/datetime'

interface TrendRequest {
  loading: Ref<boolean>
  selected: Readonly<Ref<readonly string[]>>
  dirty: Readonly<Ref<boolean>>
  failure: Readonly<Ref<string | null>>
  dispose: () => void
  query: () => Promise<void>
}

/** 离开时释放请求，保留尚未应用的选择。
 * @param trend 当前点位或台账图的查询状态
 * @param options 参与本次查询的时间范围和统计条件
 */
export function useTrendRefresh(trend: TrendRequest, options: () => unknown) {
  const completedAt = ref('')
  let resume = false
  let active = true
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
      // dirty 比较的是上次完成的结果；在途查询要对照刚提交的条件。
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
