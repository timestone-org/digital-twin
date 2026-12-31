/** @fileoverview 层级图页面聚合状态与操作的组合式装配。 */
import { Controller, createState } from './hierarchyPageState'

/** 装配层级图页面所需的全部编辑、项目、绘图与文件操作。 */
export function useHierarchyPage() {
  const state = createState()
  const controller = new Controller(state)
  return {
    editor: state.editor,
    saving: state.saving,
    projects: state.projects,
    compute: state.compute,
    canEdit: state.canEdit,
    available: state.available,
    checking: state.checking,
    availabilityError: state.availabilityError,
    address: state.address,
    mode: state.mode,
    drawing: state.drawing,
    busy: state.busy,
    status: state.status,
    outdated: state.outdated,
    isHistoryOpen: state.isHistoryOpen,
    isNewOpen: state.isNewOpen,
    newTitle: state.newTitle,
    useSample: state.useSample,
    safe: controller.safe,
    initialize: state.initialize,
    open: controller.open,
    reload: controller.reload,
    create: controller.create,
    duplicate: controller.duplicate,
    remove: controller.remove,
    arrange: controller.arrange,
    draw: controller.draw,
    exportFile: controller.exportFile,
    exportTemplate: controller.exportTemplate,
    importFiles: controller.importFiles,
    history: controller.history,
  }
}
