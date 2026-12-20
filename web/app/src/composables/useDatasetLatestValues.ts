/** @fileoverview 单屏共享的台账最新值读取与定时刷新。 */
import type { BindingView, DatasetBindingDetail } from '@dt/contracts'
import type { BindingSlot } from '@dt/runtime'
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'

import {
  canRetainDatasetLatest,
  readDatasetLatest,
  type DatasetLatestReader,
  type DatasetLatestValue,
} from '@/api/datasetLatest'
import { useWorkspacePage } from '@/features/workspace/context'
import type { ReadDatasetValue } from '@/runtime/bindingReader'
import { isCurrentCalendarDay } from '@/utils/calendarDay'

import { useRacedFetch } from './useRacedFetch'

const REFRESH_MS = 60_000 // 台账最新值刷新间隔（毫秒）
const PENDING: BindingSlot = { state: 'pending' } // 未就绪占位状态
const PUBLIC_MESSAGE = '公开大屏不提供台账数据，请登录后查看' // 公开屏禁用台账提示文案

/**
 * 从绑定清单提取并排序去重的台账列标识。
 * @param bindings 绑定定义列表
 */
function datasetKeys(bindings: readonly BindingView[]): string[] {
  return [
    ...new Set(
      bindings.flatMap((binding) => {
        const detail = binding.detailJson
        return binding.sourceKind === 'dataset' &&
          detail !== null &&
          'datasetKey' in detail
          ? [detail.datasetKey]
          : []
      }),
    ),
  ].sort()
}

/**
 * 装配页面级台账最新值读取器并按周期刷新。
 * @param bindings 当前绑定清单读取函数
 * @param scope 当前页面作用域标识读取函数
 * @param isEnabled 是否允许读取台账数据
 * @param readLatest 台账最新值读取函数
 */
export function useDatasetLatestValues(
  bindings: () => readonly BindingView[],
  scope: () => string,
  isEnabled = true,
  readLatest: DatasetLatestReader = readDatasetLatest,
): ReadDatasetValue {
  const keys = computed(() => datasetKeys(bindings()))
  const values = shallowRef<ReadonlyMap<string, DatasetLatestValue>>(new Map())
  const nowMs = ref(Date.now())
  const fetch = useRacedFetch()

  /** 拉取当前台账列的最新值并更新缓存与时间戳。 */
  function refresh(): void {
    const wanted = keys.value
    void fetch.run((signal) => readLatest(wanted, signal), {
      ok: (result) => {
        values.value = retainLastValues(result, values.value)
      },
      fail: (caught) => {
        values.value = retainLastValues(
          failedValues(wanted, caught),
          values.value,
        )
      },
      settled: () => {
        nowMs.value = Date.now()
      },
    })
  }

  watch(
    scope,
    () => {
      fetch.cancel()
      values.value = new Map()
    },
    { flush: 'sync' },
  )
  useLatestRefresh({
    signature: () => `${scope()}\n${keys.value.join('\n')}`,
    canRead: () => isEnabled && scope() !== '' && keys.value.length > 0,
    refresh,
    cancel: fetch.cancel,
  })

  return (key, detail) =>
    isEnabled
      ? latestSlot(values.value.get(key), detail, nowMs.value)
      : { state: 'error', message: PUBLIC_MESSAGE }
}

/**
 * 将单列台账结果转换为可展示的绑定槽位。
 * @param result 台账最新值结果
 * @param detail 台账绑定详情
 * @param nowMs 当前判定时间戳（毫秒）
 */
function latestSlot(
  result: DatasetLatestValue | undefined,
  detail: DatasetBindingDetail | undefined,
  nowMs: number,
): BindingSlot {
  if (result === undefined) return PENDING
  const { slot, staleAtMs } = result
  const dayGuard = guardCalendarDay(slot, detail, nowMs)
  if (dayGuard !== null) return dayGuard
  return slot.state === 'ok' && staleAtMs !== undefined && nowMs > staleAtMs
    ? { ...slot, isStale: true }
    : slot
}

/**
 * 校验当日窗口绑定值是否属于当前自然日。
 * @param slot 待校验的绑定槽位
 * @param detail 台账绑定详情
 * @param nowMs 当前判定时间戳（毫秒）
 */
function guardCalendarDay(
  slot: BindingSlot,
  detail: DatasetBindingDetail | undefined,
  nowMs: number,
): BindingSlot | null {
  if (detail?.range.lastWindow !== 'today' || slot.state !== 'ok') return null
  try {
    return slot.timestampMs !== undefined &&
      isCurrentCalendarDay(slot.timestampMs, nowMs, detail.timezone)
      ? null
      : { state: 'ok', value: null, dependsOnRealtime: false }
  } catch {
    return { state: 'error', message: '当日台账绑定的时区无效' }
  }
}

/** 台账最新值刷新调度参数。 */
interface LatestRefresh {
  signature: () => string
  canRead: () => boolean
  refresh: () => void
  cancel: () => void
}

/**
 * 按页面活跃与可见状态调度台账最新值刷新。
 * @param options 刷新调度参数
 */
function useLatestRefresh(options: LatestRefresh): void {
  const page = useWorkspacePage()
  const isVisible = ref(!document.hidden)
  let timer: ReturnType<typeof setInterval> | null = null
  /** 停止定时刷新并取消在途请求。 */
  function stop(): void {
    if (timer !== null) clearInterval(timer)
    timer = null
    options.cancel()
  }
  /** 根据可读条件、可见性与页面活跃状态启停刷新。 */
  function synchronize(): void {
    stop()
    if (!options.canRead() || !isVisible.value || page?.active.value === false)
      return
    options.refresh()
    timer = setInterval(options.refresh, REFRESH_MS)
  }
  watch(
    () => [options.signature(), isVisible.value, page?.active.value],
    synchronize,
    { immediate: true },
  )
  /** 同步文档可见状态。 */
  const followVisibility = (): void => {
    isVisible.value = !document.hidden
  }
  document.addEventListener('visibilitychange', followVisibility)
  onScopeDispose(() => {
    stop()
    document.removeEventListener('visibilitychange', followVisibility)
  })
}

/**
 * 为请求失败的台账列生成统一错误结果映射。
 * @param keys 请求的台账列标识列表
 * @param caught 捕获的异常
 */
function failedValues(
  keys: readonly string[],
  caught: unknown,
): ReadonlyMap<string, DatasetLatestValue> {
  const message = caught instanceof Error ? caught.message : String(caught)
  return new Map(
    keys.map((key) => [
      key,
      {
        slot: { state: 'error', message },
        canRetain: canRetainDatasetLatest(caught),
      },
    ]),
  )
}

/**
 * 在允许保留时将失败列回退为标明陈旧的上次成功值。
 * @param next 本次刷新结果映射
 * @param previous 上次缓存结果映射
 */
function retainLastValues(
  next: ReadonlyMap<string, DatasetLatestValue>,
  previous: ReadonlyMap<string, DatasetLatestValue>,
): ReadonlyMap<string, DatasetLatestValue> {
  return new Map(
    [...next].map(([key, result]) => {
      const old = previous.get(key)
      return [
        key,
        result.slot.state === 'error' &&
        result.canRetain === true &&
        old?.slot.state === 'ok'
          ? { ...old, slot: { ...old.slot, isStale: true } }
          : result,
      ]
    }),
  )
}
