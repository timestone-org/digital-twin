/** @fileoverview 层级图文档保存状态的组合式装配。 */
import { Controller, createState } from './hierarchySavingState'
import type { HierarchyEditor } from './useHierarchyDocument'

/**
 * 装配层级图文档的自动保存状态与手动冲刷能力。
 * @param editor 层级图文档编辑器实例
 * @param canEdit 返回当前是否允许编辑的函数
 */
export function useHierarchySaving(
  editor: HierarchyEditor,
  canEdit: () => boolean,
) {
  const state = createState(editor, canEdit)
  const controller = new Controller(state)
  return {
    savedProject: state.savedProject,
    projectId: state.projectId,
    revision: state.revision,
    dirty: state.dirty,
    saving: state.saving,
    error: state.error,
    install: controller.install,
    flush: controller.flush,
  }
}
