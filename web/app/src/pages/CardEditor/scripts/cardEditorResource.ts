/** @fileoverview 卡片文档的资源归属、保存校验与回执对账。 */
import type { DashboardPayload } from '@dt/contracts'
import type { Ref } from 'vue'

import type { RacedFetch } from '@/composables/useRacedFetch'
import type { DocState } from '@/features/dashboard/docIo'
import {
  removedSavedBindings,
  withoutRemovedBindings,
} from '@/features/dashboard/missingPointBindings'

/** 卡片编辑页的资源状态集合。 */
export interface CardPageState {
  doc: DocState
  missing: Ref<boolean>
  isDirty: Ref<boolean>
  raced: RacedFetch
  dashboardId: () => string
  nodeId: () => string
  loadedNodeId: string | null
}

/**
 * 校验并准备指定大屏节点的加载，跨资源时清理旧草稿。
 * @param state 页面状态
 * @param dashboardId 目标大屏 ID
 */
export function prepareCardLoad(
  state: CardPageState,
  dashboardId: string,
): string {
  const forNode = state.nodeId()
  if (
    state.doc.dashboard.value?.id !== dashboardId ||
    state.loadedNodeId !== forNode
  ) {
    state.doc.dashboard.value = null
    state.isDirty.value = false
    state.loadedNodeId = null
  }
  return forNode
}

/**
 * 返回当前可安全保存的文档快照，条件不满足时返回空。
 * @param state 页面状态
 */
export function cardSaveSnapshot(
  state: CardPageState,
): DashboardPayload | null {
  const current = state.doc.dashboard.value
  if (
    current === null ||
    state.doc.saving.value ||
    state.doc.loading.value ||
    state.doc.isDisposed === true ||
    current.id !== state.dashboardId() ||
    state.loadedNodeId !== state.nodeId() ||
    state.missing.value
  )
    return null
  return current
}

/**
 * 应用保存回执版本，同时保留提交期间新增的本地草稿。
 * @param state 页面状态
 * @param current 提交时的文档快照
 * @param saved 保存后的文档
 * @param generation 加载代数
 */
export function acceptSavedCard(
  state: CardPageState,
  current: DashboardPayload,
  saved: DashboardPayload,
  generation: number,
): void {
  if (generation !== (state.doc.loadGeneration ?? 0)) return
  const draft = state.doc.dashboard.value
  if (draft === null || draft.id !== current.id) return
  if (draft === current || draft === saved) {
    state.doc.dashboard.value = saved
    state.isDirty.value = false
    return
  }
  const sentById = new Map(current.nodes.map((node) => [node.id, node]))
  const receivedById = new Map(saved.nodes.map((node) => [node.id, node]))
  state.doc.dashboard.value = {
    ...draft,
    rowVersion: saved.rowVersion,
    updatedAt: saved.updatedAt,
    nodes: draft.nodes.map((node) => {
      const sent = sentById.get(node.id)
      const received = receivedById.get(node.id)
      if (sent === undefined || received === undefined) return node
      const removed = removedSavedBindings(sent.bindings, received.bindings)
      const bindings = withoutRemovedBindings(
        node.bindings,
        removed,
        node.moduleType,
      )
      return bindings === node.bindings
        ? node
        : { ...node, bindings: [...bindings] }
    }),
  }
}
