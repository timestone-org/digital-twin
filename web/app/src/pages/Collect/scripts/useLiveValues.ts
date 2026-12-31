/** @fileoverview 管理数据源点位实时值的订阅、切换清理与新鲜度状态。 */
import {
  onBeforeUnmount,
  shallowReactive,
  shallowRef,
  watch,
  type Ref,
  type ComputedRef,
} from 'vue'
import type { PointReadingSample, PointSample } from '@dt/contracts'

import { useRealtimeChannel } from '@/composables/useRealtimeChannel'
import { useSampleFreshness } from './useSampleFreshness'
import { collectTopic, decodePointItems } from '@/runtime/pointFrames'

/** 数据源点位实时值订阅状态。 */
export interface LiveValues {
  /** 按点位键索引的最新读数。 */
  samples: Ref<Map<string, PointSample>>
  lastGood: ReadonlyMap<string, PointReadingSample>
  /** 实时通道当前是否已连接。 */
  isConnected: Ref<boolean>
  staleKeys: ComputedRef<Set<string>>
}

/**
 * 订阅指定数据源的点位实时值。
 * @param sourceId 数据源 ID 引用，为空串表示未选中
 */
export function useLiveValues(sourceId: Ref<string>): LiveValues {
  const channel = useRealtimeChannel()
  const samplesMap = shallowReactive(new Map<string, PointSample>())
  const samples = shallowRef<Map<string, PointSample>>(samplesMap)
  const lastGood = shallowReactive(new Map<string, PointReadingSample>())
  const freshness = useSampleFreshness(channel.isConnected)
  let unsubscribe: (() => void) | null = null

  /** 取消当前实时值订阅。 */
  function stop(): void {
    unsubscribe?.()
    unsubscribe = null
  }

  /**
   * 切换并订阅指定数据源的实时值。
   * @param id 目标数据源 ID
   */
  function start(id: string): void {
    stop()
    samplesMap.clear()
    lastGood.clear()
    freshness.reset()
    if (id === '') return
    unsubscribe = channel.subscribe(collectTopic(id), (payload) => {
      if (sourceId.value !== id) return
      const keys: string[] = []
      for (const { nodeKey, sample } of decodePointItems(payload)) {
        if (!nodeKey.startsWith(`${id}:`)) continue
        samplesMap.set(nodeKey, sample)
        if (
          sample.state === 'ok' &&
          sample.quality === 'good' &&
          sample.value != null &&
          sample.timestampMs >=
            (lastGood.get(nodeKey)?.timestampMs ?? -Infinity)
        ) {
          lastGood.set(nodeKey, sample)
        }
        keys.push(nodeKey)
      }
      if (keys.length > 0) freshness.mark(keys)
    })
  }

  watch(sourceId, (id) => start(id), { immediate: true })
  onBeforeUnmount(() => {
    stop()
  })

  return {
    samples,
    lastGood,
    isConnected: channel.isConnected,
    staleKeys: freshness.staleKeys,
  }
}
