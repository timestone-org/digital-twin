/** @fileoverview 台账记录首页的 WS 变更事件驱动刷新与断线兜底轮询，隐藏、失活或编辑时暂停。 */
import { computed, onScopeDispose, ref, watch } from 'vue'
import type { DatasetTable } from '@dt/contracts'

import { useRealtimeChannel } from '@/composables/useRealtimeChannel'
import { useWorkspacePage } from '@/features/workspace/context'
import { datasetTopic } from '@/runtime/datasetFrames'
import { createDatasetChangeSubscribe } from '@/runtime/datasetStream'
import type { RecordsView } from './useRecords'

const REFRESH_MS = 60_000 // 离线兜底刷新间隔（毫秒）
const SAFETY_NET_REFRESH_MS = 300_000 // WS 在线时的兜底对账间隔（毫秒）

/** 自动刷新控制选项。 */
interface RefreshOptions {
  table: () => DatasetTable | null
  records: RecordsView
  isBusy: () => boolean
}

/**
 * 订阅台账变更推送并在页面恢复可见或兜底周期到达时刷新最新记录。
 * @param options 页面读取与忙状态选项
 */
export function useRecordRefresh(options: RefreshOptions): void {
  const workspacePage = useWorkspacePage()
  const channel = useRealtimeChannel()
  const isVisible = ref(!document.hidden)
  const isPageActive = computed(
    () => isVisible.value && workspacePage?.active.value !== false,
  )
  const canRefreshNow = computed(
    () =>
      options.table() !== null &&
      options.records.page.value === 1 &&
      !options.isBusy() &&
      isPageActive.value,
  )
  const isPollingEnabled = computed(() => {
    const table = options.table()
    return (
      table?.collect_mode === 'aggregate' &&
      table.is_enabled &&
      canRefreshNow.value
    )
  })
  const isWsOpen = computed(
    () =>
      channel.subscribe !== undefined &&
      channel.connectionState?.value === 'open',
  )

  /** 在满足首页空闲条件时触发后台刷新。 */
  const refreshNow = (): void => {
    if (canRefreshNow.value && !options.records.isFetching.value)
      void options.records.refreshInBackground()
  }

  /** 在满足聚合台账轮询条件且空闲时触发后台刷新。 */
  const refreshOnPoll = (): void => {
    if (isPollingEnabled.value && !options.records.isFetching.value)
      void options.records.refreshInBackground()
  }

  let timer: ReturnType<typeof setInterval> | null = null
  let unsubscribe: (() => void) | null = null

  /** 停止兜底轮询定时器。 */
  function stopTimer(): void {
    if (timer !== null) clearInterval(timer)
    timer = null
  }

  /** 停止台账变更事件订阅。 */
  function stopSubscription(): void {
    unsubscribe?.()
    unsubscribe = null
  }

  watch(
    () => [isPollingEnabled.value, isWsOpen.value] as const,
    ([enabled, wsOpen]) => {
      stopTimer()
      if (!enabled) return
      timer = setInterval(
        refreshOnPoll,
        wsOpen ? SAFETY_NET_REFRESH_MS : REFRESH_MS,
      )
    },
    { immediate: true },
  )

  watch(
    () => [options.table()?.id ?? '', isPageActive.value] as const,
    ([tableId, active]) => {
      stopSubscription()
      if (tableId === '' || !active || channel.subscribe === undefined) return
      const subscribe = createDatasetChangeSubscribe(channel, () =>
        datasetTopic(tableId),
      )
      unsubscribe = subscribe((events) => {
        const current = options.table()
        if (current === null) return
        const matches = events.some(
          (event) =>
            event.tableId === current.id || event.tableCode === current.code,
        )
        if (matches) refreshNow()
      })
    },
    { immediate: true },
  )

  /** 同步当前文档的可见状态。 */
  const followVisibility = (): void => {
    isVisible.value = !document.hidden
  }
  document.addEventListener('visibilitychange', followVisibility)
  watch(isPageActive, (isActive) => {
    if (isActive) refreshOnPoll()
    else if (!options.records.loading.value) options.records.cancel()
  })
  onScopeDispose(() => {
    stopTimer()
    stopSubscription()
    document.removeEventListener('visibilitychange', followVisibility)
  })
}
