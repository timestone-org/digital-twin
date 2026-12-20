/** @fileoverview 层级图项目列表与版本操作的组合式装配。 */
import { Controller, createState } from './hierarchyProjectsState'
import type { useHierarchySaving } from './useHierarchySaving'

/**
 * 装配层级图项目列表、新建删除与版本历史操作能力。
 * @param saving 层级图保存状态实例
 */
export function useHierarchyProjects(
  saving: ReturnType<typeof useHierarchySaving>,
) {
  const state = createState(saving)
  const controller = new Controller(state)
  return {
    items: state.items,
    versions: state.versions,
    page: state.page,
    total: state.total,
    query: state.query,
    loading: state.loading,
    listLoading: state.listLoading,
    error: state.error,
    refresh: state.refresh,
    search: state.search,
    setQuery: state.setQuery,
    goToPage: state.goToPage,
    open: controller.open,
    cancelRead: controller.cancelRead,
    reloadCurrent: controller.reloadCurrent,
    create: controller.create,
    remove: controller.remove,
    loadHistory: controller.loadHistory,
    restore: controller.restore,
  }
}
