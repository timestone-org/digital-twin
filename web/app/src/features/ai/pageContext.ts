/** @fileoverview 提供助手所需的当前页面路径定位，不包含查询参数与片段。 */
/** 获取当前页面的路径。 */
export function currentPagePath(): string {
  return window.location.pathname
}
