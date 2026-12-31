/** @fileoverview 大屏编辑器草稿状态，管理节点树、选中集、排版与撤销重做历史。 */

import { computed, shallowRef, type ComputedRef } from 'vue'
import type { BindingPayload, DashboardNodePayload } from '@dt/contracts'
import type { GetModuleManifest } from '@dt/runtime'

import {
  useEditorHistory,
  type EditorHistory,
  type EditorSnapshot,
} from '@/composables/useEditorHistory'
import { isSameNodeList } from '@/features/dashboard/editorDoc'
import {
  layoutFrames,
  type EditorLayout,
} from '@/features/dashboard/editorLayout'
import {
  editorMutations,
  type EditorMutations,
} from '@/features/dashboard/editorMutations'
import { prunedSelection } from '@/features/dashboard/editorSelection'
import {
  removedSavedBindings,
  withoutRemovedBindings,
} from '@/features/dashboard/missingPointBindings'

export type { NodeChange } from '@/features/dashboard/editorMutations'

/** 大屏编辑器状态与编辑操作契约。 */
export interface DashboardEditor extends EditorMutations {
  nodes: ComputedRef<readonly DashboardNodePayload[]>
  /** 主选中节点标识。 */
  selectedId: ComputedRef<string | null>
  selected: ComputedRef<DashboardNodePayload | null>
  /** 按选择顺序排列的选中节点标识列表。 */
  selectedIds: ComputedRef<readonly string[]>
  selectedNodes: ComputedRef<readonly DashboardNodePayload[]>
  layout: ComputedRef<EditorLayout>
  isDirty: ComputedRef<boolean>
  canUndo: ComputedRef<boolean>
  canRedo: ComputedRef<boolean>
  /** 结束当前的撤销记录合并窗口。 */
  flush: () => void
  undo: () => void
  redo: () => void
  /** 更新已发送草稿的保存基线并同步服务端确认移除的绑定。 */
  markSaved: (
    sent: readonly DashboardNodePayload[],
    received: readonly DashboardNodePayload[],
  ) => void
}

/**
 * 从快照节点中剔除已移除的点位绑定。
 * @param snapshot 待处理的节点快照
 * @param removed 需要剔除的绑定列表
 */
function withoutRemovedPoints(
  snapshot: EditorSnapshot,
  removed: readonly BindingPayload[],
): EditorSnapshot {
  const next = snapshot.map((node) => {
    if (node.bindings.length === 0) return node
    const bindings = withoutRemovedBindings(
      node.bindings,
      removed,
      node.moduleType,
    )
    return bindings === node.bindings
      ? node
      : { ...node, bindings: [...bindings] }
  })
  return isSameNodeList(next, snapshot) ? snapshot : next
}

/**
 * 将服务端确认移除的绑定同步到历史快照并返回对齐后的基线快照。
 * @param history 编辑器历史记录对象
 * @param sent 已提交保存的快照
 * @param received 服务端返回的最新快照
 */
function reconcileSavedHistory(
  history: EditorHistory,
  sent: EditorSnapshot,
  received: EditorSnapshot,
): EditorSnapshot {
  const removed = removedSavedBindings(
    sent.flatMap((node) => node.bindings),
    received.flatMap((node) => node.bindings),
  )
  if (removed.length === 0) return sent
  const saved = withoutRemovedPoints(sent, removed)
  history.mapSnapshots((snapshot) =>
    snapshot === sent ? saved : withoutRemovedPoints(snapshot, removed),
  )
  return saved
}

/**
 * 创建大屏编辑器草稿状态与操作集合。
 * @param getManifest 模块清单解析器
 */
export function useDashboardEditor(
  getManifest: GetModuleManifest,
): DashboardEditor {
  const history = useEditorHistory([])
  const baseline = shallowRef<readonly DashboardNodePayload[]>([])
  const selection = shallowRef<readonly string[]>([])

  const nodes = computed(() => history.present.value)

  const selectedIds = computed(() => selection.value)

  const selectedId = computed(
    () => selection.value[selection.value.length - 1] ?? null,
  )

  const selected = computed(
    () => nodes.value.find((node) => node.id === selectedId.value) ?? null,
  )

  const selectedNodes = computed(() => {
    const wanted = new Set(selection.value)
    return nodes.value.filter((node) => wanted.has(node.id))
  })

  const layout = computed(() => layoutFrames(nodes.value, getManifest))

  const isDirty = computed(() => nodes.value !== baseline.value)
  const mutations = editorMutations({ history, baseline, selection })
  /**
   * 包装历史跳转操作并在执行后收敛选中集。
   * @param step 撤销或重做动作
   */
  const travel = (step: () => void) => (): void => {
    step()
    selection.value = prunedSelection(selection.value, history.present.value)
  }

  return {
    nodes,
    selectedId,
    selected,
    selectedIds,
    selectedNodes,
    layout,
    isDirty,
    canUndo: history.canUndo,
    canRedo: history.canRedo,
    flush: history.flush,
    undo: travel(history.undo),
    redo: travel(history.redo),
    markSaved: (sent, received) => {
      if (nodes.value === sent) mutations.reset(received)
      else baseline.value = reconcileSavedHistory(history, sent, received)
    },
    ...mutations,
  }
}
