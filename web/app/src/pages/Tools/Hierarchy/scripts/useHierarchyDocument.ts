/** @fileoverview 层级图文档编辑状态的组合式装配。 */
import { Controller, createState } from './hierarchyDocumentState'

/** 装配层级图文档、选择态、草稿与撤销编辑能力。 */
export function useHierarchyDocument() {
  const state = createState()
  const controller = new Controller(state)
  return {
    document: state.document,
    viewport: state.viewport,
    selectedIds: state.selectedIds,
    edgeId: state.edgeId,
    drafts: state.drafts,
    selected: state.selected,
    editing: state.editing,
    hasDrafts: state.hasDrafts,
    past: state.past,
    future: state.future,
    install: controller.install,
    setViewport: controller.setViewport,
    commit: controller.commit,
    select: controller.select,
    selectEdge: controller.selectEdge,
    applyDrafts: controller.applyDrafts,
    patchDraft: controller.patchDraft,
    discardDrafts: controller.discardDrafts,
    add: controller.add,
    connect: controller.connect,
    remove: controller.remove,
    move: controller.move,
    align: controller.align,
    nudge: controller.nudge,
    undo: controller.undo,
  }
}
export type { NodeDraft } from './hierarchyDocumentState'
/** 层级图文档编辑器实例类型。 */
export type HierarchyEditor = ReturnType<typeof useHierarchyDocument>
