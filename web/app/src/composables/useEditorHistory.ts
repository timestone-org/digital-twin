/** @fileoverview 编辑器撤销重做栈，支持结构性记录与连续修改合并。 */

import { computed, shallowRef, type ComputedRef, type ShallowRef } from 'vue'
import type { DashboardNodePayload } from '@dt/contracts'

/** 单笔编辑器节点表快照。 */
export type EditorSnapshot = readonly DashboardNodePayload[]

const DEFAULT_LIMIT = 100 // 默认历史栈最大步数

/** 编辑器撤销重做历史操作契约。 */
export interface EditorHistory {
  present: ShallowRef<EditorSnapshot>
  canUndo: ComputedRef<boolean>
  canRedo: ComputedRef<boolean>
  /** 记录新快照；与当前合并键相同时并入上一笔。 */
  commit: (next: EditorSnapshot, mergeKey?: string | null) => void
  /** 结束当前合并窗口。 */
  flush: () => void
  undo: () => void
  redo: () => void
  /** 映射更新全部历史快照并保留撤销重做步骤。 */
  mapSnapshots: (map: (snapshot: EditorSnapshot) => EditorSnapshot) => void
  /** 清空全部历史并重置为给定基线快照。 */
  reset: (value: EditorSnapshot) => void
}

/** 撤销重做栈内部状态。 */
interface HistoryState {
  present: ShallowRef<EditorSnapshot>
  undoDepth: ShallowRef<number>
  redoDepth: ShallowRef<number>
  past: EditorSnapshot[]
  future: EditorSnapshot[]
  openKey: string | null
  limit: number
}

/**
 * 同步撤销与重做可用步数。
 * @param state 历史栈内部状态
 */
function sync(state: HistoryState): void {
  state.undoDepth.value = state.past.length
  state.redoDepth.value = state.future.length
}

/**
 * 将快照压入撤销栈并按上限裁剪。
 * @param state 历史栈内部状态
 * @param value 待压栈快照
 */
function pushPast(state: HistoryState, value: EditorSnapshot): void {
  state.past.push(value)
  if (state.past.length > state.limit) state.past.shift()
}

/**
 * 向历史栈提交新快照并处理合并窗口。
 * @param state 历史栈内部状态
 * @param next 新状态快照
 * @param mergeKey 合并键；为空时独立记录
 */
function commitTo(
  state: HistoryState,
  next: EditorSnapshot,
  mergeKey: string | null,
): void {
  if (next === state.present.value) return
  if (mergeKey !== null && mergeKey === state.openKey) {
    state.present.value = next
    return
  }
  pushPast(state, state.present.value)
  state.future.length = 0
  state.present.value = next
  state.openKey = mergeKey
  sync(state)
}

/**
 * 执行一次撤销操作。
 * @param state 历史栈内部状态
 */
function undoIn(state: HistoryState): void {
  state.openKey = null
  const previous = state.past.pop()
  if (previous === undefined) return
  state.future.unshift(state.present.value)
  state.present.value = previous
  sync(state)
}

/**
 * 执行一次重做操作。
 * @param state 历史栈内部状态
 */
function redoIn(state: HistoryState): void {
  state.openKey = null
  const next = state.future.shift()
  if (next === undefined) return
  pushPast(state, state.present.value)
  state.present.value = next
  sync(state)
}

/**
 * 清空撤销重做历史并重置当前快照。
 * @param state 历史栈内部状态
 * @param value 新的基线快照
 */
function resetIn(state: HistoryState, value: EditorSnapshot): void {
  state.past.length = 0
  state.future.length = 0
  state.openKey = null
  state.present.value = value
  sync(state)
}

/**
 * 创建编辑器撤销重做历史栈。
 * @param initial 初始状态快照
 * @param limit 历史栈最大步数
 */
export function useEditorHistory(
  initial: EditorSnapshot,
  limit: number = DEFAULT_LIMIT,
): EditorHistory {
  const state: HistoryState = {
    present: shallowRef<EditorSnapshot>(initial),
    undoDepth: shallowRef(0),
    redoDepth: shallowRef(0),
    past: [],
    future: [],
    openKey: null,
    limit,
  }
  return {
    present: state.present,
    canUndo: computed(() => state.undoDepth.value > 0),
    canRedo: computed(() => state.redoDepth.value > 0),
    commit: (next, mergeKey = null) => commitTo(state, next, mergeKey),
    flush: () => {
      state.openKey = null
    },
    undo: () => undoIn(state),
    redo: () => redoIn(state),
    mapSnapshots: (map) => {
      state.past = state.past.map(map)
      state.future = state.future.map(map)
      state.present.value = map(state.present.value)
    },
    reset: (value) => resetIn(state, value),
  }
}
