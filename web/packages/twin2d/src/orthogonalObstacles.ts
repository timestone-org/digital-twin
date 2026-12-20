/** @fileoverview 调整正交连线路径以避开两端设备外接盒。 */
import { sideNormal } from './geometry'
import type { Box, Pt } from './geometry'
import type { Twin2dSide } from './kinds'

const CLEARANCE = 8 // 设备与绕行段之间的默认留白

/** 正交连线端点及其所属设备盒信息。 */
export interface OrthogonalEnd {
  point: Pt
  side: Twin2dSide
  box: Box
}

/** 轴对齐矩形边界。 */
interface Bounds {
  left: number
  right: number
  top: number
  bottom: number
}

/**
 * 将中心尺寸盒转换为外扩后的四边边界。
 * @param box 设备外接盒
 * @param gap 四周额外留白距离
 */
function bounds(box: Box, gap = 0): Bounds {
  return {
    left: box.x - box.w / 2 - gap,
    right: box.x + box.w / 2 + gap,
    top: box.y - box.h / 2 - gap,
    bottom: box.y + box.h / 2 + gap,
  }
}

/**
 * 判断点是否严格位于边界内部。
 * @param p 待检测点
 * @param b 边界矩形
 */
function inside(p: Pt, b: Bounds): boolean {
  return p.x > b.left && p.x < b.right && p.y > b.top && p.y < b.bottom
}

/**
 * 判断正交线段是否穿过边界矩形内部。
 * @param a 线段起点
 * @param b 线段终点
 * @param box 边界矩形
 */
function crosses(a: Pt, b: Pt, box: Bounds): boolean {
  if (a.x === b.x)
    return (
      a.x > box.left &&
      a.x < box.right &&
      Math.min(a.y, b.y) < box.bottom &&
      Math.max(a.y, b.y) > box.top
    )
  return (
    a.y > box.top &&
    a.y < box.bottom &&
    Math.min(a.x, b.x) < box.right &&
    Math.max(a.x, b.x) > box.left
  )
}

/**
 * 判断首段是否沿端口声明方向离开。
 * @param end 连线端点信息
 * @param next 相邻路径点
 */
function leaves(end: OrthogonalEnd, next: Pt): boolean {
  const { point, side } = end
  const normal = sideNormal(side)
  const x = next.x - point.x
  const y = next.y - point.y
  return normal.x === 0
    ? x === 0 && y * normal.y > 0
    : y === 0 && x * normal.x > 0
}

/**
 * 判断现有路径及其圆角是否可安全避开两端设备。
 * @param points 原有折线顶点列表
 * @param start 起点端点信息
 * @param end 终点端点信息
 * @param radius 目标圆角半径
 */
function canKeep(
  points: readonly Pt[],
  start: OrthogonalEnd,
  end: OrthogonalEnd,
  radius: number,
): boolean {
  const first = points[1]
  const last = points.at(-2)
  if (
    first === undefined ||
    last === undefined ||
    !leaves(start, first) ||
    !leaves(end, last)
  )
    return false
  const source = bounds(start.box)
  const target = bounds(end.box)
  const safeSource = bounds(start.box, radius)
  const safeTarget = bounds(end.box, radius)
  return points.every((point, index) => {
    const prev = points[index - 1]
    if (prev === undefined) return true
    if (prev.x !== point.x && prev.y !== point.y) return false
    if (index > 1 && crosses(prev, point, source)) return false
    if (index < points.length - 1 && crosses(prev, point, target)) return false
    return (
      index === points.length - 1 ||
      (!inside(point, safeSource) && !inside(point, safeTarget))
    )
  })
}

/**
 * 计算端口沿出线方向延伸至设备盒外后的引出点。
 * @param end 连线端点信息
 * @param gap 延伸留白距离
 */
function lead(end: OrthogonalEnd, gap: number): Pt {
  const { point, side, box } = end
  const b = bounds(box, gap)
  switch (side) {
    case 'left':
      return { x: Math.min(b.left, point.x - gap), y: point.y }
    case 'right':
      return { x: Math.max(b.right, point.x + gap), y: point.y }
    case 'top':
      return { x: point.x, y: Math.min(b.top, point.y - gap) }
    case 'bottom':
      return { x: point.x, y: Math.max(b.bottom, point.y + gap) }
  }
}

/**
 * 生成绕行候选点集合。
 * @param leads 两端引出点
 * @param obstacles 障碍边界集合
 */
function gridPoints(
  leads: readonly [Pt, Pt],
  obstacles: readonly Bounds[],
): Set<Pt> {
  const [start, end] = leads
  const xs = new Set([
    start.x,
    end.x,
    ...obstacles.flatMap((box) => [box.left, box.right]),
  ])
  const ys = new Set([
    start.y,
    end.y,
    ...obstacles.flatMap((box) => [box.top, box.bottom]),
  ])
  const points = new Set<Pt>(leads)
  for (const x of xs) {
    for (const y of ys) {
      const point = { x, y }
      if (samePoint(start, point) || samePoint(end, point)) continue
      if (!obstacles.some((box) => inside(point, box))) points.add(point)
    }
  }
  return points
}

/**
 * 判断两点坐标是否完全重合。
 * @param a 第一个点
 * @param b 第二个点
 */
function samePoint(a: Pt, b: Pt): boolean {
  return a.x === b.x && a.y === b.y
}

/**
 * 在两引出点间求解避开障碍的最短可行正交路径。
 * @param start 起点引出点
 * @param end 终点引出点
 * @param obstacles 障碍边界集合
 * @param sides 两端端口出线方向
 */
function shortestPath(
  start: Pt,
  end: Pt,
  obstacles: readonly Bounds[],
  sides: readonly [Twin2dSide, Twin2dSide],
): Pt[] | null {
  if (obstacles.some((box) => inside(start, box) || inside(end, box)))
    return null
  if (samePoint(start, end)) return [start]
  const leads: readonly [Pt, Pt] = [start, end]
  const pending = gridPoints(leads, obstacles)
  const distances = new Map<Pt, number>([[start, 0]])
  const previous = new Map<Pt, Pt>()
  const search = { pending, obstacles, distances, previous, leads, sides }
  while (pending.size > 0) {
    const closest = nearestUnvisited(search)
    if (closest === null) return null
    if (closest.point === end) return pathTo(end, previous)
    pending.delete(closest.point)
    relaxNeighbors(closest.point, closest.distance, search)
  }
  return null
}

/**
 * 从待访问点中选取当前代价最小的点。
 * @param search 寻路状态上下文
 */
function nearestUnvisited(
  search: Search,
): { point: Pt; distance: number } | null {
  let point: Pt | null = null
  let distance = Infinity
  for (const candidate of search.pending) {
    const cost = search.distances.get(candidate) ?? Infinity
    if (cost >= distance) continue
    point = candidate
    distance = cost
  }
  return point === null ? null : { point, distance }
}

/**
 * 按前驱关系还原完整路径顶点序列。
 * @param end 终点
 * @param previous 顶点前驱映射
 */
function pathTo(end: Pt, previous: ReadonlyMap<Pt, Pt>): Pt[] {
  const points = [end]
  for (let at = previous.get(end); at !== undefined; at = previous.get(at))
    points.push(at)
  return points.reverse()
}

/** 正交路径搜索状态。 */
interface Search {
  pending: ReadonlySet<Pt>
  obstacles: readonly Bounds[]
  distances: Map<Pt, number>
  previous: Map<Pt, Pt>
  sides: readonly [Twin2dSide, Twin2dSide]
  leads: readonly [Pt, Pt]
}

/**
 * 判断移动方向是否与端口出线方向相反。
 * @param side 端口出线方向
 * @param from 起始点
 * @param to 目标点
 */
function reverses(side: Twin2dSide, from: Pt, to: Pt): boolean {
  const normal = sideNormal(side)
  return (to.x - from.x) * normal.x + (to.y - from.y) * normal.y < 0
}

/**
 * 判断相邻移动是否满足正交性与端点出线约束。
 * @param at 当前点
 * @param next 候选下一节点
 * @param search 寻路状态上下文
 */
function followsLead(at: Pt, next: Pt, search: Search): boolean {
  const [start, end] = search.leads
  return (
    (at.x === next.x || at.y === next.y) &&
    (at !== start || !reverses(search.sides[0], at, next)) &&
    (next !== end || !reverses(search.sides[1], next, at))
  )
}

/**
 * 更新当前点可达邻居的最短距离与前驱。
 * @param at 当前点
 * @param distance 当前点已知最短距离
 * @param search 寻路状态上下文
 */
function relaxNeighbors(at: Pt, distance: number, search: Search): void {
  for (const next of search.pending) {
    if (!followsLead(at, next, search)) continue
    const cost = distance + Math.abs(next.x - at.x) + Math.abs(next.y - at.y)
    if (cost >= (search.distances.get(next) ?? Infinity)) continue
    if (search.obstacles.some((box) => crosses(at, next, box))) continue
    search.distances.set(next, cost)
    search.previous.set(next, at)
  }
}

/**
 * 移除折线中同向共线的冗余点。
 * @param points 原始路径点序列
 */
function turns(points: readonly Pt[]): Pt[] {
  return points.filter((point, index) => {
    const a = points[index - 1]
    const b = points[index + 1]
    if (a === undefined || b === undefined) return true
    if (a.x === point.x && point.x === b.x)
      return (point.y - a.y) * (b.y - point.y) < 0
    if (a.y === point.y && point.y === b.y)
      return (point.x - a.x) * (b.x - point.x) < 0
    return true
  })
}

/**
 * 按指定留白尝试计算绕开两端设备盒的完整路径。
 * @param start 起点端点信息
 * @param end 终点端点信息
 * @param gap 绕行留白距离
 */
function around(
  start: OrthogonalEnd,
  end: OrthogonalEnd,
  gap: number,
): Pt[] | null {
  const s = lead(start, gap)
  const t = lead(end, gap)
  if (
    crosses(start.point, s, bounds(end.box)) ||
    crosses(end.point, t, bounds(start.box))
  )
    return null
  const middle = shortestPath(
    s,
    t,
    [bounds(start.box, gap), bounds(end.box, gap)],
    [start.side, end.side],
  )
  return middle === null ? null : turns([start.point, ...middle, end.point])
}

/**
 * 保持两端出线方向并返回避开接线设备的折线路径与圆角半径。
 * @param points 原始路径点序列
 * @param start 起点端点信息
 * @param end 终点端点信息
 * @param radius 期望圆角半径
 */
export function avoidEndpointBoxes(
  points: Pt[],
  start: OrthogonalEnd,
  end: OrthogonalEnd,
  radius: number,
): { points: Pt[]; radius: number } {
  if (canKeep(points, start, end, radius)) return { points, radius }
  for (const gap of [CLEARANCE, 1, 0.1]) {
    const path = around(start, end, gap)
    if (path !== null) return { points: path, radius: Math.min(radius, gap) }
  }
  const s = lead(start, CLEARANCE)
  const t = lead(end, CLEARANCE)
  return {
    points: [start.point, s, { x: t.x, y: s.y }, t, end.point],
    radius: 0,
  }
}
