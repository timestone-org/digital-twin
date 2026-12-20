/**
 * @fileoverview 节点入场错峰延迟计算工具，按节点空间位置顺序分配递增的入场延迟。
 */
import type { RuntimeNode } from './nodeTree'

export const ENTER_STAGGER_MS = 45 // 相邻节点入场错峰间隔毫秒数
export const MAX_STAGGERED_NODES = 12 // 错峰递增的最大节点档位数

/**
 * 计算当前层各节点的入场延迟毫秒数。
 * @param nodes 当前层待展示的节点列表
 * @param baseMs 起始延迟毫秒数
 */
export function entranceDelays(
  nodes: readonly RuntimeNode[],
  baseMs: number,
): ReadonlyMap<string, number> {
  const ordered = [...nodes].sort(
    (a, b) => a.box.y - b.box.y || a.box.x - b.box.x || (a.id < b.id ? -1 : 1),
  )
  const delays = new Map<string, number>()
  ordered.forEach((node, index) => {
    const step = Math.min(index, MAX_STAGGERED_NODES)
    delays.set(node.id, baseMs + step * ENTER_STAGGER_MS)
  })
  return delays
}
