/**
 * @fileoverview 2D 孪生连线路由与 SVG 路径生成工具，支持圆角折线、直线、贝塞尔曲线与正交避障。
 */
import { pointAlong, sideNormal } from './geometry'
import type { Box, Pt } from './geometry'
import type { Twin2dRouteKind, Twin2dSide } from './kinds'
import { avoidEndpointBoxes } from './orthogonalObstacles'
import { finiteOr } from './sanitize'

const COORD_DIGITS = 1 // 路径坐标保留小数位数
const MIN_CORNER_RADIUS = 0.5 // 圆角生效最小半径
const MAX_CORNER_DOT = 0.999 // 近共线折角点积阈值
const STRAIGHT_GAP = 0.5 // 直连合并间距阈值
const BEZIER_MIN_OFFSET = 40 // 贝塞尔控制点最小外推距离
const BEZIER_OFFSET_RATIO = 0.4 // 贝塞尔控制点外推比例

/**
 * 格式化路径坐标值并去除尾随零。
 * @param v 原始坐标值
 */
function fmt(v: number): string {
  return String(Number(finiteOr(v, 0).toFixed(COORD_DIGITS)))
}

/** 折线相邻两点构成的线段。 */
interface Seg {
  a: Pt
  b: Pt
}

/**
 * 将折线点序列拆分为相邻线段列表。
 * @param pts 折线点序列
 */
function segmentsOf(pts: readonly Pt[]): Seg[] {
  const segs: Seg[] = []
  let prev: Pt | null = null
  for (const cur of pts) {
    if (prev !== null) segs.push({ a: prev, b: cur })
    prev = cur
  }
  return segs
}

/**
 * 生成单个内点处的 SVG 圆角或直角绘制命令。
 * @param prev 前一顶点
 * @param cur 当前拐点
 * @param next 下一顶点
 * @param radius 最大拐角半径
 */
function cornerCommands(prev: Pt, cur: Pt, next: Pt, radius: number): string {
  const sharp = `L${fmt(cur.x)},${fmt(cur.y)}`
  const lenIn = Math.hypot(cur.x - prev.x, cur.y - prev.y)
  const lenOut = Math.hypot(next.x - cur.x, next.y - cur.y)
  const rr = Math.min(radius, lenIn / 2, lenOut / 2)
  if (rr < MIN_CORNER_RADIUS) return sharp
  const inX = (cur.x - prev.x) / lenIn
  const inY = (cur.y - prev.y) / lenIn
  const outX = (next.x - cur.x) / lenOut
  const outY = (next.y - cur.y) / lenOut
  if (inX * outX + inY * outY > MAX_CORNER_DOT) return sharp
  const ax = fmt(cur.x - inX * rr)
  const ay = fmt(cur.y - inY * rr)
  const bx = fmt(cur.x + outX * rr)
  const by = fmt(cur.y + outY * rr)
  const sweep = inX * outY - inY * outX > 0 ? 1 : 0
  return `L${ax},${ay} A${fmt(rr)},${fmt(rr)} 0 0 ${sweep} ${bx},${by}`
}

/**
 * 将折线点序列转换为带圆角的 SVG path 字符串。
 * @param pts 折线点序列
 * @param radius 最大拐角半径
 */
export function roundCorners(pts: readonly Pt[], radius: number): string {
  const first = pts[0]
  if (first === undefined || pts.length < 2) return ''
  const out = [`M${fmt(first.x)},${fmt(first.y)}`]
  let prev: Seg | null = null
  let end = first
  for (const seg of segmentsOf(pts)) {
    if (prev !== null) out.push(cornerCommands(prev.a, seg.a, seg.b, radius))
    prev = seg
    end = seg.b
  }
  out.push(`L${fmt(end.x)},${fmt(end.y)}`)
  return out.join(' ')
}

/**
 * 判断出线方向是否为水平边。
 * @param side 节点边缘方向
 */
function isHorizontal(side: Twin2dSide): boolean {
  return side === 'left' || side === 'right'
}

/**
 * 根据两端位置与出线方向生成正交路由折点序列。
 * @param s 起点坐标
 * @param e 终点坐标
 * @param sSide 起点出线方向
 * @param tSide 终点出线方向
 */
export function orthogonalRoute(
  s: Pt,
  e: Pt,
  sSide: Twin2dSide,
  tSide: Twin2dSide,
): Pt[] {
  const dx = Math.abs(s.x - e.x)
  const dy = Math.abs(s.y - e.y)
  if (dx < STRAIGHT_GAP || dy < STRAIGHT_GAP) return [s, e]
  const sH = isHorizontal(sSide)
  const tH = isHorizontal(tSide)
  if (sH && tH) {
    const midX = (s.x + e.x) / 2
    return [s, { x: midX, y: s.y }, { x: midX, y: e.y }, e]
  }
  if (!sH && !tH) {
    const midY = (s.y + e.y) / 2
    return [s, { x: s.x, y: midY }, { x: e.x, y: midY }, e]
  }
  if (sH) return [s, { x: e.x, y: s.y }, e]
  return [s, { x: s.x, y: e.y }, e]
}

/** 连线路径计算输入参数。 */
export interface EdgePathInput {
  start: Pt
  end: Pt
  startSide: Twin2dSide
  endSide: Twin2dSide
  endpointBoxes?: readonly [Box, Box]
  /** 自定义折线拐点，非空时优先于走线类型。 */
  waypoints: readonly Pt[]
  /** 路由走线类型。 */
  route: Twin2dRouteKind
  /** 最大拐角半径。 */
  radius: number
  /** 标签沿路径长度的归一化位置。 */
  labelAt: number
  /** 是否按反向流向生成路径。 */
  reversed: boolean
}

/** 连线路径计算结果。 */
export interface EdgePathResult {
  /** SVG path 的 d 属性字符串。 */
  path: string
  /** 标签锚点坐标。 */
  label: Pt
  /** 路径控制点或折线顶点序列。 */
  points: Pt[]
  /** 起点箭头朝向参考点。 */
  startFrom: Pt
  /** 终点箭头朝向参考点。 */
  endFrom: Pt
}

/**
 * 计算折线两端的箭头切向参考点。
 * @param points 折线点序列
 */
function polylineTangents(points: readonly Pt[]): {
  startFrom: Pt
  endFrom: Pt
} {
  const first = points[0] ?? { x: 0, y: 0 }
  const last = points[points.length - 1] ?? first
  return {
    startFrom: points[1] ?? last,
    endFrom: points[points.length - 2] ?? first,
  }
}

/** 根据渲染方向调整后的端点与拐点集合。 */
interface OrientedEnds {
  start: Pt
  end: Pt
  startSide: Twin2dSide
  endSide: Twin2dSide
  waypoints: readonly Pt[]
}

/**
 * 按反向标志统一调整端点、方向与拐点顺序。
 * @param input 原始连线路径参数
 */
function orientEnds(input: EdgePathInput): OrientedEnds {
  if (!input.reversed) {
    return {
      start: input.start,
      end: input.end,
      startSide: input.startSide,
      endSide: input.endSide,
      waypoints: input.waypoints,
    }
  }
  return {
    start: input.end,
    end: input.start,
    startSide: input.endSide,
    endSide: input.startSide,
    waypoints: [...input.waypoints].reverse(),
  }
}

/**
 * 将折线点序列组装为连线路径结果。
 * @param points 折线点序列
 * @param radius 最大拐角半径
 * @param labelAt 标签归一化位置
 */
function polylineResult(
  points: Pt[],
  radius: number,
  labelAt: number,
): EdgePathResult {
  return {
    path: roundCorners(points, radius),
    label: pointAlong(points, labelAt),
    points,
    ...polylineTangents(points),
  }
}

/**
 * 生成三次贝塞尔曲线连线路径结果。
 * @param ends 调整方向后的端点信息
 * @param labelAt 标签归一化位置
 */
function bezierPath(ends: OrientedEnds, labelAt: number): EdgePathResult {
  const { start: s, end: e } = ends
  const chord = Math.hypot(e.x - s.x, e.y - s.y)
  const off = Math.max(BEZIER_MIN_OFFSET, chord * BEZIER_OFFSET_RATIO)
  const ds = sideNormal(ends.startSide)
  const de = sideNormal(ends.endSide)
  const c1 = { x: s.x + ds.x * off, y: s.y + ds.y * off }
  const c2 = { x: e.x + de.x * off, y: e.y + de.y * off }
  const curve = `C${fmt(c1.x)},${fmt(c1.y)} ${fmt(c2.x)},${fmt(c2.y)}`
  return {
    path: `M${fmt(s.x)},${fmt(s.y)} ${curve} ${fmt(e.x)},${fmt(e.y)}`,
    label: pointAlong([s, e], labelAt),
    points: [s, c2, e],
    startFrom: c1,
    endFrom: c2,
  }
}

/**
 * 计算连线的 SVG 路径、标签锚点、点序列与箭头参考点。
 * @param input 连线路径计算参数
 */
export function edgePath(input: EdgePathInput): EdgePathResult {
  const ends = orientEnds(input)
  const { radius, labelAt } = input
  if (ends.waypoints.length > 0) {
    const points = [ends.start, ...ends.waypoints, ends.end]
    return polylineResult(points, radius, labelAt)
  }
  if (input.route === 'straight') {
    const points = [ends.start, ends.end]
    const tail = `L${fmt(ends.end.x)},${fmt(ends.end.y)}`
    return {
      path: `M${fmt(ends.start.x)},${fmt(ends.start.y)} ${tail}`,
      label: pointAlong(points, labelAt),
      points,
      ...polylineTangents(points),
    }
  }
  if (input.route === 'bezier') return bezierPath(ends, labelAt)
  const boxes = input.endpointBoxes
  if (boxes !== undefined) {
    const { start, end, startSide, endSide } = input
    const routed = avoidEndpointBoxes(
      orthogonalRoute(start, end, startSide, endSide),
      { point: start, side: startSide, box: boxes[0] },
      { point: end, side: endSide, box: boxes[1] },
      radius,
    )
    return polylineResult(
      input.reversed ? routed.points.reverse() : routed.points,
      routed.radius,
      labelAt,
    )
  }
  const { start, end, startSide, endSide } = ends
  const points = orthogonalRoute(start, end, startSide, endSide)
  return polylineResult(points, radius, labelAt)
}
