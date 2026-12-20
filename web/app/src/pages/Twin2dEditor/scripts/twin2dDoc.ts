/**
 * @fileoverview 2D 孪生编辑器的文档状态管理，统一维护配置、绑定及可撤销历史栈。
 */
import type { BindingPayload } from '@dt/contracts'
import { remapTwin2dBindings } from '@dt/twin2d'
import type { Twin2dConfig } from '@dt/twin2d'
import { computed, ref, shallowRef } from 'vue'
import type { ComputedRef, Ref } from 'vue'

import {
  removedSavedBindings,
  withoutRemovedBindings,
} from '@/features/dashboard/missingPointBindings'

export const TWIN_2D_HISTORY_LIMIT = 100 // 撤销栈最大帧数

/** 历史栈中的单帧文档快照，包含配置与绑定。 */
interface Twin2dFrame {
  config: Twin2dConfig
  bindings: readonly BindingPayload[]
}

/** 2D 孪生编辑器的文档状态与操作契约。 */
export interface Twin2dDoc {
  config: ComputedRef<Twin2dConfig>
  bindings: ComputedRef<readonly BindingPayload[]>
  /** 当前帧与上次已保存帧不同。 */
  isDirty: ComputedRef<boolean>
  canUndo: ComputedRef<boolean>
  canRedo: ComputedRef<boolean>
  /** 提交新配置并同步重派绑定。 */
  commit: (next: Twin2dConfig) => void
  /**
   * 以合并键写入配置，同键连续写入合并为同一历史帧。
   * @param next 新配置
   * @param key 连续动作合并标识
   */
  commitMerged: (next: Twin2dConfig, key: string) => void
  /** 结束当前连续写入合并段。 */
  endMerge: () => void
  /**
   * 仅更新绑定，可选传入合并键将连续编辑并为一帧。
   * @param next 整份新绑定
   * @param mergeKey 连续写入合并标识
   */
  commitBindings: (next: readonly BindingPayload[], mergeKey?: string) => void
  undo: () => void
  redo: () => void
  /** 标记已保存的文档帧，并同步回执确认移除的绑定。 */
  markSaved: (
    snapshot?: Twin2dFrame,
    receivedBindings?: readonly BindingPayload[],
  ) => void
}

/** 撤销栈内部状态集合。 */
interface History {
  frames: Ref<Twin2dFrame[]>
  index: Ref<number>
  savedIndex: Ref<number>
  /** 当前合并段标识，为空表示不在合并段内。 */
  mergeKey: string | null
}

/**
 * 将新帧压入历史栈并按上限裁剪。
 * @param history 撤销栈
 * @param frame 待压入的帧
 */
function pushFrame(history: History, frame: Twin2dFrame): void {
  const { frames, index, savedIndex } = history
  if (savedIndex.value > index.value) savedIndex.value = -1
  const kept = frames.value.slice(0, index.value + 1)
  kept.push(frame)
  const overflow = Math.max(0, kept.length - TWIN_2D_HISTORY_LIMIT)
  frames.value = overflow > 0 ? kept.slice(overflow) : kept
  index.value = frames.value.length - 1
  savedIndex.value -= overflow
}

/**
 * 同一段连续动作：换掉当前这一帧，历史长度不变。
 * @param history 撤销栈
 * @param frame 顶替当前帧的那一帧
 */
function replaceFrame(history: History, frame: Twin2dFrame): void {
  const kept = history.frames.value.slice(0, history.index.value)
  kept.push(frame)
  history.frames.value = kept
  history.index.value = kept.length - 1
}

/**
 * 换一份配置，并把绑定搬到新的行号上。
 * @param previous 当前这一帧
 * @param next 新配置
 */
function frameOf(previous: Twin2dFrame, next: Twin2dConfig): Twin2dFrame {
  return {
    config: next,
    bindings: remapTwin2dBindings(previous.config, next, previous.bindings),
  }
}

/**
 * 配置没换引用就不记一帧；换了则连绑定一起搬到新行号上。
 * @param previous 当前这一帧
 * @param next 新配置
 */
function nextFrame(
  previous: Twin2dFrame,
  next: Twin2dConfig,
): Twin2dFrame | null {
  return next === previous.config ? null : frameOf(previous, next)
}

/**
 * 将绑定更新帧写入历史栈，按合并键决定替换当前帧或新增帧。
 * @param history 撤销栈
 * @param frame 仅更新绑定的帧
 * @param key 连续写入合并标识
 */
function pushBindingsFrame(
  history: History,
  frame: Twin2dFrame,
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
 * 标记已保存的发送帧，并从历史中剔除回执已移除的绑定。
 * @param history 撤销栈
 * @param snapshot 已落库的配置与绑定
 * @param receivedBindings 服务端保存回执的绑定
 */
function markSavedFrame(
  history: History,
  snapshot: Twin2dFrame,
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
 * 创建 2D 孪生编辑器的文档状态实例。
 * @param initial 初始配置与绑定快照
 */
export function createTwin2dDoc(initial: Twin2dFrame): Twin2dDoc {
  const frames = shallowRef<Twin2dFrame[]>([initial])
  const index = ref(0)
  const savedIndex = ref(0)
  const history: History = { frames, index, savedIndex, mergeKey: null }

  const current = computed<Twin2dFrame>(() => {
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

    undo: () => {
      history.mergeKey = null
      if (index.value > 0) index.value -= 1
    },

    redo: () => {
      history.mergeKey = null
      if (index.value < frames.value.length - 1) index.value += 1
    },

    markSaved: (snapshot = current.value, receivedBindings) =>
      markSavedFrame(history, snapshot, receivedBindings),
  }
}
