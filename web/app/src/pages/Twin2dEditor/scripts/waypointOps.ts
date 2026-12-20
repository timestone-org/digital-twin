/**
 * @fileoverview 连线落点与拐点纯计算工具，提供端点解析、折线生成、拐点增删改及端点吸附落点判定。
 */
import {
  applyNodeTransform,
  centerBoxOf,
  clamp,
  edgePath,
  invertNodeTransform,
  perimTToSide,
  perimeterPoint,
  polylineLength,
  portWorldPos,
  portWorldSide,
  projectToPerimT,
  sideNormal,
  twin2dOutlinePoint,
  uniqueBy,
} from '@dt/twin2d'
import type {
  Box,
  Pt,
  Twin2dEdge,
  Twin2dEdgeStyle,
  Twin2dEndpoint,
  Twin2dNode,
  Twin2dNodeStyle,
  Twin2dPort,
  Twin2dRouteKind,
  Twin2dSide,
  Twin2dWaypoint,
} from '@dt/twin2d'

import { nodeWorldBox } from './entityBoxes'
import { snapPoint } from './snapping'
import type { Twin2dSnapOptions } from './snapping'

export const TWIN_2D_DROP_SNAP_PX = 10 // 端点吸附端口的屏幕像素半径

const FALLBACK_ROUTE: Twin2dRouteKind = 'orthogonal' // 默认兜底走线模式

const PERIM_T_SCALE = 1000 // 周长参数取整缩放因子

const NOT_REVERSED = false // 编辑器默认正向绘制标识

/** 折线上离查询点最近的那一处。 */
export interface Twin2dPolylineHit {
  /** 落在第几段；第 `index` 段连接 `points[index]` 与 `points[index + 1]`。 */
  index: number
  /** 折线上的落点。 */
  point: Pt
  /** 落点到查询点的距离（设计像素）。 */
  distance: number
  /** 落点占总弧长的比例，与 `pointAlong` 同一口径。 */
  at: number
}

/** 一端解析之后：画布坐标上的落点与出线方向。 */
export interface Twin2dEdgeEnd {
  point: Pt
  side: Twin2dSide
}

/** 一个节点实例与它的样式。 */
interface NodePair {
  node: Twin2dNode
  style: Twin2dNodeStyle
}

/**
 * 计算节点实例在世界坐标系中的包围盒。
 * @param pair 节点与样式配对
 */
function worldBoxOf(pair: NodePair): Box {
  return nodeWorldBox(pair.node, pair.style)
}

/**
 * 合并后的端口表：节点上的同 id 覆盖样式里的那一个，其余追加。
 * @param pair 节点与它的样式
 */
function portsOf(pair: NodePair): Twin2dPort[] {
  return uniqueBy([...pair.node.ports, ...pair.style.ports], (port) => port.id)
}

/**
 * 计算连线端口端点的世界落点与朝向，含引脚外端偏移。
 * @param pair 节点与对应样式
 * @param portId 端口标识
 */
function portEnd(pair: NodePair, portId: string): Twin2dEdgeEnd | null {
  const pos = portWorldPos(pair.node, pair.style, portId)
  if (pos === null) return null
  const side = portWorldSide(pair.node, pair.style, portId)
  const marker = portsOf(pair).find((port) => port.id === portId)?.marker
  const reach = marker === undefined || marker === null ? 0 : marker.length
  const normal = sideNormal(side)
  return {
    point: { x: pos.x + normal.x * reach, y: pos.y + normal.y * reach },
    side,
  }
}

/**
 * 解析连线单端的落点坐标与出线方向。
 * @param end 端点定义
 * @param node 节点实例
 * @param style 节点样式
 * @param toward 对端中心坐标
 */
export function resolveEdgeEnd(
  end: Twin2dEndpoint,
  node: Twin2dNode,
  style: Twin2dNodeStyle,
  toward: Pt,
): Twin2dEdgeEnd {
  const pair: NodePair = { node, style }
  const box = worldBoxOf(pair)
  if (end.t !== null) {
    const own = centerBoxOf(node, style.size)
    const local = twin2dOutlinePoint(
      own,
      style.outline,
      perimeterPoint(own, end.t),
    )
    const point = applyNodeTransform(local.point, node, style.size)
    return { point, side: perimTToSide(projectToPerimT(box, point)) }
  }
  if (end.portId !== '') {
    const port = portEnd(pair, end.portId)
    if (port !== null) return port
  }
  const facing = projectToPerimT(box, toward)
  return {
    point: twin2dOutlinePoint(box, style.outline, perimeterPoint(box, facing))
      .point,
    side: perimTToSide(facing),
  }
}

/**
 * 节点与样式配对；节点或样式寻不到时 null。
 * @param nodeId 节点 id
 * @param nodes 全部节点
 * @param styles 全部节点样式（文档 ∪ 预置库）
 */
function pairOf(
  nodeId: string,
  nodes: readonly Twin2dNode[],
  styles: readonly Twin2dNodeStyle[],
): NodePair | null {
  const node = nodes.find((item) => item.id === nodeId)
  if (node === undefined) return null
  const style = styles.find((item) => item.id === node.styleId)
  return style === undefined ? null : { node, style }
}

/**
 * 两端一起解析；任一端的节点或样式寻不到时整条算挂不上。
 * @param edge 连线实例
 * @param nodes 全部节点
 * @param styles 全部节点样式（文档 ∪ 预置库）
 */
function routedEnds(
  edge: Twin2dEdge,
  nodes: readonly Twin2dNode[],
  styles: readonly Twin2dNodeStyle[],
): {
  ends: readonly [Twin2dEdgeEnd, Twin2dEdgeEnd]
  boxes: readonly [Box, Box]
} | null {
  const from = pairOf(edge.from.nodeId, nodes, styles)
  const to = pairOf(edge.to.nodeId, nodes, styles)
  if (from === null || to === null) return null
  const fromBox = worldBoxOf(from)
  const toBox = worldBoxOf(to)
  return {
    ends: [
      resolveEdgeEnd(edge.from, from.node, from.style, toBox),
      resolveEdgeEnd(edge.to, to.node, to.style, fromBox),
    ],
    boxes: [fromBox, toBox],
  }
}

/**
 * 供把手使用的两端落点与方向。
 * @param edge 连线实例
 * @param nodes 全部节点
 * @param styles 全部节点样式
 */
export function edgeEnds(
  edge: Twin2dEdge,
  nodes: readonly Twin2dNode[],
  styles: readonly Twin2dNodeStyle[],
): readonly [Twin2dEdgeEnd, Twin2dEdgeEnd] | null {
  return routedEnds(edge, nodes, styles)?.ends ?? null
}

/**
 * 走线档位：连线上的 auto 跟随样式，样式还是 auto 就收底到正交。
 * @param edge 连线实例
 * @param style 连线样式
 */
function routeOf(edge: Twin2dEdge, style: Twin2dEdgeStyle): Twin2dRouteKind {
  if (edge.route !== 'auto') return edge.route
  return style.route === 'auto' ? FALLBACK_ROUTE : style.route
}

/**
 * 计算连线在画布上的完整折线点序列。
 * @param edge 连线实例
 * @param nodes 全部节点列表
 * @param nodeStyles 全部节点样式列表
 * @param edgeStyles 全部连线样式列表
 */
export function edgePolyline(
  edge: Twin2dEdge,
  nodes: readonly Twin2dNode[],
  nodeStyles: readonly Twin2dNodeStyle[],
  edgeStyles: readonly Twin2dEdgeStyle[],
): readonly Pt[] {
  const routing = routedEnds(edge, nodes, nodeStyles)
  const style = edgeStyles.find((item) => item.id === edge.styleId)
  if (routing === null || style === undefined) return []
  const { ends, boxes } = routing
  return edgePath({
    start: ends[0].point,
    end: ends[1].point,
    startSide: ends[0].side,
    endSide: ends[1].side,
    endpointBoxes: boxes,
    waypoints: edge.waypoints,
    route: routeOf(edge, style),
    radius: style.cornerRadius,
    labelAt: edge.labelAt,
    reversed: NOT_REVERSED,
  }).points
}

/**
 * 一段上离查询点最近的那一处；`k` 是段内比例。
 * @param a 段起点
 * @param b 段终点
 * @param at 查询点
 */
function projectOnSegment(a: Pt, b: Pt, at: Pt): { point: Pt; k: number } {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const span = dx * dx + dy * dy
  const raw = span === 0 ? 0 : ((at.x - a.x) * dx + (at.y - a.y) * dy) / span
  const k = clamp(raw, 0, 1)
  return { point: { x: a.x + dx * k, y: a.y + dy * k }, k }
}

/**
 * 计算折线上距离查询点最近的位置信息。
 * @param points 折线点序列
 * @param at 查询点坐标
 */
export function projectOnPolyline(
  points: readonly Pt[],
  at: Pt,
): Twin2dPolylineHit | null {
  const total = polylineLength(points)
  let best: Twin2dPolylineHit | null = null
  let walked = 0
  for (let index = 0; index + 1 < points.length; index += 1) {
    const a = points[index]
    const b = points[index + 1]
    if (a === undefined || b === undefined) continue
    const span = Math.hypot(b.x - a.x, b.y - a.y)
    const hit = projectOnSegment(a, b, at)
    const distance = Math.hypot(at.x - hit.point.x, at.y - hit.point.y)
    if (best === null || distance < best.distance) {
      const along = walked + span * hit.k
      best = {
        index,
        point: hit.point,
        distance,
        at: total === 0 ? 0 : along / total,
      }
    }
    walked += span
  }
  return best
}

/**
 * 将拐点插入序号限制在有效范围 [0, count] 内。
 * @param index 目标插入位置
 * @param count 现有拐点数
 */
function insertIndexOf(index: number, count: number): number {
  return clamp(Math.round(index), 0, count)
}

/**
 * 插一个拐点；落点先吸网格。
 * @param waypoints 现有拐点
 * @param index 插到第几个
 * @param at 落点（设计坐标）
 * @param options 吸附配置
 */
export function insertWaypoint(
  waypoints: readonly Twin2dWaypoint[],
  index: number,
  at: Pt,
  options: Twin2dSnapOptions,
): Twin2dWaypoint[] {
  const kept = [...waypoints]
  kept.splice(insertIndexOf(index, waypoints.length), 0, snapPoint(at, options))
  return kept
}

/**
 * 在折线最近分段中按吸附规则插入新拐点。
 * @param waypoints 现有拐点列表
 * @param points 完整折线点序列
 * @param at 插入点设计坐标
 * @param options 吸附配置
 */
export function insertWaypointOnPath(
  waypoints: readonly Twin2dWaypoint[],
  points: readonly Pt[],
  at: Pt,
  options: Twin2dSnapOptions,
): Twin2dWaypoint[] {
  const hit = projectOnPolyline(points, at)
  const index = hit === null ? waypoints.length : hit.index
  return insertWaypoint(waypoints, index, at, options)
}

/**
 * 删掉第 `index` 个拐点；越界即原样返回一份拷贝。
 * @param waypoints 现有拐点
 * @param index 第几个
 */
export function removeWaypoint(
  waypoints: readonly Twin2dWaypoint[],
  index: number,
): Twin2dWaypoint[] {
  return waypoints.filter((_item, order) => order !== index)
}

/**
 * 把第 `index` 个拐点挪到新落点；落点先吸网格。
 * @param waypoints 现有拐点
 * @param index 第几个
 * @param to 新落点（设计坐标）
 * @param options 吸附配置
 */
export function moveWaypoint(
  waypoints: readonly Twin2dWaypoint[],
  index: number,
  to: Pt,
  options: Twin2dSnapOptions,
): Twin2dWaypoint[] {
  return waypoints.map((item, order) =>
    order === index ? snapPoint(to, options) : item,
  )
}

/**
 * 判断查询点是否落在节点命中范围内。
 * @param pair 节点与样式配对
 * @param at 查询点设计坐标
 * @param slack 命中边界外扩余量
 */
function coversPoint(pair: NodePair, at: Pt, slack: number): boolean {
  const box = centerBoxOf(pair.node, pair.style.size)
  const local = invertNodeTransform(at, pair.node, pair.style.size)
  return (
    Math.abs(local.x - box.x) <= box.w / 2 + slack &&
    Math.abs(local.y - box.y) <= box.h / 2 + slack
  )
}

/**
 * 离落点最近的端口；一个都够不着时空串。
 * @param pair 节点与它的样式
 * @param at 落点（设计坐标）
 * @param threshold 吸端口的半径（设计像素）
 */
function nearestPortId(pair: NodePair, at: Pt, threshold: number): string {
  let best = ''
  let gap = Number.POSITIVE_INFINITY
  for (const port of portsOf(pair)) {
    const pos = portWorldPos(pair.node, pair.style, port.id)
    if (pos === null) continue
    const away = Math.hypot(at.x - pos.x, at.y - pos.y)
    if (away < gap) {
      best = port.id
      gap = away
    }
  }
  return gap <= threshold ? best : ''
}

/**
 * 用盒心到落点的射线反推曲线轮廓上的周长参数。
 * @param box 未变换的节点盒
 * @param style 节点样式
 * @param local 未变换的落点
 */
function outlineT(box: Box, style: Twin2dNodeStyle, local: Pt): number {
  const d = { x: local.x - box.x, y: local.y - box.y }
  const radial = Math.max(
    Math.abs(d.x) / (box.w / 2),
    Math.abs(d.y) / (box.h / 2),
  )
  const outer =
    style.outline.kind === 'rect' || radial === 0
      ? local
      : { x: box.x + d.x / radial, y: box.y + d.y / radial }
  return projectToPerimT(box, outer)
}

/**
 * 从真实的设备轮廓起线，已有的命名端口优先。
 * @param node 节点实例
 * @param style 节点样式
 * @param at 指针的设计坐标
 * @param threshold 可命中的轮廓距离
 */
export function grabOutline(
  node: Twin2dNode,
  style: Twin2dNodeStyle,
  at: Pt,
  threshold: number,
): Twin2dEndpoint | null {
  const box = centerBoxOf(node, style.size)
  const local = invertNodeTransform(at, node, style.size)
  const t = outlineT(box, style, local)
  const { point } = twin2dOutlinePoint(
    box,
    style.outline,
    perimeterPoint(box, t),
  )
  const band = Math.min(threshold, box.w / 4, box.h / 4)
  if (Math.hypot(local.x - point.x, local.y - point.y) > band) return null
  const portId = nearestPortId({ node, style }, at, threshold)
  return {
    nodeId: node.id,
    portId,
    t: portId === '' ? Math.round(t * PERIM_T_SCALE) / PERIM_T_SCALE : null,
  }
}

/**
 * 落在这个节点上的那个端点：够得着端口就钉端口，否则钉周长参数。
 * @param pair 节点与它的样式
 * @param at 落点（设计坐标）
 * @param threshold 吸端口的半径（设计像素）
 */
function endpointOn(pair: NodePair, at: Pt, threshold: number): Twin2dEndpoint {
  const portId = nearestPortId(pair, at, threshold)
  if (portId !== '') return { nodeId: pair.node.id, portId, t: null }
  const local = invertNodeTransform(at, pair.node, pair.style.size)
  const t = outlineT(centerBoxOf(pair.node, pair.style.size), pair.style, local)
  const rounded = Math.round(t * PERIM_T_SCALE) / PERIM_T_SCALE
  return { nodeId: pair.node.id, portId: '', t: rounded }
}

/**
 * 计算拖拽端点释放时命中的节点端口或轮廓参数。
 * @param nodes 全部节点列表
 * @param styles 全部节点样式列表
 * @param at 释放点设计坐标
 * @param threshold 吸附半径与命中外扩余量
 */
export function dropEndpoint(
  nodes: readonly Twin2dNode[],
  styles: readonly Twin2dNodeStyle[],
  at: Pt,
  threshold: number,
): Twin2dEndpoint | null {
  const map = new Map(styles.map((style) => [style.id, style]))
  const pairs: NodePair[] = []
  for (const node of nodes) {
    const style = map.get(node.styleId)
    if (style !== undefined) pairs.push({ node, style })
  }
  const hit = pairs.reverse().find((pair) => coversPoint(pair, at, threshold))
  return hit === undefined ? null : endpointOn(hit, at, threshold)
}
