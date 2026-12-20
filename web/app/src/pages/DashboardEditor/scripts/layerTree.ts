/**
 * @fileoverview 图层树的纯数据逻辑：按折叠状态与层级顺序展开行清单、按关键字筛选并计算拖放落位。
 */
import type { DashboardNodePayload } from '@dt/contracts'
import type { GetModuleManifest } from '@dt/runtime'

import type { EditorFrame } from '@/features/dashboard/editorLayout'
import { nodeLabelOf } from '@/features/dashboard/nodeLabel'
import { isNodeLocked, lockedNodeIdsOf } from '@/features/dashboard/nodeLock'

const MAX_WALK = 64 // 祖先链查询最大深度

/** 图层树展示行。 */
export interface LayerRow {
  id: string
  depth: number
  node: DashboardNodePayload
  label: string
  /** 模块本地化类型名。 */
  typeLabel: string
  icon: string
  isContainer: boolean
  hasChildren: boolean
  /** 自身或祖先是否被隐藏。 */
  isDimmed: boolean
  /** 自身是否显式锁定。 */
  isLocked: boolean
  /** 是否因祖先容器锁定而间接受锁。 */
  isAncestorLocked: boolean
}

/** 拖放落点相对目标行的位置。 */
export type DropPos = 'before' | 'inside' | 'after'

/** 拖放计算出的目标父节点与层内位置。 */
export interface DropTarget {
  parentId: string | null
  at: number | null
}

/**
 * 构造单条图层展示行的信息。
 * @param frame 节点布局帧
 * @param node 节点数据
 * @param getManifest 模块清单读取函数
 * @param hasChildren 是否存在子节点
 * @param effectiveLocked 有效锁定节点集合
 */
function rowOf(
  frame: EditorFrame,
  node: DashboardNodePayload,
  getManifest: GetModuleManifest,
  hasChildren: boolean,
  effectiveLocked: ReadonlySet<string>,
): LayerRow {
  const manifest = getManifest(node.moduleType)
  const selfLocked = isNodeLocked(node)
  return {
    id: frame.id,
    depth: frame.depth,
    node,
    label: nodeLabelOf(node, getManifest),
    typeLabel: manifest?.displayName ?? node.moduleType,
    icon: manifest?.icon ?? 'layout-grid',
    isContainer: manifest?.isContainer === true,
    hasChildren,
    isDimmed: !frame.isVisible,
    isLocked: selfLocked,
    isAncestorLocked: !selfLocked && effectiveLocked.has(frame.id),
  }
}

/**
 * 按层级与叠放倒序将可见节点展开为图层树行清单。
 * @param frames 布局帧集合
 * @param nodes 全量节点集合
 * @param getManifest 模块清单读取函数
 * @param collapsed 已折叠的节点标识集合
 */
export function layerRows(
  frames: readonly EditorFrame[],
  nodes: readonly DashboardNodePayload[],
  getManifest: GetModuleManifest,
  collapsed: ReadonlySet<string>,
): LayerRow[] {
  const byId = new Map(nodes.map((node) => [node.id, node] as const))
  const byParent = new Map<string | null, EditorFrame[]>()
  for (const frame of frames) {
    const node = byId.get(frame.id)
    if (node === undefined) continue
    const bucket = byParent.get(node.parentId)
    if (bucket === undefined) byParent.set(node.parentId, [frame])
    else bucket.push(frame)
  }
  const effectiveLocked = lockedNodeIdsOf(nodes)
  const rows: LayerRow[] = []
  /**
   * 展开指定父节点下的所有可见子孙节点。
   * @param parentId 父节点标识，根节点传 null
   */
  const walk = (parentId: string | null): void => {
    const bucket = byParent.get(parentId) ?? []
    for (let index = bucket.length - 1; index >= 0; index -= 1) {
      const frame = bucket[index]
      const node = frame === undefined ? undefined : byId.get(frame.id)
      if (frame === undefined || node === undefined) continue
      rows.push(
        rowOf(
          frame,
          node,
          getManifest,
          byParent.has(frame.id),
          effectiveLocked,
        ),
      )
      if (!collapsed.has(frame.id)) walk(frame.id)
    }
  }
  walk(null)
  return rows
}

/**
 * 按关键字过滤图层行并保留命中节点的祖先路径。
 * @param rows 已展开的图层行清单
 * @param nodes 全量节点集合
 * @param query 搜索关键字
 */
export function filterLayerRows(
  rows: readonly LayerRow[],
  nodes: readonly DashboardNodePayload[],
  query: string,
): LayerRow[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') return [...rows]
  const byId = new Map(nodes.map((node) => [node.id, node] as const))
  const visible = new Set<string>()
  for (const row of rows) {
    const matched =
      row.label.toLowerCase().includes(needle) ||
      row.typeLabel.toLowerCase().includes(needle) ||
      row.node.moduleType.toLowerCase().includes(needle)
    if (!matched) continue
    let cursor: string | null = row.id
    for (let step = 0; cursor !== null && step < MAX_WALK; step += 1) {
      if (visible.has(cursor)) break
      visible.add(cursor)
      cursor = byId.get(cursor)?.parentId ?? null
    }
  }
  return rows.filter((row) => visible.has(row.id))
}

/**
 * 判断候选节点是否位于指定节点自身或其后代子树内。
 * @param nodes 全量节点集合
 * @param candidate 候选节点标识
 * @param rootId 参考根节点标识
 */
export function isOwnSubtree(
  nodes: readonly DashboardNodePayload[],
  candidate: string | null,
  rootId: string,
): boolean {
  const byId = new Map(nodes.map((node) => [node.id, node] as const))
  let cursor = candidate
  for (let step = 0; cursor !== null && step < MAX_WALK; step += 1) {
    if (cursor === rootId) return true
    cursor = byId.get(cursor)?.parentId ?? null
  }
  return false
}

/**
 * 根据指针垂直偏移判断相对目标行的落点区域。
 * @param offsetY 指针相对行顶部的垂直偏移
 * @param height 目标行高度
 * @param isContainer 目标行是否为容器节点
 */
export function dropPosition(
  offsetY: number,
  height: number,
  isContainer: boolean,
): DropPos {
  if (isContainer) {
    if (offsetY < height / 3) return 'before'
    return offsetY > (height * 2) / 3 ? 'after' : 'inside'
  }
  return offsetY < height / 2 ? 'before' : 'after'
}

/**
 * 将一次拖放操作换算为目标父节点与层内位置，不合法时返回 null。
 * @param nodes 全量节点集合
 * @param movingId 被拖动节点标识
 * @param target 目标节点标识及其父节点标识
 * @param pos 相对目标行的落点位置
 */
export function resolveDrop(
  nodes: readonly DashboardNodePayload[],
  movingId: string,
  target: { id: string; parentId: string | null },
  pos: DropPos,
): DropTarget | null {
  if (movingId === target.id) return null
  if (pos === 'inside') {
    return isOwnSubtree(nodes, target.id, movingId)
      ? null
      : { parentId: target.id, at: null }
  }
  if (isOwnSubtree(nodes, target.parentId, movingId)) return null
  const order = nodes
    .filter((node) => node.parentId === target.parentId && node.id !== movingId)
    .sort(
      (left, right) =>
        left.zIndex - right.zIndex || left.id.localeCompare(right.id),
    )
    .map((node) => node.id)
  const index = order.indexOf(target.id)
  if (index < 0) return null
  return { parentId: target.parentId, at: pos === 'before' ? index + 1 : index }
}
