/** @fileoverview 全局命令面板的候选条目构建、关键词过滤与高亮索引循环。 */
import type { WorkspaceTab } from '@/features/workspace/context'
import type { NavItem } from './navItems'

/** 命令面板中的单个可跳转条目。 */
export interface CommandEntry {
  id: string
  kind: 'tab' | 'nav'
  label: string
  group: string
  to: string
  icon: string
  /** 附加检索关键词，用于在去重后保留原导航分组或标题的检索能力。 */
  keywords?: string | undefined
}

/**
 * 将权限收敛后的导航树平铺为标准命令条目列表。
 * @param navItems 可见导航树
 */
function flattenNavEntries(navItems: readonly NavItem[]): CommandEntry[] {
  const list: CommandEntry[] = []
  for (const item of navItems) {
    if (item.children?.length) {
      for (const child of item.children) {
        if (!child.to) continue
        list.push({
          id: `nav:${child.key}`,
          kind: 'nav',
          label: child.label,
          group: item.label,
          to: child.to,
          icon: child.icon,
        })
      }
      continue
    }
    if (!item.to) continue
    list.push({
      id: `nav:${item.key}`,
      kind: 'nav',
      label: item.label,
      group: '主导航',
      to: item.to,
      icon: item.icon,
    })
  }
  list.push({
    id: 'nav:profile',
    kind: 'nav',
    label: '个人中心',
    group: '账号',
    to: '/profile',
    icon: 'user',
  })
  return list
}

/**
 * 将权限收敛后的导航树与当前已打开工作页签整理为命令面板候选项，并按完整路径去重。
 * @param navItems 可见导航树
 * @param tabs 当前已打开工作页签
 */
export function buildCommandEntries(
  navItems: readonly NavItem[],
  tabs: readonly WorkspaceTab[] = [],
): CommandEntry[] {
  const navEntries = flattenNavEntries(navItems)
  const navByPath = new Map(navEntries.map((entry) => [entry.to, entry]))
  const openedPaths = new Set<string>()
  const entries: CommandEntry[] = []

  for (const tab of tabs) {
    const to = tab.route.fullPath
    openedPaths.add(to)
    const matchedNav = navByPath.get(to)
    const label = tab.title || tab.route.path
    const keywords = matchedNav
      ? matchedNav.label === label
        ? matchedNav.group
        : `${matchedNav.group} ${matchedNav.label}`
      : undefined
    entries.push({
      id: `tab:${tab.key}`,
      kind: 'tab',
      label,
      group: '已打开页签',
      to,
      icon: matchedNav?.icon ?? 'panel-tabs',
      ...(keywords === undefined ? {} : { keywords }),
    })
  }

  for (const entry of navEntries) {
    if (openedPaths.has(entry.to)) continue
    entries.push(entry)
  }

  return entries
}

/**
 * 按关键词过滤命令条目（匹配标题、分组、附加关键词与路由路径）。
 * @param entries 全部候选条目
 * @param keyword 用户输入
 */
export function filterCommandEntries(
  entries: readonly CommandEntry[],
  keyword: string,
): CommandEntry[] {
  const term = keyword.trim().toLowerCase()
  if (term === '') return [...entries]
  const tokens = term.split(/\s+/)
  return entries.filter((entry) => {
    const haystack =
      `${entry.label} ${entry.group} ${entry.keywords ?? ''} ${entry.to}`.toLowerCase()
    return tokens.every((token) => haystack.includes(token))
  })
}

/**
 * 计算上下方向键移动后的高亮索引（越界时循环）。
 * @param current 当前高亮下标
 * @param delta 偏移量（-1 或 1）
 * @param total 条目总数
 */
export function stepCommandIndex(
  current: number,
  delta: -1 | 1,
  total: number,
): number {
  if (total <= 0) return -1
  return (current + delta + total) % total
}
