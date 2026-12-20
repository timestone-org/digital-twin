/** @fileoverview 构建、搜索与展开 OPC UA 节点树并生成可见行列表。 */

import type { OpcuaNode } from '@dt/contracts'

/** 节点树中的单个层级节点。 */
export interface NodeTreeItem {
  node: OpcuaNode
  depth: number
  children: NodeTreeItem[]
  /** 父节点不在当前数据集中，已挂至根层。 */
  isOrphan: boolean
}

/** 展开后用于展示与导航的单行树数据。 */
export interface NodeTreeRow {
  node: OpcuaNode
  depth: number
  hasChildren: boolean
  isExpanded: boolean
  isOrphan: boolean
  /** 同层兄弟的总数。 */
  setSize: number
  /** 在同层兄弟中的序号，从 1 起。 */
  posInSet: number
}

/**
 * 将扁平节点列表组装为带层级信息的节点树。
 * @param nodes 扁平节点数组
 */
export function buildNodeTree(nodes: readonly OpcuaNode[]): NodeTreeItem[] {
  const items = new Map<string, NodeTreeItem>()
  const ordered: NodeTreeItem[] = []
  for (const node of nodes) {
    const item: NodeTreeItem = {
      node,
      depth: 0,
      children: [],
      isOrphan: false,
    }
    items.set(node.id, item)
    ordered.push(item)
  }

  const roots: NodeTreeItem[] = []
  for (const item of ordered) {
    const parentId = item.node.parent_id
    const parent = parentId === null ? undefined : items.get(parentId)
    if (parent === undefined) {
      item.isOrphan = parentId !== null
      roots.push(item)
    } else {
      parent.children.push(item)
    }
  }

  /**
   * 为节点及其子节点写入层级深度。
   * @param list 当前层级的节点列表
   * @param depth 当前层级深度
   */
  const assignDepth = (list: NodeTreeItem[], depth: number): void => {
    for (const item of list) {
      item.depth = depth
      assignDepth(item.children, depth + 1)
    }
  }
  assignDepth(roots, 0)
  return roots
}

/**
 * 判断节点是否匹配搜索关键词。
 * @param node 待匹配的节点
 * @param keyword 搜索关键词，空串视为匹配
 */
export function matchesKeyword(node: OpcuaNode, keyword: string): boolean {
  const needle = keyword.toLowerCase()
  if (needle === '') return true
  return (
    node.browse_name.toLowerCase().includes(needle) ||
    node.identifier.toLowerCase().includes(needle) ||
    node.node_id.toLowerCase().includes(needle)
  )
}

/**
 * 按关键词过滤节点树并保留命中节点的祖先路径。
 * @param roots 完整树的根节点列表
 * @param keyword 搜索关键词，空串返回原根节点列表
 */
export function filterNodeTree(
  roots: readonly NodeTreeItem[],
  keyword: string,
): NodeTreeItem[] {
  const needle = keyword.trim()
  if (needle === '') return [...roots]

  /**
   * 筛选当前子树并返回需保留的节点副本。
   * @param item 当前树节点
   * @param depth 当前节点深度
   */
  const keep = (item: NodeTreeItem, depth: number): NodeTreeItem | null => {
    const children: NodeTreeItem[] = []
    for (const child of item.children) {
      const kept = keep(child, depth + 1)
      if (kept !== null) children.push(kept)
    }
    if (children.length === 0 && !matchesKeyword(item.node, needle)) {
      return null
    }
    return { node: item.node, depth, children, isOrphan: item.isOrphan }
  }

  const out: NodeTreeItem[] = []
  for (const root of roots) {
    const kept = keep(root, 0)
    if (kept !== null) out.push(kept)
  }
  return out
}

/**
 * 生成当前展开状态下可见的扁平树行列表。
 * @param roots 树的根节点列表
 * @param expanded 已展开的节点标识集合
 * @param expandAll 是否忽略折叠状态全部展开
 */
export function visibleRows(
  roots: readonly NodeTreeItem[],
  expanded: ReadonlySet<string>,
  expandAll = false,
): NodeTreeRow[] {
  const out: NodeTreeRow[] = []
  /**
   * 收集当前层级及其已展开子层级的可见树行。
   * @param list 当前层级的节点列表
   */
  const walk = (list: readonly NodeTreeItem[]): void => {
    list.forEach((item, index) => {
      const hasChildren = item.children.length > 0
      const isExpanded =
        hasChildren && (expandAll || expanded.has(item.node.id))
      out.push({
        node: item.node,
        depth: item.depth,
        hasChildren,
        isExpanded,
        isOrphan: item.isOrphan,
        setSize: list.length,
        posInSet: index + 1,
      })
      if (isExpanded) walk(item.children)
    })
  }
  walk(roots)
  return out
}

/**
 * 收集树中所有包含子节点的节点标识。
 * @param roots 树的根节点列表
 */
export function expandableIds(roots: readonly NodeTreeItem[]): string[] {
  const out: string[] = []
  /**
   * 收集当前层级及其子树中拥有子节点的标识。
   * @param list 当前层级的节点列表
   */
  const walk = (list: readonly NodeTreeItem[]): void => {
    for (const item of list) {
      if (item.children.length > 0) {
        out.push(item.node.id)
        walk(item.children)
      }
    }
  }
  walk(roots)
  return out
}

/**
 * 查找指定节点从根到父节点的全部祖先标识。
 * @param roots 树的根节点列表
 * @param nodeId 目标节点标识
 */
export function ancestorIds(
  roots: readonly NodeTreeItem[],
  nodeId: string,
): string[] {
  const path: string[] = []
  /**
   * 查找目标节点并记录沿途祖先标识。
   * @param list 当前层级的节点列表
   * @param trail 当前已遍历的祖先标识路径
   */
  const walk = (list: readonly NodeTreeItem[], trail: string[]): boolean => {
    for (const item of list) {
      if (item.node.id === nodeId) {
        path.push(...trail)
        return true
      }
      if (walk(item.children, [...trail, item.node.id])) return true
    }
    return false
  }
  walk(roots, [])
  return path
}
