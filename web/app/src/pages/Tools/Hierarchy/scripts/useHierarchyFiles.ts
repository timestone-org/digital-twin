/** @fileoverview 层级图文件导入导出状态的组合式装配。 */
import { Controller, createState } from './hierarchyFilesState'
import type { useHierarchyCompute } from './useHierarchyCompute'

/**
 * 装配层级图文件的导入与导出能力。
 * @param compute 层级图计算任务实例
 */
export function useHierarchyFiles(
  compute: ReturnType<typeof useHierarchyCompute>,
) {
  const state = createState(compute)
  const controller = new Controller(state)
  return {
    busy: state.busy,
    importFile: controller.importFile,
    exportFile: controller.exportFile,
  }
}
