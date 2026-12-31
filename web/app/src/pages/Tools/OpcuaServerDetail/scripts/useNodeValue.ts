/** @fileoverview 管理选中节点的当前值读取、实时更新订阅与陈旧状态。 */

import {
  computed,
  onBeforeUnmount,
  ref,
  watch,
  type ComputedRef,
  type Ref,
} from 'vue'
import type { OpcuaNodeValue } from '@dt/contracts'

import * as opcua from '@/api/opcua'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'
import { useRealtimeChannel } from '@/composables/useRealtimeChannel'

/**
 * 生成指定实例对应的实时更新主题名称。
 * @param instanceId 实例标识
 */
export function topicOf(instanceId: string): string {
  return `opcua:${instanceId}`
}

/** 节点当前值订阅源的状态与刷新操作。 */
export interface NodeValueSource {
  value: Ref<OpcuaNodeValue | null>
  error: Ref<string | null>
  loading: Ref<boolean>
  isStale: ComputedRef<boolean>
  /** 立即重新读取一次节点当前值。 */
  refresh: () => Promise<void>
}

/** 节点快照读取过程维护的响应式状态集合。 */
type NodeReadState = Pick<NodeValueSource, 'value' | 'error' | 'loading'> & {
  needsRefresh: Ref<boolean>
}

/**
 * 从实时推送载荷中提取指定节点的新值。
 * @param payload 推送载荷对象
 * @param identifier 目标节点标识
 */
function pickValue(
  payload: Record<string, unknown>,
  identifier: string,
): unknown {
  const items = payload['items']
  if (!Array.isArray(items)) return undefined
  for (const entry of items) {
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as Record<string, unknown>
    if (record['identifier'] === identifier) return record['value']
  }
  return undefined
}

/**
 * 订阅指定节点的当前值并在节点切换或重连时自动刷新。
 * @param instanceId 实例标识引用
 * @param nodeId 选中节点标识引用，可为 null
 * @param identifier 选中节点的业务标识引用，可为 null
 */
export function useNodeValue(
  instanceId: Ref<string>,
  nodeId: Ref<string | null>,
  identifier: Ref<string | null>,
): NodeValueSource {
  const value = ref<OpcuaNodeValue | null>(null)
  const error = ref<string | null>(null)
  const loading = ref(false)
  const needsRefresh = ref(false)
  const channel = useRealtimeChannel()
  const raced = useRacedFetch()
  const isStale = computed(
    () =>
      value.value?.is_live === true &&
      (!channel.isConnected.value || needsRefresh.value),
  )

  const state = { value, error, loading, needsRefresh }
  /** 立即重新读取当前选中节点的快照值。 */
  const refresh = (): Promise<void> =>
    readSnapshot(instanceId.value, nodeId.value, state, raced)
  const stop = useLiveUpdates(channel, instanceId, identifier, value)

  watch(
    [instanceId, nodeId, identifier],
    () => {
      value.value = null
      error.value = null
      void refresh()
      if (nodeId.value === null) stop.unsubscribe()
      else stop.resubscribe()
    },
    { immediate: true },
  )

  watch(channel.isConnected, (connected) => {
    needsRefresh.value = true
    if (connected) void refresh()
  })

  onBeforeUnmount(() => {
    raced.cancel()
    stop.unsubscribe()
  })

  return { value, error, loading, isStale, refresh }
}

/**
 * 读取选中节点的快照值并同步读取状态。
 * @param instance 实例标识
 * @param target 选中节点标识，可为 null
 * @param state 读数与加载状态对象
 * @param raced 请求竞态控制器
 */
async function readSnapshot(
  instance: string,
  target: string | null,
  state: NodeReadState,
  raced: RacedFetch,
): Promise<void> {
  const { value, error, loading, needsRefresh } = state
  if (target === null) {
    raced.cancel()
    value.value = null
    error.value = null
    loading.value = false
    return
  }
  const previous = value.value
  loading.value = true
  await raced.run((signal) => opcua.readNodeValue(instance, target, signal), {
    ok: (result) => {
      const pushed = value.value
      value.value =
        pushed?.is_live === true && result.is_live && pushed !== previous
          ? { ...result, value: pushed.value }
          : result
      error.value = null
      needsRefresh.value = false
    },
    fail: (caught) => {
      error.value = describeError(caught)
      value.value = null
    },
    settled: () => (loading.value = false),
  })
}

/**
 * 管理实例实时更新主题的订阅并将目标节点新值写入响应式引用。
 * @param channel 实时通道实例
 * @param instanceId 实例标识引用
 * @param identifier 当前节点标识引用
 * @param value 待更新的节点值引用
 */
function useLiveUpdates(
  channel: ReturnType<typeof useRealtimeChannel>,
  instanceId: Ref<string>,
  identifier: Ref<string | null>,
  value: Ref<OpcuaNodeValue | null>,
): { resubscribe: () => void; unsubscribe: () => void } {
  let off: (() => void) | null = null

  /** 取消当前实时主题订阅。 */
  function unsubscribe(): void {
    off?.()
    off = null
  }

  /** 按当前实例与节点标识重新订阅实时更新。 */
  function resubscribe(): void {
    unsubscribe()
    const target = identifier.value
    if (target === null) return
    const instance = instanceId.value
    off = channel.subscribe(topicOf(instance), (payload) => {
      if (instanceId.value !== instance || identifier.value !== target) return
      const pushed = pickValue(payload, target)
      if (pushed === undefined) return
      const current = value.value
      if (current === null) return
      value.value = { ...current, value: pushed }
    })
  }

  return { resubscribe, unsubscribe }
}
