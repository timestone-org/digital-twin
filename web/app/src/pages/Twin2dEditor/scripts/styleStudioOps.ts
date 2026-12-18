/**
 * @fileoverview 节点样式工作台的纯几何与直操算子：轮廓 SVG 路径、引脚落点与沿轮廓
 * 拖拽、模式感知的图元拖拽/缩放/吸附，以及图元摘要文案。
 *
 * ⚠ 轮廓与周长换算一律转手给 `@dt/twin2d` 的几何真源（`perimeterPoint` /
 *   `projectToPerimT` / `twin2dOutlinePoint` / `resolveSide`），不在这里重写一份公式。
 * ⚠ `flow` 摆位的子图元拖拽一律原样返回，不擅自改成 `abs` 破坏预置流式布局；
 *   转换必须由用户显式触发 `convertPrimToAbs`。
 */
import {
  clamp,
  perimTToSide,
  perimeterPoint,
  projectToPerimT,
  resolveSide,
  twin2dOutlinePoint,
  wrap01,
} from '@dt/twin2d'
import type {
  Box,
  Pt,
  Twin2dAnchor9,
  Twin2dInset,
  Twin2dLen,
  Twin2dNodeSize,
  Twin2dNodeStyle,
  Twin2dOutline,
  Twin2dPort,
  Twin2dPrim,
  Twin2dPrimKind,
  Twin2dSide,
} from '@dt/twin2d'
import type { ResizablePane } from '@dt/ui'

import { freshTwin2dId } from './nodeOps'
import type { Twin2dPrimSeed } from './primOps'
import { TWIN_2D_PRIM_SEEDS, primDisplaySummary } from './primTreeRows'
import type { Twin2dGuideLine } from './snapping'

export { primDisplaySummary }

/** 样式工作台三栏配置：左侧结构、中央直操画布、右侧上下文属性。 */
export const TWIN_2D_STYLE_STUDIO_PANES: readonly ResizablePane[] = [
  { id: 'structure', label: '结构', size: 23, minSize: 244, maxSize: 420 },
  { id: 'canvas', label: '样式画布', size: 50, minSize: 360 },
  { id: 'inspector', label: '属性', size: 27, minSize: 270, maxSize: 480 },
]

/** 节点盒与图元支持的三向缩放手柄。 */
export type Twin2dStudioResizeHandle = 'e' | 's' | 'se'

/** 样式工作台画布工具模式。 */
export type Twin2dStudioTool = 'select' | 'add-port' | 'pick-vec'

/** 样式工作台右侧上下文检查器的聚焦目标。 */
export type Twin2dStudioTarget =
  | { kind: 'root' }
  | { kind: 'prim'; id: string }
  | { kind: 'port'; id: string }
  | { kind: 'slot'; key: string }
  | { kind: 'variant'; id: string }

/** 图元在父级本地坐标系里的可视矩形。 */
export interface Twin2dLocalRect {
  x: number
  y: number
  w: number
  h: number
}

/** 工作台画布上的一枚可拖拽引脚手柄。 */
export interface Twin2dStylePortHandle {
  port: Twin2dPort
  at: Pt
  side: Twin2dSide
}

/** 一次图元拖拽的结果：新图元与本帧命中的吸附参考线。 */
export interface Twin2dPrimDragResult {
  prim: Twin2dPrim
  guides: readonly Twin2dGuideLine[]
}

/** 吸附磁力阈值（设计像素）。 */
const SNAP_PX = 4
/** 尺寸拖动步进（设计像素）。 */
const SIZE_SNAP_PX = 4
/** 图元最小边长（设计像素）。 */
const MIN_PRIM_PX = 4
/** 节点样式最小边长（设计像素）。 */
const MIN_NODE_PX = 8
/** 周长磁吸阈值（归一周长）。 */
const PERIM_SNAP_EPS = 0.02
/** 盒内坐标磁吸阈值（0..1）。 */
const XY_SNAP_EPS = 0.03
/** 百分比基数。 */
const PERCENT = 100
/** 周长四边中点与四角磁吸点。 */
const PERIM_LANDMARKS: readonly number[] = [
  0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875,
]
/** 盒内归一坐标磁吸刻度。 */
const XY_LANDMARKS: readonly number[] = [0, 0.25, 0.5, 0.75, 1]
/** 九宫锚点在节点盒上的快捷定位点（0..1 归一坐标）。 */
export const STUDIO_ANCHOR_SPOTS: readonly {
  anchor: Twin2dAnchor9
  label: string
  rx: number
  ry: number
}[] = [
  { anchor: 'tl', label: '左上', rx: 0, ry: 0 },
  { anchor: 't', label: '上', rx: 0.5, ry: 0 },
  { anchor: 'tr', label: '右上', rx: 1, ry: 0 },
  { anchor: 'l', label: '左', rx: 0, ry: 0.5 },
  { anchor: 'c', label: '居中', rx: 0.5, ry: 0.5 },
  { anchor: 'r', label: '右', rx: 1, ry: 0.5 },
  { anchor: 'bl', label: '左下', rx: 0, ry: 1 },
  { anchor: 'b', label: '下', rx: 0.5, ry: 1 },
  { anchor: 'br', label: '右下', rx: 1, ry: 1 },
]

/** 节点本地中心盒。 */
function localBoxOf(size: Twin2dNodeSize): Box {
  const w = Math.max(1, size.w)
  const h = Math.max(1, size.h)
  return { x: w / 2, y: h / 2, w, h }
}

/** 保留三位小数。 */
function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

/** 保留两位小数。 */
function round2(value: number): number {
  return Math.round(value * 100) / 100
}

/**
 * 把周长参数磁吸到四边中点或四角。
 * @param raw 原始周长参数
 */
export function snapPerimT(raw: number): number {
  const wrapped = wrap01(raw)
  for (const mark of PERIM_LANDMARKS) {
    const dist = Math.min(
      Math.abs(wrapped - mark),
      Math.abs(wrapped - mark - 1),
      Math.abs(wrapped - mark + 1),
    )
    if (dist <= PERIM_SNAP_EPS) return mark
  }
  return round3(wrapped)
}

/**
 * 把 0..1 归一坐标磁吸到常用刻度。
 * @param raw 原始归一值
 */
function snapUnit(raw: number): number {
  const clamped = clamp(raw, 0, 1)
  for (const mark of XY_LANDMARKS) {
    if (Math.abs(clamped - mark) <= XY_SNAP_EPS) return mark
  }
  return round2(clamped)
}

/**
 * 生成节点连接轮廓在本地坐标系 `[0..w, 0..h]` 内的 SVG path。
 * @param size 节点尺寸
 * @param outline 连接轮廓声明
 */
export function styleOutlineSvgPath(
  size: Twin2dNodeSize,
  outline: Twin2dOutline,
): string {
  const w = Math.max(1, size.w)
  const h = Math.max(1, size.h)
  if (outline.kind === 'ellipse') {
    const rx = w / 2
    const ry = h / 2
    return `M ${rx} 0 A ${rx} ${ry} 0 1 1 ${rx} ${h} A ${rx} ${ry} 0 1 1 ${rx} 0 Z`
  }
  const maxR = Math.min(w, h) / 2
  const r =
    outline.kind === 'rect'
      ? 0
      : outline.kind === 'capsule'
        ? maxR
        : clamp(outline.r, 0, maxR)
  if (r <= 0) return `M 0 0 H ${w} V ${h} H 0 Z`
  return (
    `M ${r} 0 H ${w - r} A ${r} ${r} 0 0 1 ${w} ${r} ` +
    `V ${h - r} A ${r} ${r} 0 0 1 ${w - r} ${h} ` +
    `H ${r} A ${r} ${r} 0 0 1 0 ${h - r} ` +
    `V ${r} A ${r} ${r} 0 0 1 ${r} 0 Z`
  )
}

/**
 * 计算一枚引脚在节点本地坐标系中的落点与解析后的出线方向。
 * @param size 节点尺寸
 * @param outline 连接轮廓声明
 * @param port 引脚配置
 */
export function stylePortHandle(
  size: Twin2dNodeSize,
  outline: Twin2dOutline,
  port: Twin2dPort,
): Twin2dStylePortHandle {
  const box = localBoxOf(size)
  const side = resolveSide(box, port.side, port.at)
  if (port.at.kind === 'xy') {
    return {
      port,
      side,
      at: {
        x: clamp(port.at.x, 0, 1) * box.w,
        y: clamp(port.at.y, 0, 1) * box.h,
      },
    }
  }
  const onRect = perimeterPoint(box, port.at.t)
  const hit = twin2dOutlinePoint(box, outline, onRect)
  return { port, side, at: hit.point }
}

/**
 * 拖动引脚到指定本地坐标，返回更新后的引脚。
 * @param size 节点尺寸
 * @param port 原引脚
 * @param local 指针所在的节点本地坐标
 * @param snap 是否启用磁吸
 */
export function dragStylePort(
  size: Twin2dNodeSize,
  port: Twin2dPort,
  local: Pt,
  snap: boolean,
): Twin2dPort {
  const box = localBoxOf(size)
  if (port.at.kind === 'xy') {
    const rawX = clamp(local.x / box.w, 0, 1)
    const rawY = clamp(local.y / box.h, 0, 1)
    const x = snap ? snapUnit(rawX) : round2(rawX)
    const y = snap ? snapUnit(rawY) : round2(rawY)
    if (x === port.at.x && y === port.at.y) return port
    return { ...port, at: { kind: 'xy', x, y } }
  }
  const raw = projectToPerimT(box, local)
  const t = snap ? snapPerimT(raw) : round3(raw)
  const oldSide = perimTToSide(port.at.t)
  const nextSide =
    port.side !== 'auto' && port.side === oldSide ? perimTToSide(t) : port.side
  if (t === port.at.t && nextSide === port.side) return port
  return { ...port, at: { kind: 'perim', t }, side: nextSide }
}

/**
 * 在轮廓指定坐标新建一枚引脚。
 * @param existing 当前样式已有引脚
 * @param size 节点尺寸
 * @param local 点击所在的节点本地坐标
 * @param snap 是否磁吸到关键刻度
 */
export function createPortAtOutline(
  existing: readonly Twin2dPort[],
  size: Twin2dNodeSize,
  local: Pt,
  snap: boolean,
): Twin2dPort {
  const box = localBoxOf(size)
  const raw = projectToPerimT(box, local)
  const t = snap ? snapPerimT(raw) : round3(raw)
  const taken = new Set(existing.map((item) => item.id))
  const id = freshTwin2dId('port', taken)
  return {
    id,
    name: '',
    at: { kind: 'perim', t },
    dir: 'both',
    side: perimTToSide(t),
    showName: false,
    marker: null,
  }
}

/**
 * 拖动节点外框手柄调整默认尺寸。
 * @param base 起手尺寸
 * @param handle 拖动的手柄
 * @param delta 设计位移
 * @param snap 是否按步进吸附
 */
export function resizeStyleNodeSize(
  base: Twin2dNodeSize,
  handle: Twin2dStudioResizeHandle,
  delta: Pt,
  snap: boolean,
): Twin2dNodeSize {
  const step = snap ? SIZE_SNAP_PX : 1
  const snapAxis = (value: number): number =>
    Math.max(MIN_NODE_PX, Math.round(value / step) * step)
  const w = handle === 's' ? base.w : snapAxis(base.w + delta.x)
  const h = handle === 'e' ? base.h : snapAxis(base.h + delta.y)
  return w === base.w && h === base.h ? base : { w, h }
}

/**
 * 在一轴上对边与中线做智能磁吸。
 * @param start 起点
 * @param span 长度
 * @param limit 父级该轴总长
 */
function snapAxis(
  start: number,
  span: number,
  limit: number,
): { offset: number; guideAt: number | null } {
  const targets: readonly [number, number][] = [
    [start + span / 2, limit / 2],
    [start, 0],
    [start + span, limit],
  ]
  for (const [edge, target] of targets) {
    const diff = target - edge
    if (Math.abs(diff) <= SNAP_PX) return { offset: diff, guideAt: target }
  }
  return { offset: 0, guideAt: null }
}

/**
 * 按位移调整一条长度（支持像素数与百分比串）。
 * @param value 原长度
 * @param deltaPx 设计像素位移
 * @param parentSpan 父级该轴总长
 */
function shiftLen(
  value: Twin2dLen,
  deltaPx: number,
  parentSpan: number,
): Twin2dLen {
  if (typeof value === 'number') return Math.round(value + deltaPx)
  if (value.endsWith('%')) {
    const basePct = Number.parseFloat(value)
    if (!Number.isFinite(basePct) || parentSpan <= 0) return value
    const nextPct = round2(basePct + (deltaPx / parentSpan) * PERCENT)
    return `${nextPct}%`
  }
  return value
}

/**
 * 拖动 `abs` 摆位的图元。
 * @param prim 原图元
 * @param parent 父级尺寸
 * @param startRect 起手矩形
 * @param delta 累计设计位移
 * @param snap 是否磁吸
 */
function dragAbsPrim(
  prim: Twin2dPrim,
  parent: Twin2dNodeSize,
  startRect: Twin2dLocalRect,
  delta: Pt,
  snap: boolean,
): Twin2dPrimDragResult {
  if (prim.at.kind !== 'abs') return { prim, guides: [] }
  let dx = Math.round(delta.x)
  let dy = Math.round(delta.y)
  const guides: Twin2dGuideLine[] = []
  if (snap) {
    const sx = snapAxis(startRect.x + dx, startRect.w, parent.w)
    const sy = snapAxis(startRect.y + dy, startRect.h, parent.h)
    dx += sx.offset
    dy += sy.offset
    if (sx.guideAt !== null) guides.push({ axis: 'x', at: sx.guideAt })
    if (sy.guideAt !== null) guides.push({ axis: 'y', at: sy.guideAt })
  }
  const at = prim.at
  const useRight = at.left === null && at.right !== null
  const useBottom = at.top === null && at.bottom !== null
  const nextAt = {
    ...at,
    left: useRight
      ? null
      : shiftLen(at.left ?? Math.round(startRect.x), dx, parent.w),
    right:
      useRight && at.right !== null
        ? shiftLen(at.right, -dx, parent.w)
        : at.right,
    top: useBottom
      ? null
      : shiftLen(at.top ?? Math.round(startRect.y), dy, parent.h),
    bottom:
      useBottom && at.bottom !== null
        ? shiftLen(at.bottom, -dy, parent.h)
        : at.bottom,
  }
  return { prim: { ...prim, at: nextAt }, guides }
}

/**
 * 模式感知拖动一枚图元；`flow` 与 `fill` 不擅自破坏原摆位语义。
 * @param prim 起手时的图元
 * @param parent 父级尺寸
 * @param startRect 起手时的本地可视矩形
 * @param delta 累计设计位移
 * @param snap 是否磁吸
 */
export function dragPrimBy(
  prim: Twin2dPrim,
  parent: Twin2dNodeSize,
  startRect: Twin2dLocalRect,
  delta: Pt,
  snap: boolean,
): Twin2dPrimDragResult {
  if (prim.at.kind === 'abs') {
    return dragAbsPrim(prim, parent, startRect, delta, snap)
  }
  if (prim.at.kind === 'anchor') {
    let dx = Math.round(prim.at.dx + delta.x)
    let dy = Math.round(prim.at.dy + delta.y)
    const guides: Twin2dGuideLine[] = []
    if (snap && Math.abs(dx) <= SNAP_PX) {
      dx = 0
      guides.push({ axis: 'x', at: parent.w / 2 })
    }
    if (snap && Math.abs(dy) <= SNAP_PX) {
      dy = 0
      guides.push({ axis: 'y', at: parent.h / 2 })
    }
    if (dx === prim.at.dx && dy === prim.at.dy) return { prim, guides }
    return { prim: { ...prim, at: { ...prim.at, dx, dy } }, guides }
  }
  if (prim.at.kind === 'perim') {
    const center: Pt = {
      x: startRect.x + startRect.w / 2 + delta.x,
      y: startRect.y + startRect.h / 2 + delta.y,
    }
    const raw = projectToPerimT(localBoxOf(parent), center)
    const t = snap ? snapPerimT(raw) : round3(raw)
    if (t === prim.at.t) return { prim, guides: [] }
    return { prim: { ...prim, at: { ...prim.at, t } }, guides: [] }
  }
  return { prim, guides: [] }
}

/**
 * 拖动 `fill` 图元的四向内缩边。
 * @param prim 起手时的图元
 * @param edge 拖动的哪一条边
 * @param delta 累计设计位移
 * @param parent 父级尺寸
 */
export function resizeFillInset(
  prim: Twin2dPrim,
  edge: Twin2dSide,
  delta: Pt,
  parent: Twin2dNodeSize,
): Twin2dPrim {
  if (prim.at.kind !== 'fill') return prim
  const [t, r, b, l] = prim.at.inset
  const next: Twin2dInset = [
    edge === 'top' ? shiftLen(t, delta.y, parent.h) : t,
    edge === 'right' ? shiftLen(r, -delta.x, parent.w) : r,
    edge === 'bottom' ? shiftLen(b, -delta.y, parent.h) : b,
    edge === 'left' ? shiftLen(l, delta.x, parent.w) : l,
  ]
  return { ...prim, at: { kind: 'fill', inset: next } }
}

/**
 * 拖动图元手柄调整宽高（对 `fill` 摆位无效）。
 * @param prim 起手时的图元
 * @param startRect 起手时的可视尺寸
 * @param handle 拖动的手柄
 * @param delta 累计设计位移
 * @param snap 是否步进吸附
 */
export function resizePrimBy(
  prim: Twin2dPrim,
  startRect: Twin2dLocalRect,
  handle: Twin2dStudioResizeHandle,
  delta: Pt,
  snap: boolean,
): Twin2dPrim {
  if (prim.at.kind === 'fill') return prim
  const step = snap ? 2 : 1
  const roundAxis = (value: number): number =>
    Math.max(MIN_PRIM_PX, Math.round(value / step) * step)
  const baseW = typeof prim.size.w === 'number' ? prim.size.w : startRect.w
  const baseH = typeof prim.size.h === 'number' ? prim.size.h : startRect.h
  const w = handle === 's' ? prim.size.w : roundAxis(baseW + delta.x)
  const h = handle === 'e' ? prim.size.h : roundAxis(baseH + delta.y)
  if (w === prim.size.w && h === prim.size.h) return prim
  return { ...prim, size: { w, h } }
}

/**
 * 显式把一枚图元转为自由定位（`abs`），保留它当前在父盒中的视觉坐标。
 * @param prim 原图元
 * @param rect 当前在父盒中的可视矩形
 */
export function convertPrimToAbs(
  prim: Twin2dPrim,
  rect: Twin2dLocalRect,
): Twin2dPrim {
  return {
    ...prim,
    at: {
      kind: 'abs',
      left: Math.round(rect.x),
      right: null,
      top: Math.round(rect.y),
      bottom: null,
      tx: '0',
      ty: '0',
    },
  }
}

/**
 * 键盘方向键微调图元位置。
 * @param prim 原图元
 * @param parent 父级尺寸
 * @param delta 位移（通常为 1px 或 10px）
 */
export function nudgePrimBy(
  prim: Twin2dPrim,
  parent: Twin2dNodeSize,
  delta: Pt,
): Twin2dPrim {
  if (prim.at.kind === 'abs') {
    const start: Twin2dLocalRect = { x: 0, y: 0, w: 0, h: 0 }
    return dragAbsPrim(prim, parent, start, delta, false).prim
  }
  if (prim.at.kind === 'anchor') {
    return {
      ...prim,
      at: {
        ...prim.at,
        dx: Math.round(prim.at.dx + delta.x),
        dy: Math.round(prim.at.dy + delta.y),
      },
    }
  }
  if (prim.at.kind === 'perim') {
    return {
      ...prim,
      at: {
        ...prim.at,
        dx: Math.round(prim.at.dx + delta.x),
        dy: Math.round(prim.at.dy + delta.y),
      },
    }
  }
  return prim
}

/** 四边中点的引脚快捷位置。 */
export const STUDIO_PORT_PRESETS: readonly {
  side: Twin2dSide
  label: string
  t: number
}[] = [
  { side: 'top', label: '顶中', t: 0.125 },
  { side: 'right', label: '右中', t: 0.375 },
  { side: 'bottom', label: '底中', t: 0.625 },
  { side: 'left', label: '左中', t: 0.875 },
]

/** 画布底部工具栏新增图元的缺省宽高，用来把新图元落在节点正中。 */
const DOCK_PRIM_BOX: Readonly<Record<Twin2dPrimKind, Twin2dNodeSize>> = {
  box: { w: 40, h: 24 },
  vec: { w: 24, h: 24 },
  ico: { w: 20, h: 20 },
  txt: { w: 40, h: 18 },
}

/**
 * 画布底部快捷栏新增一枚图元的种子：落在排流容器内走 `flow`，落在根层走居中 `abs`
 * 以便用户落手即可直接拖动。
 * @param kind 图元种类
 * @param nodeSize 当前节点样式的默认尺寸
 * @param inFlowBox 目标父容器是否处于排流模式
 */
export function studioPrimSeed(
  kind: Twin2dPrimKind,
  nodeSize: Twin2dNodeSize,
  inFlowBox: boolean,
): Twin2dPrimSeed {
  const base = TWIN_2D_PRIM_SEEDS[kind]
  if (inFlowBox) return base
  const box = DOCK_PRIM_BOX[kind]
  return {
    ...base,
    at: {
      kind: 'abs',
      left: Math.max(0, Math.round((nodeSize.w - box.w) / 2)),
      right: null,
      top: Math.max(0, Math.round((nodeSize.h - box.h) / 2)),
      bottom: null,
      tx: '0',
      ty: '0',
    },
  }
}

/**
 * 替换样式图元树里同 id 的图元；未命中或未变化时原样返回样式引用。
 * @param style 原样式
 * @param nextPrim 新图元
 */
export function replacePrimInStyle(
  style: Twin2dNodeStyle,
  nextPrim: Twin2dPrim,
): Twin2dNodeStyle {
  const walk = (list: readonly Twin2dPrim[]): readonly Twin2dPrim[] => {
    let changed = false
    const out = list.map((item) => {
      if (item.id === nextPrim.id) {
        if (item === nextPrim) return item
        changed = true
        return nextPrim
      }
      if (item.kind !== 'box') return item
      const children = walk(item.children)
      if (children === item.children) return item
      changed = true
      return { ...item, children }
    })
    return changed ? out : list
  }
  const prims = walk(style.prims)
  return prims === style.prims ? style : { ...style, prims }
}

/**
 * 替换样式里同 id 的引脚；未命中或未变化时原样返回样式引用。
 * @param style 原样式
 * @param nextPort 新引脚
 */
export function replacePortInStyle(
  style: Twin2dNodeStyle,
  nextPort: Twin2dPort,
): Twin2dNodeStyle {
  let changed = false
  const ports = style.ports.map((item) => {
    if (item.id !== nextPort.id || item === nextPort) return item
    changed = true
    return nextPort
  })
  return changed ? { ...style, ports } : style
}
