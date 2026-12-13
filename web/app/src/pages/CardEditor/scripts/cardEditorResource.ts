/** @fileoverview 卡片文档的资源归属、保存校验与回执对账。 */
import type { DashboardPayload } from '@dt/contracts'
import type { Ref } from 'vue'

import type { RacedFetch } from '@/composables/useRacedFetch'
import type { DocState } from '@/features/dashboard/docIo'
import {
  removedSavedBindings,
  withoutRemovedBindings,
} from '@/features/dashboard/missingPointBindings'

export interface CardPageState {
  doc: DocState
  missing: Ref<boolean>
  isDirty: Ref<boolean>
  raced: RacedFetch
  dashboardId: () => string
  nodeId: () => string
  loadedNodeId: string | null
}

/** 跨资源先隔离旧草稿；同资源重载仍可保留已确认的草稿。 */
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

/** 只返回当前路由已成功加载且可保存的文档。 */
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

/** 回填当前资源的保存版本，同时保留请求期间新增的草稿。 */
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
