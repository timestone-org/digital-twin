/** @fileoverview 画布吸附与参考线的纯计算模块，支持像素步进、虚拟栅格吸附、缩放换算与对齐参考线生成。 */
import type { DesignSize, ModuleRect, NodeBox } from '@dt/runtime'

/** 吸附配置。 */
export interface SnapConfig {
  /** 吸附模式，支持虚拟栅格或固定像素步进。 */
  mode: 'grid' | 'px'
  /** 像素模式下的步进值。 */
  step: number
  /** 吸附总开关。 */
  enabled: boolean
  /** 智能参考线开关。 */
  guides: boolean
}

/** 编辑器虚拟栅格配置。 */
export interface EditorGridConfig {
  cols: number
  rows: number
  marginX: number
  marginY: number
}

export const DEFAULT_SNAP_STEP = 8 // 默认像素吸附步进
export const SNAP_STEP_PRESETS: readonly number[] = [1, 5, 8, 10] // 可选像素吸附步进预设

export const GRID_COLS_DEFAULT = 24 // 默认虚拟栅格列数
export const GRID_ROWS_DEFAULT = 30 // 默认虚拟栅格行数
export const GRID_MARGIN_DEFAULT = 8 // 默认虚拟栅格边距
export const GRID_COLS_MIN = 12 // 虚拟栅格最小列数
export const GRID_COLS_MAX = 96 // 虚拟栅格最大列数
export const GRID_ROWS_MIN = 12 // 虚拟栅格最小行数
export const GRID_ROWS_MAX = 120 // 虚拟栅格最大行数
export const GRID_MARGIN_MIN = 0 // 虚拟栅格最小边距
export const GRID_MARGIN_MAX = 24 // 虚拟栅格最大边距

export const SMART_SNAP_SCREEN_PX = 6 // 智能吸附屏幕像素阈值

/**
 * 将未知输入取整并钳制在指定区间内，无效值返回回退值。
 * @param value 原始输入值
 * @param fallback 无效时的回退值
 * @param low 最小值
 * @param high 最大值
 */
function clampInt(
  value: unknown,
  fallback: number,
  low: number,
  high: number,
): number {
  const n = Math.round(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.min(high, Math.max(low, n))
}

/**
 * 归一化吸附配置并对缺失或非法字段应用默认值。
 * @param raw 原始吸附配置
 */
export function normalizeSnapConfig(
  raw?: Partial<SnapConfig> | null,
): SnapConfig {
  return {
    mode: raw?.mode === 'px' ? 'px' : 'grid',
    step: clampInt(raw?.step, DEFAULT_SNAP_STEP, 1, 512),
    enabled: raw?.enabled !== false,
    guides: raw?.guides !== false,
  }
}

/**
 * 归一化虚拟栅格配置并钳制越界参数。
 * @param raw 原始栅格配置
 */
export function normalizeEditorGrid(
  raw?: Partial<EditorGridConfig> | null,
): EditorGridConfig {
  return {
    cols: clampInt(raw?.cols, GRID_COLS_DEFAULT, GRID_COLS_MIN, GRID_COLS_MAX),
    rows: clampInt(raw?.rows, GRID_ROWS_DEFAULT, GRID_ROWS_MIN, GRID_ROWS_MAX),
    marginX: clampInt(
      raw?.marginX,
      GRID_MARGIN_DEFAULT,
      GRID_MARGIN_MIN,
      GRID_MARGIN_MAX,
    ),
    marginY: clampInt(
      raw?.marginY,
      GRID_MARGIN_DEFAULT,
      GRID_MARGIN_MIN,
      GRID_MARGIN_MAX,
    ),
  }
}

/**
 * 计算虚拟栅格线在两轴上的周期与起始偏移。
 * @param design 画布设计尺寸
 * @param grid 虚拟栅格配置
 */
function gridPitch(
  design: DesignSize,
  grid: EditorGridConfig,
): { px: number; py: number; offX: number; offY: number } {
  return {
    px: grid.cols > 0 ? (design.width - grid.marginX) / grid.cols : 0,
    py: grid.rows > 0 ? (design.height - grid.marginY) / grid.rows : 0,
    offX: grid.marginX,
    offY: grid.marginY,
  }
}

/**
 * 将单轴坐标吸附到最近的栅格线。
 * @param value 原始坐标
 * @param pitch 栅格周期
 * @param offset 起始偏移
 */
function snapToLine(value: number, pitch: number, offset: number): number {
  if (pitch <= 0) return Math.max(0, value)
  return offset + Math.round((value - offset) / pitch) * pitch
}

/** 单次吸附计算上下文。 */
export interface SnapContext {
  design: DesignSize
  grid: EditorGridConfig
  snap: SnapConfig
  /** 是否跳过吸附。 */
  free?: boolean
}

/**
 * 按当前配置吸附单轴坐标，关闭吸附或处于自由模式时原样返回。
 * @param value 原始坐标
 * @param axis 坐标轴
 * @param ctx 吸附上下文
 */
export function snapEdge(
  value: number,
  axis: 'x' | 'y',
  ctx: SnapContext,
): number {
  const { snap } = ctx
  if (ctx.free === true || !snap.enabled) return value
  if (snap.mode === 'px') {
    const step = snap.step > 0 ? snap.step : 1
    return Math.round(value / step) * step
  }
  const pitch = gridPitch(ctx.design, ctx.grid)
  return axis === 'x'
    ? snapToLine(value, pitch.px, pitch.offX)
    : snapToLine(value, pitch.py, pitch.offY)
}

/**
 * 按当前配置吸附二维坐标点。
 * @param x 水平坐标
 * @param y 垂直坐标
 * @param ctx 吸附上下文
 */
export function snapPoint(
  x: number,
  y: number,
  ctx: SnapContext,
): { x: number; y: number } {
  return { x: snapEdge(x, 'x', ctx), y: snapEdge(y, 'y', ctx) }
}

/**
 * 计算方向键微调在两轴上的步长。
 * @param design 画布设计尺寸
 * @param grid 虚拟栅格配置
 * @param snap 吸附配置
 */
export function snapStep(
  design: DesignSize,
  grid: EditorGridConfig,
  snap: SnapConfig,
): { x: number; y: number } {
  if (!snap.enabled) return { x: 1, y: 1 }
  if (snap.mode === 'px') {
    const step = snap.step > 0 ? snap.step : 1
    return { x: step, y: step }
  }
  const pitch = gridPitch(design, grid)
  return { x: pitch.px > 0 ? pitch.px : 1, y: pitch.py > 0 ? pitch.py : 1 }
}

/** 缩放操作对各轴的作用方向。 */
export interface ResizeDir {
  x: -1 | 0 | 1
  y: -1 | 0 | 1
}

/**
 * 根据缩放方向对移动边执行吸附并计算新几何矩形。
 * @param input 缩放吸附计算参数
 */
export function applyResize(input: {
  start: NodeBox
  dir: ResizeDir
  dx: number
  dy: number
  minW: number
  minH: number
  design: DesignSize
  grid: EditorGridConfig
  snap: SnapConfig
  free?: boolean
}): NodeBox {
  const { start, dir, dx, dy, minW, minH, design } = input
  const ctx: SnapContext = {
    design,
    grid: input.grid,
    snap: input.snap,
    free: input.free ?? false,
  }
  let { x, y, w, h } = start
  if (dir.x === 1) {
    const right = snapEdge(start.x + start.w + dx, 'x', ctx)
    w = Math.max(minW, Math.min(right - start.x, design.width - start.x))
  } else if (dir.x === -1) {
    const rawLeft = snapEdge(start.x + dx, 'x', ctx)
    const left = Math.min(Math.max(0, rawLeft), start.x + start.w - minW)
    w = start.x + start.w - left
    x = left
  }
  if (dir.y === 1) {
    const bottom = snapEdge(start.y + start.h + dy, 'y', ctx)
    h = Math.max(minH, Math.min(bottom - start.y, design.height - start.y))
  } else if (dir.y === -1) {
    const rawTop = snapEdge(start.y + dy, 'y', ctx)
    const top = Math.min(Math.max(0, rawTop), start.y + start.h - minH)
    h = start.y + start.h - top
    y = top
  }
  return { x, y, w, h }
}

/** 参与比对的起始边、中线、结束边开关。 */
export type EdgeMask = [boolean, boolean, boolean]
export const EDGE_ALL: EdgeMask = [true, true, true] // 三条基准线全部参与吸附比对

/** 命中的对齐参考线。 */
export interface GuideLine {
  orientation: 'v' | 'h'
  pos: number
  from: number
  to: number
}

/** 两轴各自在阈值内命中的最近吸附偏移量。 */
export interface SmartSnapHit {
  dx: number | null
  dy: number | null
}

/**
 * 获取矩形水平方向的起始、中心与结束坐标。
 * @param rect 目标矩形
 */
function edgesX(rect: ModuleRect): [number, number, number] {
  return [rect.left, rect.left + rect.width / 2, rect.left + rect.width]
}

/**
 * 获取矩形垂直方向的起始、中心与结束坐标。
 * @param rect 目标矩形
 */
function edgesY(rect: ModuleRect): [number, number, number] {
  return [rect.top, rect.top + rect.height / 2, rect.top + rect.height]
}

/**
 * 在单轴上查找阈值内绝对值最小的对齐修正量。
 * @param movingEdges 移动矩形在该轴的三条线
 * @param targetEdges 候选矩形在该轴的三条线集合
 * @param mask 参与比对的线开关
 * @param threshold 吸附阈值
 */
function nearestDiffOnAxis(
  movingEdges: readonly number[],
  targetEdges: readonly (readonly number[])[],
  mask: EdgeMask,
  threshold: number,
): number | null {
  let best: number | null = null
  for (const edges of targetEdges) {
    for (let line = 0; line < 3; line += 1) {
      const from = movingEdges[line]
      if (mask[line] !== true || from === undefined) continue
      for (const to of edges) {
        const diff = to - from
        if (Math.abs(diff) > threshold) continue
        if (best === null || Math.abs(diff) < Math.abs(best)) best = diff
      }
    }
  }
  return best
}

/**
 * 计算移动矩形相对候选矩形集合在两轴上的智能吸附修正量。
 * @param moving 移动矩形
 * @param targets 候选目标矩形列表
 * @param threshold 吸附阈值
 * @param maskX 水平方向参与比对的线开关
 * @param maskY 垂直方向参与比对的线开关
 */
export function smartSnap(
  moving: ModuleRect,
  targets: readonly ModuleRect[],
  threshold: number,
  maskX: EdgeMask = EDGE_ALL,
  maskY: EdgeMask = EDGE_ALL,
): SmartSnapHit {
  return {
    dx: nearestDiffOnAxis(
      edgesX(moving),
      targets.map(edgesX),
      maskX,
      threshold,
    ),
    dy: nearestDiffOnAxis(
      edgesY(moving),
      targets.map(edgesY),
      maskY,
      threshold,
    ),
  }
}

/** 单轴参考线的比对线与跨度提取配置。 */
interface GuideAxis {
  orientation: 'v' | 'h'
  /** 提取参与比对的三条线坐标。 */
  edgesOf: (rect: ModuleRect) => [number, number, number]
  /** 提取参考线覆盖的另一轴起止跨度。 */
  spanOf: (rect: ModuleRect) => [number, number]
}

// 垂直参考线轴配置
const VERTICAL_AXIS: GuideAxis = {
  orientation: 'v',
  edgesOf: edgesX,
  spanOf: (rect) => [rect.top, rect.top + rect.height],
}

// 水平参考线轴配置
const HORIZONTAL_AXIS: GuideAxis = {
  orientation: 'h',
  edgesOf: edgesY,
  spanOf: (rect) => [rect.left, rect.left + rect.width],
}

/**
 * 将参考线合并入映射表，同位置命中时扩展覆盖跨度。
 * @param lines 参考线映射表
 * @param guide 新命中的参考线
 */
function putGuide(lines: Map<number, GuideLine>, guide: GuideLine): void {
  const key = Math.round(guide.pos * 2)
  const current = lines.get(key)
  if (current === undefined) {
    lines.set(key, guide)
    return
  }
  current.from = Math.min(current.from, guide.from)
  current.to = Math.max(current.to, guide.to)
}

/**
 * 收集单轴上与候选矩形共线的参考线。
 * @param axis 参考线轴配置
 * @param rect 当前矩形
 * @param targets 候选目标矩形列表
 * @param eps 共线判定容差
 * @param mask 参与比对的线开关
 */
function collectOnAxis(
  axis: GuideAxis,
  rect: ModuleRect,
  targets: readonly ModuleRect[],
  eps: number,
  mask: EdgeMask,
): GuideLine[] {
  const lines = new Map<number, GuideLine>()
  const rectEdges = axis.edgesOf(rect)
  const [rectFrom, rectTo] = axis.spanOf(rect)
  for (const target of targets) {
    const [targetFrom, targetTo] = axis.spanOf(target)
    for (let line = 0; line < 3; line += 1) {
      const from = rectEdges[line]
      if (mask[line] !== true || from === undefined) continue
      for (const to of axis.edgesOf(target)) {
        if (Math.abs(to - from) > eps) continue
        putGuide(lines, {
          orientation: axis.orientation,
          pos: to,
          from: Math.min(rectFrom, targetFrom),
          to: Math.max(rectTo, targetTo),
        })
      }
    }
  }
  return [...lines.values()]
}

/**
 * 收集矩形与候选集合在两轴上共线的全部参考线。
 * @param rect 当前矩形
 * @param targets 候选目标矩形列表
 * @param eps 共线判定容差
 * @param maskX 水平方向参与比对的线开关
 * @param maskY 垂直方向参与比对的线开关
 */
export function collectGuides(
  rect: ModuleRect,
  targets: readonly ModuleRect[],
  eps = 0.5,
  maskX: EdgeMask = EDGE_ALL,
  maskY: EdgeMask = EDGE_ALL,
): GuideLine[] {
  return [
    ...collectOnAxis(VERTICAL_AXIS, rect, targets, eps, maskX),
    ...collectOnAxis(HORIZONTAL_AXIS, rect, targets, eps, maskY),
  ]
}

/**
 * 计算吸附导引背景所需的列行周期与偏移。
 * @param design 画布设计尺寸
 * @param grid 虚拟栅格配置
 * @param snap 吸附配置
 */
export function gridGuide(
  design: DesignSize,
  grid: EditorGridConfig,
  snap: SnapConfig,
): { colPeriod: number; rowPeriod: number; offsetX: number; offsetY: number } {
  if (snap.mode === 'px') {
    const step = snap.step > 0 ? snap.step : 1
    return { colPeriod: step, rowPeriod: step, offsetX: 0, offsetY: 0 }
  }
  const pitch = gridPitch(design, grid)
  return {
    colPeriod: pitch.px,
    rowPeriod: pitch.py,
    offsetX: pitch.offX,
    offsetY: pitch.offY,
  }
}
