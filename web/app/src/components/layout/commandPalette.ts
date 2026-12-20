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
}

/**
 * 将权限收敛后的导航树与当前已打开工作页签整理为命令面板候选项。
 * @param navItems 可见导航树
 * @param tabs 当前已打开工作页签
 */
export function buildCommandEntries(
  navItems: readonly NavItem[],
  tabs: readonly WorkspaceTab[] = [],
): CommandEntry[] {
  const entries: CommandEntry[] = []

  for (const tab of tabs) {
    entries.push({
      id: `tab:${tab.key}`,
      kind: 'tab',
      label: tab.title || tab.route.path,
      group: '已打开页签',
      to: tab.route.fullPath,
      icon: 'panel-tabs',
    })
  }

  for (const item of navItems) {
    if (item.children?.length) {
      for (const child of item.children) {
        if (!child.to) continue
        entries.push({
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
    entries.push({
      id: `nav:${item.key}`,
      kind: 'nav',
      label: item.label,
      group: '主导航',
      to: item.to,
      icon: item.icon,
    })
  }

  entries.push({
    id: 'nav:profile',
    kind: 'nav',
    label: '个人中心',
    group: '账号',
    to: '/profile',
    icon: 'user',
  })

  return entries
}

/**
 * 按关键词过滤命令条目（匹配标题、分组与路由路径）。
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
    const haystack = `${entry.label} ${entry.group} ${entry.to}`.toLowerCase()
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
