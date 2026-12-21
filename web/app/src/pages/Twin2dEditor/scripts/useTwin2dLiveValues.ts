/**
 * @fileoverview 2D 孪生编辑器实时读数管理，负责订阅大屏点位数据并提供绑定读取与状态统计。
 */
import type { BindingView } from '@dt/contracts'
import type { BindingValueReader } from '@dt/runtime'
import { computed } from 'vue'
import type { ComputedRef } from 'vue'

import { installDashboardDataSources } from '@/bootstrap/dashboard'
import { usePointSamples } from '@/composables/usePointSamples'
import { useDatasetLatestValues } from '@/composables/useDatasetLatestValues'
import { useRealtimeChannel } from '@/composables/useRealtimeChannel'
import { boundPointKeysOf } from '@/features/dashboard/editorDoc'
import {
  connectedPointReader,
  createBindingReader,
} from '@/runtime/bindingReader'
import type { ReadPointSample } from '@/runtime/bindingReader'
import { createDatasetSubscribe } from '@/runtime/datasetStream'
import { dashboardTopic } from '@/runtime/pointFrames'
import { createPointSubscribe } from '@/runtime/pointStream'

/**
 * 实时读数当下的处境。
 *
 * 区分尚未订阅、等待首帧，以及收到读数后的状态。
 */
export type Twin2dLiveState =
  'unwired' | 'idle' | 'waiting' | 'live' | 'degraded'

// 实时点位状态对应的界面提示文本
export const TWIN_2D_LIVE_STATE_TEXT: Readonly<
  Record<Twin2dLiveState, string>
> = {
  unwired: '还不知道是哪张大屏，订不到实时读数',
  idle: '当前图未绑定实时点位',
  waiting: '暂未收到点位读数。新增绑定需保存后才能接收实时推送。',
  live: '实时读数在推',
  degraded: '部分点位读数陈旧或不可用',
}

/** 绑上的实时点位数，与其中已经收到过读数的个数。 */
export interface Twin2dLiveTally {
  bound: number
  received: number
}

/** 2D 孪生编辑器实时读数接口。 */
export interface Twin2dLiveValues {
  /** 获取用于求值的绑定值读取器。 */
  readBinding: () => BindingValueReader
  /** 读取指定点位当前的实时快照。 */
  read: ReadPointSample
  /** 当前实时读数连接与数据状态。 */
  state: ComputedRef<Twin2dLiveState>
  tally: ComputedRef<Twin2dLiveTally>
}

/**
 * 统计当前绑定点位中已收到读数的数量。
 * @param keys 当前绑定的点位键列表
 * @param read 点位快照读取函数
 */
function tallyOf(
  keys: readonly string[],
  read: ReadPointSample,
): Twin2dLiveTally {
  const received = keys.filter((key) => read(key) !== undefined).length
  return { bound: keys.length, received }
}

/**
 * 初始化 2D 孪生编辑器的实时读数订阅与读取能力。
 * @param dashboardId 当前大屏 id
 * @param bindings 当前绑定列表
 */
export function useTwin2dLiveValues(
  dashboardId: () => string,
  bindings: () => readonly BindingView[],
): Twin2dLiveValues {
  const channel = useRealtimeChannel()
  /** 读取当前实时通道连接状态。 */
  const currentConnection = () => channel.connectionState?.value
  /** 解析当前大屏对应的实时主题。 */
  const currentTopic = () => {
    const id = dashboardId()
    return id === '' ? null : dashboardTopic(id)
  }
  const subscribe = createPointSubscribe(channel, currentTopic)
  const subscribeDataset = createDatasetSubscribe(channel, currentTopic)
  installDashboardDataSources({
    subscribe,
  })

  const keys = computed(() => boundPointKeysOf(bindings()))
  const samples = usePointSamples(
    () => keys.value,
    dashboardId,
    subscribe,
    currentConnection,
  )
  const read = connectedPointReader(samples.read, currentConnection)
  const readDataset = useDatasetLatestValues(
    bindings,
    dashboardId,
    true,
    undefined,
    {
      subscribe: subscribeDataset,
      connectionState: currentConnection,
    },
  )

  const tally = computed(() => tallyOf(keys.value, samples.read))

  const state = computed<Twin2dLiveState>(() => {
    if (dashboardId() === '') return 'unwired'
    const { bound, received } = tally.value
    if (bound === 0) return 'idle'
    if (received === 0) return 'waiting'
    const hasDegradedSample = keys.value.some((key) => {
      const sample = samples.read(key)
      return (
        sample !== undefined &&
        (sample.state !== 'ok' || sample.quality !== 'good')
      )
    })
    return hasDegradedSample ? 'degraded' : 'live'
  })

  return {
    readBinding: () => createBindingReader(read, readDataset),
    read,
    state,
    tally,
  }
}
