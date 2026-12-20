/** @fileoverview 折外预测数据加载与按组合过滤的统计派生，供详情页图表与分析视图共用。 */

import {
  computed,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
  type ComputedRef,
  type Ref,
} from 'vue'
import type { ModelPrediction } from '@dt/contracts'

import * as hvac from '@/api/hvac'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { formatSet, isCovered } from '@/features/hvac/modelView'
import {
  foldStatsOf,
  meanAbsError,
  topErrorsOf,
  type FoldStat,
} from './foldStats'

export const OUT_OF_FOLD_PAGE_SIZE = 200 // 折外预测单页拉取条数
export const SCATTER_MAX_ROWS = 2000 // 折外预测最大拉取条数

/** 折外预测数据集合与派生统计。 */
export interface OutOfFold {
  rows: Ref<ModelPrediction[]>
  total: Ref<number>
  loading: Ref<boolean>
  error: Ref<string | null>
  filtered: ComputedRef<ModelPrediction[]>
  hotRows: ComputedRef<ModelPrediction[]>
  hotMae: ComputedRef<number | null>
  missedCount: ComputedRef<number>
  foldStats: ComputedRef<FoldStat[]>
  topErrors: ComputedRef<ModelPrediction[]>
  reload: () => void
}

/**
 * 加载模型折外预测数据并提供按组合过滤的统计指标。
 * @param modelId 当前模型标识访问器
 * @param setFilter 服务组合过滤键访问器
 */
export function useOutOfFold(
  modelId: () => string,
  setFilter: () => string,
): OutOfFold {
  const source = usePagedRows(modelId)
  return { ...source, ...derive(source.rows, setFilter) }
}

/**
 * 管理指定模型折外预测记录的加载状态与取消生命周期。
 * @param modelId 当前模型标识访问器
 */
function usePagedRows(modelId: () => string) {
  const rows = shallowRef<ModelPrediction[]>([])
  const total = ref(0)
  const loading = ref(false)
  const error = ref<string | null>(null)
  const raced = useRacedFetch()

  watch(
    modelId,
    () => {
      raced.cancel()
      rows.value = []
      total.value = 0
      loading.value = false
      error.value = null
    },
    { flush: 'sync' },
  )
  onBeforeUnmount(() => raced.cancel())

  /** 重置状态并启动折外预测数据加载。 */
  async function run(): Promise<void> {
    rows.value = []
    total.value = 0
    error.value = null
    if (modelId() === '') return
    loading.value = true
    await raced.run(pull, {
      ok: () => {},
      fail: (caught) => {
        error.value = describeError(caught)
        rows.value = []
      },
      settled: () => (loading.value = false),
    })
  }

  /**
   * 持续拉取折外预测数据直到全部加载或达到上限。
   * @param signal 请求取消信号
   */
  async function pull(signal: AbortSignal): Promise<void> {
    let page = 1
    for (;;) {
      const got = await hvac.listModelPredictions(modelId(), {
        page,
        size: OUT_OF_FOLD_PAGE_SIZE,
      })
      if (signal.aborted) return
      rows.value = [...rows.value, ...got.items]
      total.value = got.total
      const drained = page * OUT_OF_FOLD_PAGE_SIZE >= got.total
      if (drained || rows.value.length >= SCATTER_MAX_ROWS) return
      page += 1
    }
  }

  return { rows, total, loading, error, reload: (): void => void run() }
}

/**
 * 计算当前服务组合过滤条件下的折外预测派生统计。
 * @param rows 原始折外预测记录列表
 * @param setFilter 服务组合过滤键访问器
 */
function derive(rows: Ref<ModelPrediction[]>, setFilter: () => string) {
  const filtered = computed(() => {
    const wanted = setFilter()
    if (wanted === '') return rows.value
    return rows.value.filter((row) => formatSet(row.running_set) === wanted)
  })
  const hotRows = computed(() =>
    filtered.value.filter((row) => row.actual_minutes > 0),
  )
  return {
    filtered,
    hotRows,
    hotMae: computed(() => meanAbsError(hotRows.value)),
    missedCount: computed(
      () => filtered.value.filter((row) => !isCovered(row)).length,
    ),
    foldStats: computed(() => foldStatsOf(filtered.value)),
    topErrors: computed(() => topErrorsOf(filtered.value)),
  }
}
