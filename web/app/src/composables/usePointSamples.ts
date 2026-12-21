/** @fileoverview 维护按点位细粒度隔离的实时快照缓存，并随页面激活、作用域与点位集合变化同步订阅状态。 */

import {
  computed,
  getCurrentInstance,
  onActivated,
  onDeactivated,
  onUnmounted,
  ref,
  shallowRef,
  watch,
  type Ref,
  type ShallowRef,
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
 * 订阅指定点位并维护按点位隔离的响应式快照缓存。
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
  const slots = new Map<string, ShallowRef<PointSample | undefined>>()
  const present = new Set<string>()
  const sampleCount = shallowRef(0)
  const scopeGeneration = shallowRef(0)
  let stop: Unsubscribe | null = null
  let subscribedScope: string | null = null

  /**
   * 获取或按需创建指定点位的独立响应式槽。
   * @param nodeKey 点位身份标识
   */
  function slotOf(nodeKey: string): ShallowRef<PointSample | undefined> {
    let slot = slots.get(nodeKey)
    if (slot === undefined) {
      slot = shallowRef<PointSample | undefined>(undefined)
      slots.set(nodeKey, slot)
    }
    return slot
  }

  /**
   * 记录单个点位的最新快照，仅唤醒依赖该点位的计算属性。
   * @param nodeKey 点位身份标识
   * @param sample 点位快照数据
   */
  function record(nodeKey: string, sample: PointSample): void {
    const state = currentConnection?.()
    if (state !== undefined && state !== 'open') return
    slotOf(nodeKey).value = sample
    if (!present.has(nodeKey)) {
      present.add(nodeKey)
      sampleCount.value = present.size
    }
  }

  /** 清空全部已缓存的点位快照值。 */
  function forgetSamples(): void {
    for (const key of present) {
      const slot = slots.get(key)
      if (slot !== undefined) slot.value = undefined
    }
    present.clear()
    sampleCount.value = 0
  }

  /**
   * 移除已不在目标列表中的点位快照。
   * @param wanted 当前保留的点位身份列表
   */
  function pruneRemovedSamples(wanted: readonly string[]): void {
    const keep = new Set(wanted)
    let removed = false
    for (const key of [...present]) {
      if (!keep.has(key)) {
        present.delete(key)
        const slot = slots.get(key)
        if (slot !== undefined) slot.value = undefined
        removed = true
      }
    }
    if (removed) sampleCount.value = present.size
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
      slots.clear()
      scopeGeneration.value += 1
    } else {
      pruneRemovedSamples(wanted)
    }
    if (wanted.length > 0 && subscribe !== undefined)
      stop = subscribe(wanted, record)
  }

  const isPageActive = usePageActive()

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
    slots.clear()
  })

  return {
    sampleCount,
    read: (nodeKey) => {
      void scopeGeneration.value
      return slotOf(nodeKey).value
    },
  }
}

/** 追踪当前页面在工作页签与 KeepAlive 下的激活状态。 */
function usePageActive(): Readonly<Ref<boolean>> {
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
  return computed(
    () => isKeepAliveActive.value && workspacePage?.active.value !== false,
  )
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
