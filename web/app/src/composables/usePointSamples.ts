/** @fileoverview 维护当前页面订阅点位的实时快照缓存，并随页面激活、作用域与点位集合变化同步订阅状态。 */

import {
  computed,
  getCurrentInstance,
  onActivated,
  onDeactivated,
  onUnmounted,
  ref,
  shallowRef,
  triggerRef,
  watch,
  type Ref,
} from 'vue'
import type {
  ModuleConnectionState,
  PointSample,
  Unsubscribe,
} from '@dt/contracts'

import { useWorkspacePage } from '@/features/workspace/context'
import type { ReadPointSample } from '@/runtime/bindingReader'

import type { SubscribePoints } from '@/runtime/pointStream'

const SCOPE_SEPARATOR = '\n' // 订阅作用域与点位键列表的分隔符

/** 点位实时快照访问接口。 */
export interface PointSamples {
  /** 收到过读数的点位数。 */
  sampleCount: Ref<number>
  /** 获取指定点位当前快照；未收到时为空。 */
  read: ReadPointSample
}

/**
 * 订阅指定点位并维护其实时快照缓存。
 * @param keys 需订阅的点位身份列表取值函数
 * @param scope 当前作用域标识取值函数
 * @param subscribe 点位订阅入口函数
 * @param currentConnection 当前连接状态取值函数
 */
export function usePointSamples(
  keys: () => readonly string[],
  scope: () => string,
  subscribe: SubscribePoints | undefined,
  currentConnection?: () => ModuleConnectionState | undefined,
): PointSamples {
  const store = new Map<string, PointSample>()
  const samples = shallowRef(store)
  const sampleCount = shallowRef(0)
  let stop: Unsubscribe | null = null
  let subscribedScope: string | null = null

  /**
   * 记录单个点位的最新快照。
   * @param nodeKey 点位身份标识
   * @param sample 点位快照数据
   */
  function record(nodeKey: string, sample: PointSample): void {
    const state = currentConnection?.()
    if (state !== undefined && state !== 'open') return
    store.set(nodeKey, sample)
    sampleCount.value = store.size
    triggerRef(samples)
  }

  /** 清空全部已缓存的点位快照。 */
  function forgetSamples(): void {
    store.clear()
    sampleCount.value = 0
    triggerRef(samples)
  }

  /**
   * 移除已不在目标列表中的点位快照。
   * @param wanted 当前保留的点位身份列表
   */
  function pruneRemovedSamples(wanted: readonly string[]): void {
    const keep = new Set(wanted)
    let removed = false
    for (const key of store.keys()) {
      if (!keep.has(key)) {
        store.delete(key)
        removed = true
      }
    }
    if (removed) {
      sampleCount.value = store.size
      triggerRef(samples)
    }
  }

  /**
   * 按新作用域和点位列表重新建立订阅。
   * @param nextScope 目标作用域标识
   * @param wanted 目标点位身份列表
   */
  function resubscribe(nextScope: string, wanted: readonly string[]): void {
    stop?.()
    stop = null
    if (nextScope !== subscribedScope) {
      subscribedScope = nextScope
      forgetSamples()
    } else {
      pruneRemovedSamples(wanted)
    }
    if (wanted.length > 0 && subscribe !== undefined)
      stop = subscribe(wanted, record)
  }

  const workspacePage =
    getCurrentInstance() !== null ? useWorkspacePage() : null
  const isKeepAliveActive = ref(true)
  if (getCurrentInstance() !== null) {
    onActivated(() => {
      isKeepAliveActive.value = true
    })
    onDeactivated(() => {
      isKeepAliveActive.value = false
    })
  }
  const isPageActive = computed(
    () => isKeepAliveActive.value && workspacePage?.active.value !== false,
  )

  watch(
    () =>
      [isPageActive.value ? '1' : '0', scope(), keys().join(' ')].join(
        SCOPE_SEPARATOR,
      ),
    () => {
      if (!isPageActive.value) {
        stop?.()
        stop = null
        return
      }
      resubscribe(scope(), keys())
    },
    { immediate: true },
  )

  watchConnection(currentConnection, forgetSamples)

  onUnmounted(() => {
    stop?.()
    stop = null
    forgetSamples()
  })

  return { sampleCount, read: (nodeKey) => samples.value.get(nodeKey) }
}

/**
 * 监听连接状态，断开时清空缓存快照。
 * @param currentConnection 当前连接状态取值函数
 * @param forgetSamples 清空快照回调
 */
function watchConnection(
  currentConnection: (() => ModuleConnectionState | undefined) | undefined,
  forgetSamples: () => void,
): void {
  if (currentConnection !== undefined) {
    watch(
      currentConnection,
      (state) => {
        if (state !== undefined && state !== 'open') forgetSamples()
      },
      { immediate: true, flush: 'sync' },
    )
  }
}
