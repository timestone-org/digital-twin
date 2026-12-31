/** @fileoverview 自定义卡片编辑页的状态管理，负责加载、修改、撤销重做并保存大屏节点的卡片配置。 */
import type {
  BindingPayload,
  DashboardNodePayload,
  DashboardPayload,
} from '@dt/contracts'
import { computed, ref, shallowRef } from 'vue'
import type { ComputedRef, Ref } from 'vue'

import { getDashboard } from '@/api/dashboard'
import { useWorkspaceDashboard } from '@/features/workspace/useWorkspaceDashboard'
import type { ReplaceLayoutInput } from '@/api/dashboard'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { createSaver, disposeDoc } from '@/features/dashboard/docIo'
import type { DocState } from '@/features/dashboard/docIo'
import { toLayoutInput } from '@/features/dashboard/editorDoc'
import {
  acceptSavedCard,
  cardSaveSnapshot,
  prepareCardLoad,
  type CardPageState,
} from './cardEditorResource'

// 未找到目标节点时的提示文案
export const CARD_MISSING_NODE_MESSAGE = '当前大屏中未找到指定的卡片节点'

const HISTORY_LIMIT = 100 // 卡片草稿撤销栈最大步数

/** 单个卡片节点的配置与绑定快照。 */
interface CardDraftSnapshot {
  configJson: Record<string, unknown>
  bindings: readonly BindingPayload[]
}

/** 卡片草稿撤销重做历史内部状态。 */
interface CardHistoryState {
  past: CardDraftSnapshot[]
  future: CardDraftSnapshot[]
  undoDepth: Ref<number>
  redoDepth: Ref<number>
  savedRef: CardDraftSnapshot | null
  currentRef: CardDraftSnapshot | null
}

/** 自定义卡片编辑页的状态与操作接口。 */
export interface CardEditorPage {
  dashboard: Ref<DashboardPayload | null>
  node: ComputedRef<DashboardNodePayload | null>
  loading: Ref<boolean>
  saving: Ref<boolean>
  /** 加载失败或未找到目标节点时的错误信息。 */
  error: ComputedRef<string | null>
  /** 版本冲突提示信息。 */
  conflict: Ref<string | null>
  /** 是否存在未保存的本地修改。 */
  isDirty: Ref<boolean>
  canUndo: ComputedRef<boolean>
  canRedo: ComputedRef<boolean>
  /** 替换目标节点的完整配置。 */
  setConfig: (next: Record<string, unknown>) => void
  /** 替换目标节点的配置与绑定并记入撤销栈。 */
  setDraft: (
    nextConfig: Record<string, unknown>,
    nextBindings?: readonly BindingPayload[],
  ) => void
  undo: () => void
  redo: () => void
  load: () => Promise<void>
  save: () => Promise<boolean>
  dispose: () => void
}

/**
 * 同步撤销重做步数计数。
 * @param history 历史栈状态
 */
function syncHistory(history: CardHistoryState): void {
  history.undoDepth.value = history.past.length
  history.redoDepth.value = history.future.length
}

/**
 * 重置卡片历史栈为指定基线快照。
 * @param history 历史栈状态
 * @param baseline 当前已落库的节点快照
 */
function resetHistory(
  history: CardHistoryState,
  baseline: CardDraftSnapshot | null,
): void {
  history.past.length = 0
  history.future.length = 0
  history.savedRef = baseline
  history.currentRef = baseline
  syncHistory(history)
}

/**
 * 读取当前大屏中目标节点的配置与绑定快照。
 * @param state 页面状态
 */
function snapshotOfTarget(state: CardPageState): CardDraftSnapshot | null {
  const hit = state.doc.dashboard.value?.nodes.find(
    (one) => one.id === state.nodeId(),
  )
  if (hit === undefined) return null
  return { configJson: hit.configJson, bindings: hit.bindings }
}

/**
 * 将指定快照写入大屏文档的目标节点。
 * @param state 页面状态
 * @param snapshot 目标节点快照
 */
function applySnapshot(
  state: CardPageState,
  snapshot: CardDraftSnapshot,
): void {
  const current = state.doc.dashboard.value
  if (current === null) return
  state.doc.dashboard.value = {
    ...current,
    nodes: current.nodes.map((one) =>
      one.id === state.nodeId()
        ? {
            ...one,
            configJson: snapshot.configJson,
            bindings: [...snapshot.bindings],
          }
        : one,
    ),
  }
}

/**
 * 加载指定大屏文档并校验目标节点是否存在。
 * @param state 页面状态
 * @param history 历史栈状态
 * @param dashboardId 大屏 ID
 */
async function loadInto(
  state: CardPageState,
  history: CardHistoryState,
  dashboardId: string,
): Promise<void> {
  if (dashboardId === '') return
  const { doc } = state
  const forNode = prepareCardLoad(state, dashboardId)
  doc.loadGeneration = (doc.loadGeneration ?? 0) + 1
  doc.isDisposed = false
  doc.saving.value = false
  doc.loading.value = true
  doc.error.value = null
  doc.conflict.value = null
  state.missing.value = false
  await state.raced.run((signal) => getDashboard(dashboardId, signal), {
    ok: (payload) => {
      doc.dashboard.value = payload
      state.loadedNodeId = forNode
      state.missing.value = !payload.nodes.some((one) => one.id === forNode)
      state.isDirty.value = false
      resetHistory(history, snapshotOfTarget(state))
    },
    fail: (caught) => {
      doc.error.value = describeError(caught)
    },
    settled: () => {
      doc.loading.value = false
    },
  })
}

/**
 * 替换目标节点的配置与绑定、压入撤销栈并标记修改状态。
 * @param state 页面状态
 * @param history 历史栈状态
 * @param nextConfig 新配置对象
 * @param nextBindings 新绑定列表，缺省保留原绑定
 */
function setDraftOn(
  state: CardPageState,
  history: CardHistoryState,
  nextConfig: Record<string, unknown>,
  nextBindings?: readonly BindingPayload[],
): void {
  const current = snapshotOfTarget(state)
  if (current === null) return
  const previous = history.currentRef ?? current
  history.past.push(previous)
  if (history.past.length > HISTORY_LIMIT) history.past.shift()
  history.future.length = 0
  const next: CardDraftSnapshot = {
    configJson: nextConfig,
    bindings: nextBindings ?? current.bindings,
  }
  history.currentRef = next
  applySnapshot(state, next)
  state.isDirty.value = true
  syncHistory(history)
}

/**
 * 撤销最近一次卡片草稿变更。
 * @param state 页面状态
 * @param history 历史栈状态
 */
function undoOn(state: CardPageState, history: CardHistoryState): void {
  const previous = history.past.pop()
  if (previous === undefined) return
  const current = history.currentRef ?? snapshotOfTarget(state)
  if (current !== null) history.future.unshift(current)
  history.currentRef = previous
  applySnapshot(state, previous)
  state.isDirty.value = previous !== history.savedRef
  syncHistory(history)
}

/**
 * 重做最近一次撤销的卡片草稿变更。
 * @param state 页面状态
 * @param history 历史栈状态
 */
function redoOn(state: CardPageState, history: CardHistoryState): void {
  const next = history.future.shift()
  if (next === undefined) return
  const current = history.currentRef ?? snapshotOfTarget(state)
  if (current !== null) history.past.push(current)
  history.currentRef = next
  applySnapshot(state, next)
  state.isDirty.value = next !== history.savedRef
  syncHistory(history)
}

/**
 * 将当前大屏配置保存回服务端并同步版本。
 * @param state 页面状态
 * @param history 历史栈状态
 * @param save0 文档保存函数
 */
async function saveFrom(
  state: CardPageState,
  history: CardHistoryState,
  save0: (input: ReplaceLayoutInput) => Promise<DashboardPayload | null>,
): Promise<boolean> {
  const current = cardSaveSnapshot(state)
  if (current === null) return false
  const generation = state.doc.loadGeneration ?? 0
  const saved = await save0({
    expectedVersion: current.rowVersion,
    nodes: toLayoutInput(current.nodes),
  })
  if (saved === null) return false
  acceptSavedCard(state, current, saved, generation)
  if (!state.isDirty.value) {
    history.savedRef = history.currentRef ?? snapshotOfTarget(state)
  }
  return true
}

/**
 * 创建自定义卡片编辑页的状态与操作集合。
 * @param dashboardId 获取大屏 ID 的函数
 * @param nodeId 获取节点 ID 的函数
 */
export function useCardEditorPage(
  dashboardId: () => string,
  nodeId: () => string,
): CardEditorPage {
  const dashboard = shallowRef<DashboardPayload | null>(null)
  const doc: DocState = {
    dashboard,
    loading: ref(false),
    saving: ref(false),
    error: ref<string | null>(null),
    conflict: ref<string | null>(null),
  }
  const state: CardPageState = {
    doc,
    missing: ref(false),
    isDirty: ref(false),
    raced: useRacedFetch(),
    dashboardId,
    nodeId,
    loadedNodeId: null,
  }
  const history: CardHistoryState = {
    past: [],
    future: [],
    undoDepth: ref(0),
    redoDepth: ref(0),
    savedRef: null,
    currentRef: null,
  }
  const save0 = createSaver(doc)
  useWorkspaceDashboard(() => dashboard.value)

  const node = computed<DashboardNodePayload | null>(
    () => dashboard.value?.nodes.find((one) => one.id === nodeId()) ?? null,
  )

  const error = computed(() =>
    state.missing.value ? CARD_MISSING_NODE_MESSAGE : doc.error.value,
  )

  return {
    dashboard,
    node,
    loading: doc.loading,
    saving: doc.saving,
    error,
    conflict: doc.conflict,
    isDirty: state.isDirty,
    canUndo: computed(() => history.undoDepth.value > 0),
    canRedo: computed(() => history.redoDepth.value > 0),
    setConfig: (next) => setDraftOn(state, history, next),
    setDraft: (nextConfig, nextBindings) =>
      setDraftOn(state, history, nextConfig, nextBindings),
    undo: () => undoOn(state, history),
    redo: () => redoOn(state, history),
    load: () => loadInto(state, history, dashboardId()),
    save: () => saveFrom(state, history, save0),
    dispose: () => disposeDoc(doc, state.raced.cancel),
  }
}
