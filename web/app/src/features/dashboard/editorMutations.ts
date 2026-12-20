/** @fileoverview 编辑器草稿的文档变更、选中控制与基线重置动作工厂。 */
import type { ShallowRef } from 'vue'
import type { DashboardNodePayload } from '@dt/contracts'

import type { EditorHistory } from '@/composables/useEditorHistory'
import { isSameNodeList, sortNodes } from './editorDoc'
import {
  prunedSelection,
  sanitizedSelection,
  toggledSelection,
} from './editorSelection'

/** 一次文档改动：拿当前节点表，给出新的节点表。 */
export type NodeChange = (
  nodes: readonly DashboardNodePayload[],
) => DashboardNodePayload[]

/** 五个动作共用的三份引用，由组合式持有。 */
export interface EditorDraftRefs {
  history: EditorHistory
  /** 保存基线；「脏」按引用与它比。 */
  baseline: ShallowRef<readonly DashboardNodePayload[]>
  /** 选中集，末位是主选中。 */
  selection: ShallowRef<readonly string[]>
}

/** 编辑器草稿的五个状态变异动作契约。 */
export interface EditorMutations {
  /**
   * 应用一次文档改动并更新历史与选中集。
   * @param change 节点表变更函数
   * @param mergeKey 可选的连续输入合并键
   */
  apply: (change: NodeChange, mergeKey?: string | null) => void
  /** 单选指定节点，传入 null 时清空选中集。 */
  select: (nodeId: string | null) => void
  /** 切换指定节点的选中状态。 */
  toggleSelect: (nodeId: string) => void
  /** 整体替换选中集并剔除无效节点标识。 */
  setSelection: (nodeIds: readonly string[]) => void
  /** 重置基线节点列表与编辑历史。 */
  reset: (nodes: readonly DashboardNodePayload[]) => void
}

/**
 * 创建绑定到草稿状态引用的编辑器变异动作集合。
 * @param refs 编辑器历史、基线与选中集引用
 */
export function editorMutations(refs: EditorDraftRefs): EditorMutations {
  const { history, baseline, selection } = refs

  return {
    apply: (change, mergeKey = null) => {
      const current = history.present.value
      const next = sortNodes(change(current))
      if (isSameNodeList(next, current)) return
      history.commit(next, mergeKey)
      selection.value = prunedSelection(selection.value, next)
    },
    select: (nodeId) => {
      history.flush()
      selection.value = nodeId === null ? [] : [nodeId]
    },
    toggleSelect: (nodeId) => {
      history.flush()
      selection.value = toggledSelection(selection.value, nodeId)
    },
    setSelection: (nodeIds) => {
      history.flush()
      selection.value = sanitizedSelection(nodeIds, history.present.value)
    },
    reset: (next) => {
      const sorted = sortNodes(next)
      history.reset(sorted)
      baseline.value = sorted
      selection.value = prunedSelection(selection.value, sorted)
    },
  }
}
