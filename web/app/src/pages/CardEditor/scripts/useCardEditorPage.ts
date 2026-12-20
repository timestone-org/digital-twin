/** @fileoverview 自定义卡片编辑页的状态管理，负责加载、修改并保存大屏节点的卡片配置。 */
import type { DashboardNodePayload, DashboardPayload } from '@dt/contracts'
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
  /** 替换目标节点的完整配置。 */
  setConfig: (next: Record<string, unknown>) => void
  load: () => Promise<void>
  save: () => Promise<boolean>
  dispose: () => void
}

/**
 * 加载指定大屏文档并校验目标节点是否存在。
 * @param state 页面状态
 * @param dashboardId 大屏 ID
 */
async function loadInto(
  state: CardPageState,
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
 * 替换目标节点的完整配置并标记为已修改。
 * @param state 页面状态
 * @param next 新配置对象
 */
function setConfigOn(
  state: CardPageState,
  next: Record<string, unknown>,
): void {
  const current = state.doc.dashboard.value
  if (current === null) return
  state.doc.dashboard.value = {
    ...current,
    nodes: current.nodes.map((one) =>
      one.id === state.nodeId() ? { ...one, configJson: next } : one,
    ),
  }
  state.isDirty.value = true
}

/**
 * 将当前大屏配置保存回服务端并同步版本。
 * @param state 页面状态
 * @param save0 文档保存函数
 */
async function saveFrom(
  state: CardPageState,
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
    setConfig: (next) => setConfigOn(state, next),
    load: () => loadInto(state, dashboardId()),
    save: () => saveFrom(state, save0),
    dispose: () => disposeDoc(doc, state.raced.cancel),
  }
}
