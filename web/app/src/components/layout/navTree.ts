/** @fileoverview 导航树的权限过滤与当前路由激活判定工具。 */

import { navPermissionCodes, type NavItem } from './navItems'

/** 判断当前用户是否持有指定权限码中的任一项。 */
export type NavPermissionCheck = (codes: readonly string[]) => boolean

/**
 * 判断单个导航项是否对当前权限集合可见。
 * @param item 导航项定义
 * @param hasAny 权限判定回调
 */
function canSee(item: NavItem, hasAny: NavPermissionCheck): boolean {
  const codes = navPermissionCodes(item)
  return codes.length === 0 || hasAny(codes)
}

/**
 * 按权限过滤导航树，隐藏没有可见子项的分组。
 * @param items 导航项清单
 * @param hasAny 权限判定回调
 */
export function visibleNavItems(
  items: readonly NavItem[],
  hasAny: NavPermissionCheck,
): NavItem[] {
  return items.flatMap((item) => {
    if (!item.children?.length) return canSee(item, hasAny) ? [item] : []
    const children = item.children.filter((child) => canSee(child, hasAny))
    return children.length ? [{ ...item, children }] : []
  })
}

/**
 * 判断当前路径是否命中导航目标。
 * @param currentPath 当前路由路径
 * @param to 导航项目标路径
 */
export function isPathActive(
  currentPath: string,
  to: string | undefined,
): boolean {
  if (to === undefined || to === '') return false
  if (to === '/') return currentPath === '/'
  return currentPath === to || currentPath.startsWith(`${to}/`)
}

/**
 * 判断分组是否包含当前路由命中的子项。
 * @param currentPath 当前路由路径
 * @param item 分组导航项
 */
export function isGroupActive(currentPath: string, item: NavItem): boolean {
  return activeChildKey(currentPath, item) !== null
}

/**
 * 获取分组下最匹配的激活子项标识。
 * @param currentPath 当前路由路径
 * @param item 分组导航项
 */
export function activeChildKey(
  currentPath: string,
  item: NavItem,
): string | null {
  const hits = (item.children ?? []).filter((child) =>
    isPathActive(currentPath, child.to),
  )
  const best = hits.reduce<NavItem | null>(
    (kept, child) =>
      kept === null || targetLength(child) > targetLength(kept) ? child : kept,
    null,
  )
  return best?.key ?? null
}

/**
 * 获取导航项目标路径的长度。
 * @param item 导航项定义
 */
function targetLength(item: NavItem): number {
  return item.to?.length ?? 0
}
