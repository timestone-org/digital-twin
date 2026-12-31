/** @fileoverview 管理点位历史聚合查询与时间窗口切换。 */
import { computed, ref, watch, onBeforeUnmount, type Ref } from 'vue'
import type { CollectPoint, CollectHistoryAggregate } from '@dt/contracts'
import { pointHistorySeries } from './pointHistorySeries'
import {
  fetchPointAggregate,
  type PointAggregateQuery,
} from '@/api/pointHistories'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'

// 历史查询可选时间窗口列表
export const HISTORY_WINDOWS = [
  { value: '15', label: '最近 15 分钟' },
  { value: '60', label: '最近 1 小时' },
  { value: '1440', label: '最近 24 小时' },
]

/**
 * 管理当前点位的历史聚合查询与时间窗口切换。
 * @param point 当前点位引用
 */
export function usePointHistory(point: Ref<CollectPoint | null>) {
  const windowMinutes = ref('60')
  const aggregate = ref('avg')
  const result = ref<CollectHistoryAggregate | null>(null)
  const requested = ref<PointAggregateQuery | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  const raced = useRacedFetch()
  onBeforeUnmount(raced.cancel)
  /** 重新加载当前点位的历史聚合数据。 */
  async function reload(): Promise<void> {
    raced.cancel()
    result.value = null
    requested.value = null
    error.value = null
    loading.value = false
    const target = point.value
    if (target === null || !['float', 'int'].includes(target.data_type)) return
    loading.value = true
    const query = historyQuery(
      target.node_key,
      windowMinutes.value,
      aggregate.value,
    )
    requested.value = query
    await raced.run((signal) => fetchPointAggregate(query, signal), {
      ok: (value) => (result.value = value),
      fail: (caught) => (error.value = describeError(caught)),
      settled: () => (loading.value = false),
    })
  }
  watch(
    [() => point.value?.node_key, windowMinutes, aggregate],
    () => {
      void reload()
    },
    { immediate: true },
  )
  const series = computed(() => pointHistorySeries(point.value, result.value))
  return {
    windowMinutes,
    aggregate,
    result,
    requested,
    loading,
    error,
    series,
    reload,
  }
}

/**
 * 构造点位历史聚合查询参数。
 * @param nodeKey 点位键
 * @param minutesText 时间窗口分钟文本
 * @param aggregate 聚合方式
 */
function historyQuery(
  nodeKey: string,
  minutesText: string,
  aggregate: string,
): PointAggregateQuery {
  const minutes = Number(minutesText)
  const toMs = Date.now()
  return {
    nodeKeys: [nodeKey],
    fromMs: toMs - minutes * 60_000,
    toMs,
    interval: minutes <= 60 ? '1m' : '15m',
    aggregate,
  }
}
