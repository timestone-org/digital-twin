/** @fileoverview 层级图计算任务状态的组合式装配。 */
import { Controller, createState } from './hierarchyComputeState'

/** 装配层级图计算任务的执行、状态与取消能力。 */
export function useHierarchyCompute() {
  const state = createState()
  const controller = new Controller(state)
  return {
    run: controller.run,
    busy: state.busy,
    error: state.error,
    issues: state.issues,
    cancel: state.request.cancel,
  }
}
