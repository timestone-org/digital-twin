/** @fileoverview 地址空间展开行的扁平索引与虚拟滚动视口计算。 */
import type { TreeNode } from './browseTree'

export const BROWSE_ROW_HEIGHT = 32 // 单行固定高度（像素）
export const BROWSE_OVERSCAN = 6 // 视口上下额外缓冲行数
export const BROWSE_INITIAL_HEIGHT = 480 // 初始视口高度（像素）

/** 浏览树虚拟列表的可渲染行。 */
export type BrowseRow =
  | {
      kind: 'node'
      key: string
      node: TreeNode
      depth: number
      path: readonly string[]
    }
  | { kind: 'error'; key: string; node: TreeNode; depth: number }
  | {
      kind: 'more'
      key: string
      address: string | null
      name: string
      isLoading: boolean
      depth: number
    }

/**
 * 构建当前展开状态下的可见行扁平列表。
 * @param roots 根节点列表
 * @param nextToken 根级续页令牌
 * @param isLoadingMore 根级是否正在加载更多
 */
export function visibleBrowseRows(
  roots: readonly TreeNode[],
  nextToken: string | null,
  isLoadingMore: boolean,
): BrowseRow[] {
  const rows: BrowseRow[] = []
  const pending: BrowseRow[] = []
  if (nextToken !== null) {
    pending.push(moreRow(null, '根节点', isLoadingMore, []))
  }
  pushNodes(pending, roots, [])
  while (pending.length > 0) {
    const row = pending.pop()
    if (row === undefined) break
    rows.push(row)
    if (row.kind !== 'node') continue
    const node = row.node
    if (node.isOpen) {
      if (node.nextToken !== null || node.isIncomplete) {
        pending.push(moreRow(node.address, node.name, node.isLoading, row.path))
      }
      pushNodes(pending, node.children ?? [], row.path)
    }
    if (node.error !== null) {
      pending.push({
        kind: 'error',
        key: rowKey('error', row.path),
        node,
        depth: row.depth + 1,
      })
    }
  }
  return rows
}

/**
 * 追加指定节点的子节点以供后续展开。
 * @param pending 待展开行列表
 * @param nodes 同级节点列表
 * @param parentPath 父节点路径
 */
function pushNodes(
  pending: BrowseRow[],
  nodes: readonly TreeNode[],
  parentPath: readonly string[],
): void {
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const node = nodes[index]
    if (node !== undefined) {
      const path = [...parentPath, node.address]
      pending.push({
        kind: 'node',
        key: rowKey('node', path),
        node,
        depth: parentPath.length,
        path,
      })
    }
  }
}

/**
 * 创建加载更多行项。
 * @param address 父节点寻址串；根级为 null
 * @param name 所属层级显示名称
 * @param isLoading 是否正在加载
 * @param path 祖先路径
 */
function moreRow(
  address: string | null,
  name: string,
  isLoading: boolean,
  path: readonly string[],
): BrowseRow {
  return {
    kind: 'more',
    key: rowKey('more', path),
    address,
    name,
    isLoading,
    depth: path.length,
  }
}

/**
 * 生成包含祖先路径的唯一行键以区分共享寻址串的节点。
 * @param kind 行类型
 * @param path 节点完整祖先路径
 */
function rowKey(kind: BrowseRow['kind'], path: readonly string[]): string {
  return `${kind}:${JSON.stringify(path)}`
}

/**
 * 计算当前滚动视口及缓冲区的可见行索引范围。
 * @param total 总行数
 * @param scrollTop 当前滚动偏移（像素）
 * @param height 视口高度（像素）
 */
export function browseWindow(
  total: number,
  scrollTop: number,
  height: number,
): { start: number; end: number } {
  const safeTop = Math.max(
    0,
    Math.min(scrollTop, total * BROWSE_ROW_HEIGHT - height),
  )
  return {
    start: Math.max(
      0,
      Math.floor(safeTop / BROWSE_ROW_HEIGHT) - BROWSE_OVERSCAN,
    ),
    end: Math.min(
      total,
      Math.ceil((safeTop + height) / BROWSE_ROW_HEIGHT) + BROWSE_OVERSCAN,
    ),
  }
}
