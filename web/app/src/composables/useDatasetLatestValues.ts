/** @fileoverview 单屏共享的台账最新值读取、WS 实时推送合并与自适应兜底刷新。 */
import type { BindingView, ModuleConnectionState } from '@dt/contracts'
import { computed, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue'

import {
  readDatasetLatest,
  type DatasetLatestReader,
  type DatasetLatestValue,
} from '@/api/datasetLatest'
import { useWorkspacePage } from '@/features/workspace/context'
import type { ReadDatasetValue } from '@/runtime/bindingReader'
import type { DecodedDatasetItem } from '@/runtime/datasetFrames'
import {
  applyDatasetPushItems,
  datasetKeysOf,
  failedDatasetValues,
  latestSlotOf,
  mergeHttpValues,
  retainLastDatasetValues,
} from '@/runtime/datasetLatestModel'
import type { SubscribeDatasetValues } from '@/runtime/datasetStream'

import { useRacedFetch } from './useRacedFetch'

const REFRESH_MS = 60_000 // 兜底轮询与陈旧时钟推进间隔（毫秒）
const SAFETY_NET_REFRESH_MS = 300_000 // WS 实时推送活跃时的兜底对账间隔（毫秒）
const PUBLIC_MESSAGE = '公开大屏不提供台账数据，请登录后查看' // 公开屏禁用台账提示文案

/** 台账最新值实时推送与连接感知配置。 */
export interface DatasetLatestOptions {
  subscribe?: SubscribeDatasetValues | undefined
  connectionState?: (() => ModuleConnectionState | undefined) | undefined
  livePushActive?: Ref<boolean> | undefined
}

/**
 * 装配页面级台账最新值读取器，接入 WS 实时推送并按连接态自适应兜底刷新。
 * @param bindings 当前绑定清单读取函数
 * @param scope 当前页面作用域标识读取函数
 * @param isEnabled 是否允许读取台账数据
 * @param readLatest 台账最新值读取函数
 * @param options 可选的实时推送与连接状态配置
 */
export function useDatasetLatestValues(
  bindings: () => readonly BindingView[],
  scope: () => string,
  isEnabled = true,
  readLatest: DatasetLatestReader = readDatasetLatest,
  options: DatasetLatestOptions = {},
): ReadDatasetValue {
  const keys = computed(() => datasetKeysOf(bindings()))
  const values = shallowRef<ReadonlyMap<string, DatasetLatestValue>>(new Map())
  const nowMs = ref(Date.now())
  const hasLivePush = ref(false)
  const fetch = useRacedFetch()
  let pushSeq = 0
  const keyPushSeq = new Map<string, number>()

  /**
   * 同步台账实时推送活跃标志。
   * @param active 是否正由 WS 实时推送驱动
   */
  function setLivePush(active: boolean): void {
    hasLivePush.value = active
    if (options.livePushActive !== undefined) {
      options.livePushActive.value = active
    }
  }

  /**
   * 合并 WS 推送的台账标量更新并按覆盖度决定是否中止较慢的 HTTP 初读。
   * @param items 推送帧解码得到的台账条目列表
   */
  function applyPush(items: readonly DecodedDatasetItem[]): void {
    pushSeq += 1
    const applied = applyDatasetPushItems(
      items,
      keys.value,
      values.value,
      keyPushSeq,
      pushSeq,
    )
    if (applied.matchedCount === 0) return
    values.value = applied.next
    nowMs.value = Date.now()
    const state = options.connectionState?.()
    if (state === undefined || state === 'open') setLivePush(true)
    if (applied.isFullCoverage) fetch.cancel()
  }

  /** 拉取当前台账列的最新值并更新缓存与时间戳。 */
  function refresh(): void {
    const wanted = keys.value
    const startedAtSeq = pushSeq
    void fetch.run((signal) => readLatest(wanted, signal), {
      ok: (result) => {
        values.value = mergeHttpValues(
          retainLastDatasetValues(result, values.value),
          values.value,
          keyPushSeq,
          startedAtSeq,
        )
      },
      fail: (caught) => {
        values.value = mergeHttpValues(
          retainLastDatasetValues(
            failedDatasetValues(wanted, caught),
            values.value,
          ),
          values.value,
          keyPushSeq,
          startedAtSeq,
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
      keyPushSeq.clear()
      setLivePush(false)
    },
    { flush: 'sync' },
  )
  watch(
    () => options.connectionState?.(),
    (state) => {
      if (state !== undefined && state !== 'open') setLivePush(false)
    },
    { flush: 'sync' },
  )
  useLatestRefresh({
    signature: () => `${scope()}\n${keys.value.join('\n')}`,
    canRead: () => isEnabled && scope() !== '' && keys.value.length > 0,
    isLivePushActive: () => hasLivePush.value,
    refresh,
    tickClock: () => {
      nowMs.value = Date.now()
    },
    subscribe:
      options.subscribe === undefined
        ? undefined
        : () => options.subscribe?.(keys.value, applyPush) ?? (() => undefined),
    cancel: fetch.cancel,
  })

  return (key, detail) =>
    isEnabled
      ? latestSlotOf(values.value.get(key), detail, nowMs.value)
      : { state: 'error', message: PUBLIC_MESSAGE }
}

/** 台账最新值刷新调度参数。 */
interface LatestRefresh {
  signature: () => string
  canRead: () => boolean
  isLivePushActive: () => boolean
  refresh: () => void
  tickClock: () => void
  subscribe?: (() => () => void) | undefined
  cancel: () => void
}

/**
 * 按页面活跃、可见状态与实时推送态调度台账最新值刷新与订阅。
 * @param options 刷新调度参数
 */
function useLatestRefresh(options: LatestRefresh): void {
  const page = useWorkspacePage()
  const isVisible = ref(!document.hidden)
  let httpTimer: ReturnType<typeof setInterval> | null = null
  let clockTimer: ReturnType<typeof setInterval> | null = null
  let unsubscribe: (() => void) | null = null
  let isActiveSession = false

  /** 清理所有刷新定时器。 */
  function clearTimers(): void {
    if (httpTimer !== null) clearInterval(httpTimer)
    if (clockTimer !== null) clearInterval(clockTimer)
    httpTimer = null
    clockTimer = null
  }

  /** 按当前是否处于 WS 实时推送态重设定时器周期。 */
  function scheduleTimers(): void {
    clearTimers()
    if (!isActiveSession) return
    if (options.isLivePushActive()) {
      httpTimer = setInterval(options.refresh, SAFETY_NET_REFRESH_MS)
      clockTimer = setInterval(options.tickClock, REFRESH_MS)
      return
    }
    httpTimer = setInterval(options.refresh, REFRESH_MS)
  }

  /** 停止定时刷新、退订实时通道并取消在途请求。 */
  function stop(): void {
    isActiveSession = false
    clearTimers()
    unsubscribe?.()
    unsubscribe = null
    options.cancel()
  }

  /** 根据可读条件、可见性与页面活跃状态启停订阅与刷新。 */
  function synchronize(): void {
    stop()
    if (!options.canRead() || !isVisible.value || page?.active.value === false)
      return
    isActiveSession = true
    unsubscribe = options.subscribe?.() ?? null
    options.refresh()
    scheduleTimers()
  }

  watch(
    () => [options.signature(), isVisible.value, page?.active.value],
    synchronize,
    { immediate: true },
  )
  watch(options.isLivePushActive, scheduleTimers)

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
