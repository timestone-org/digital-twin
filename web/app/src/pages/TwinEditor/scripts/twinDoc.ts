/** @fileoverview 孪生编辑器的文档态管理，维护配置、绑定与撤销重做历史。 */
import type { BindingPayload } from '@dt/contracts'
import { type TwinConfig, remapTwinBindings } from '@dt/twin-config'
import { computed, ref, shallowRef } from 'vue'
import type { ComputedRef, Ref } from 'vue'

import {
  removedSavedBindings,
  withoutRemovedBindings,
} from '@/features/dashboard/missingPointBindings'

export const TWIN_HISTORY_LIMIT = 100 // 撤销历史帧数上限

/** 单帧文档快照，包含配置与对应绑定。 */
interface TwinFrame {
  config: TwinConfig
  bindings: readonly BindingPayload[]
}

/** 孪生文档态对外接口。 */
export interface TwinDoc {
  config: ComputedRef<TwinConfig>
  bindings: ComputedRef<readonly BindingPayload[]>
  /** 与上次已保存状态是否不同。 */
  isDirty: ComputedRef<boolean>
  canUndo: ComputedRef<boolean>
  canRedo: ComputedRef<boolean>
  /** 写入新配置并同步重映射绑定。 */
  commit: (next: TwinConfig) => void
  /**
   * 写入可合并的配置更新，相同标识的连续更新会合并为同一历史帧。
   * @param next 新配置
   * @param key 连续动作标识
   */
  commitMerged: (next: TwinConfig, key: string) => void
  /** 结束当前连续动作的合并段。 */
  endMerge: () => void
  /**
   * 更新绑定列表，可按合并标识将连续写入合并为同一历史帧。
   * @param next 整份新绑定
   * @param mergeKey 连续写入标识
   */
  commitBindings: (next: readonly BindingPayload[], mergeKey?: string) => void
  undo: () => void
  redo: () => void
  /** 标记已发送的帧，并同步回执确认移除的绑定。 */
  markSaved: (
    snapshot?: TwinFrame,
    receivedBindings?: readonly BindingPayload[],
  ) => void
}

/**
 * 将新帧压入撤销历史并丢弃过期重做分支与超限旧帧。
 * @param history 撤销历史状态
 * @param frame 待压入的文档帧
 */
function pushFrame(history: History, frame: TwinFrame): void {
  const { frames, index, savedIndex } = history
  if (savedIndex.value > index.value) savedIndex.value = -1
  const kept = frames.value.slice(0, index.value + 1)
  kept.push(frame)
  const overflow = Math.max(0, kept.length - TWIN_HISTORY_LIMIT)
  frames.value = overflow > 0 ? kept.slice(overflow) : kept
  index.value = frames.value.length - 1
  savedIndex.value -= overflow
}

/**
 * 用新帧替换当前历史帧以合并连续动作。
 * @param history 撤销历史状态
 * @param frame 替换后的文档帧
 */
function replaceFrame(history: History, frame: TwinFrame): void {
  const kept = history.frames.value.slice(0, history.index.value)
  kept.push(frame)
  history.frames.value = kept
  history.index.value = kept.length - 1
}

/**
 * 当配置引用发生变化时构造新帧，否则返回 null。
 * @param previous 当前文档帧
 * @param next 新配置
 */
function nextFrame(previous: TwinFrame, next: TwinConfig): TwinFrame | null {
  return next === previous.config ? null : frameOf(previous, next)
}

/** 撤销历史状态集合。 */
interface History {
  frames: Ref<TwinFrame[]>
  index: Ref<number>
  savedIndex: Ref<number>
  /** 当前正在合并的连续动作标识；null 表示未在合并。 */
  mergeKey: string | null
}

/**
 * 将绑定更新帧写入历史，按合并标识决定替换当前帧或新增帧。
 * @param history 撤销历史状态
 * @param frame 新绑定帧
 * @param key 连续写入标识
 */
function pushBindingsFrame(
  history: History,
  frame: TwinFrame,
  key: string | undefined,
): void {
  if (key !== undefined && history.mergeKey === key) {
    replaceFrame(history, frame)
    return
  }
  history.mergeKey = key ?? null
  pushFrame(history, frame)
}

/**
 * 根据新配置生成帧并重映射绑定。
 * @param previous 原文档帧
 * @param next 新配置
 */
function frameOf(previous: TwinFrame, next: TwinConfig): TwinFrame {
  return {
    config: next,
    bindings: remapTwinBindings(previous.config, next, previous.bindings),
  }
}

/**
 * 切换历史帧并结束当前连续动作。
 * @param history 撤销历史状态
 * @param delta 历史索引偏移量
 */
function moveHistory(history: History, delta: number): void {
  history.mergeKey = null
  history.index.value = Math.max(
    0,
    Math.min(history.frames.value.length - 1, history.index.value + delta),
  )
}

/**
 * 标记已保存的发送帧，并从历史中剔除回执已移除的绑定。
 * @param history 撤销历史状态
 * @param snapshot 已发送的文档帧
 * @param receivedBindings 服务端回执中的绑定列表
 */
function markSavedFrame(
  history: History,
  snapshot: TwinFrame,
  receivedBindings?: readonly BindingPayload[],
): void {
  history.mergeKey = null
  history.savedIndex.value = history.frames.value.findIndex(
    (frame) =>
      frame.config === snapshot.config && frame.bindings === snapshot.bindings,
  )
  if (receivedBindings === undefined) return
  const removed = removedSavedBindings(snapshot.bindings, receivedBindings)
  if (removed.length === 0) return
  history.frames.value = history.frames.value.map((frame) => {
    const bindings = withoutRemovedBindings(frame.bindings, removed)
    return bindings === frame.bindings ? frame : { ...frame, bindings }
  })
}

/**
 * 创建孪生文档态实例。
 * @param initial 初始配置与绑定快照
 */
export function createTwinDoc(initial: TwinFrame): TwinDoc {
  const frames = shallowRef<TwinFrame[]>([initial])
  const index = ref(0)
  const savedIndex = ref(0)
  const history: History = { frames, index, savedIndex, mergeKey: null }

  const current = computed<TwinFrame>(() => {
    const frame = frames.value[index.value]
    return frame ?? initial
  })

  return {
    config: computed(() => current.value.config),
    bindings: computed(() => current.value.bindings),
    isDirty: computed(() => index.value !== savedIndex.value),
    canUndo: computed(() => index.value > 0),
    canRedo: computed(() => index.value < frames.value.length - 1),

    commit: (next) => {
      const frame = nextFrame(current.value, next)
      if (frame === null) return
      history.mergeKey = null
      pushFrame(history, frame)
    },

    commitMerged: (next, key) => {
      const frame = nextFrame(current.value, next)
      if (frame === null) return
      if (history.mergeKey === key) return replaceFrame(history, frame)
      history.mergeKey = key
      pushFrame(history, frame)
    },

    endMerge: () => {
      history.mergeKey = null
    },

    commitBindings: (next, key) => {
      pushBindingsFrame(
        history,
        { config: current.value.config, bindings: [...next] },
        key,
      )
    },

    undo: () => moveHistory(history, -1),

    redo: () => moveHistory(history, 1),

    markSaved: (snapshot = current.value, receivedBindings) =>
      markSavedFrame(history, snapshot, receivedBindings),
  }
}
