/** @fileoverview 定义工作页签与编辑器缓存的路由归属规则。 */
import type { RouteLocationNormalized } from 'vue-router'

// 需要保留页面状态的路由名称集合
const CACHED_PAGES = new Set([
  'dashboard-editor',
  'twin-editor',
  'twin-2d-editor',
  'card-editor',
  'modeling-canvas',
  'report-editor',
  'trend',
])
// 不纳入工作页签的独立路由名称集合
const STANDALONE_PAGES = new Set([
  'login',
  'forbidden',
  'not-found',
  'dashboard-view',
])

/**
 * 判断路由是否属于工作页签管理范围。
 * @param route 目标路由对象
 */
export function isWorkspaceRoute(route: RouteLocationNormalized): boolean {
  return (
    route.matched.length > 0 &&
    route.meta.anonymous !== true &&
    !STANDALONE_PAGES.has(String(route.name))
  )
}

/**
 * 判断路由切换离开时是否保留页面实例。
 * @param route 目标路由对象
 */
export function shouldCacheRoute(route: RouteLocationNormalized): boolean {
  return CACHED_PAGES.has(String(route.name))
}

/**
 * 计算路由对应的工作页签标识，同一台账下各分区共用同一页签。
 * @param route 当前业务路由
 */
export function workspaceKey(route: RouteLocationNormalized): string {
  const tableId = route.params['tableId']
  return typeof tableId === 'string' &&
    String(route.name).startsWith('dataset-table-')
    ? '/datasets/' + encodeURIComponent(tableId)
    : route.path
}
