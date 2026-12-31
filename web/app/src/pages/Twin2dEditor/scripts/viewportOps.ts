/**
 * @fileoverview 画布视口纯计算工具，提供坐标换算、缩放、平移、适应取景与舞台变换样式生成。
 */
import { clamp, finiteOr, posDim } from '@dt/twin2d'
import type { Pt } from '@dt/twin2d'
import type { CSSProperties } from 'vue'

/** 视口缩放与平移参数。 */
export interface Twin2dViewport {
  scale: number
  tx: number
  ty: number
}

/** 矩形区域的宽高尺寸。 */
export interface Twin2dViewBox {
  width: number
  height: number
}

/** 指针事件的窗口客户端坐标。 */
export interface Twin2dClientPoint {
  clientX: number
  clientY: number
}

/** 画布宿主在窗口中的原点位置。 */
export interface Twin2dHostRect {
  left: number
  top: number
}

export const TWIN_2D_MIN_ZOOM = 0.1 // 视口最小缩放倍率

export const TWIN_2D_MAX_ZOOM = 8 // 视口最大缩放倍率

export const TWIN_2D_ZOOM_STEP = 1.1 // 单档缩放倍率步进

export const TWIN_2D_FIT_MARGIN = 0.04 // 适应取景时的四周留白比例

const MIN_CANVAS_SIDE = 1 // 画布最小边长

const WHEEL_NOTCH_PX = 100 // 单档滚轮折算像素值

const MAX_WHEEL_NOTCHES = 3 // 单次滚轮事件最大缩放档数

// 单位视口（无缩放与平移）
export const TWIN_2D_IDENTITY_VIEW: Readonly<Twin2dViewport> = Object.freeze({
  scale: 1,
  tx: 0,
  ty: 0,
})

/**
 * 构造视口参数并约束缩放范围与有效位移值。
 * @param scale 缩放倍率
 * @param tx 横向平移量
 * @param ty 纵向平移量
 */
function viewOf(scale: number, tx: number, ty: number): Twin2dViewport {
  return {
    scale: clampZoom(scale),
    tx: finiteOr(tx, 0),
    ty: finiteOr(ty, 0),
  }
}

/**
 * 将缩放倍率限制在允许的最小与最大范围内，无效值归一化为 1。
 * @param scale 原始倍率
 */
export function clampZoom(scale: number): number {
  return clamp(finiteOr(scale, 1), TWIN_2D_MIN_ZOOM, TWIN_2D_MAX_ZOOM)
}

/**
 * 将屏幕像素长度换算为当前缩放倍率下的设计像素长度。
 * @param screenPx 屏幕像素尺寸
 * @param scale 当前视口倍率
 */
export function screenToDesignPx(screenPx: number, scale: number): number {
  const zoom = finiteOr(scale, 1)
  return zoom > 0 ? screenPx / zoom : screenPx
}

/**
 * 生成画布 SVG 层的 viewBox 字符串。
 * @param canvas 画布尺寸
 */
export function canvasViewBox(canvas: Twin2dViewBox): string {
  return `0 0 ${posDim(canvas.width, MIN_CANVAS_SIDE)} ${posDim(canvas.height, MIN_CANVAS_SIDE)}`
}

/**
 * 计算指针相对于画布宿主原点的局部屏幕坐标。
 * @param rect 画布宿主原点
 * @param at 指针窗口坐标
 */
export function localPoint(rect: Twin2dHostRect, at: Twin2dClientPoint): Pt {
  return {
    x: finiteOr(at.clientX, 0) - finiteOr(rect.left, 0),
    y: finiteOr(at.clientY, 0) - finiteOr(rect.top, 0),
  }
}

/**
 * 宿主内屏幕坐标 → 设计坐标。
 * @param view 当前视口
 * @param local 宿主内屏幕坐标
 */
export function toDesignPoint(view: Twin2dViewport, local: Pt): Pt {
  const divisor = view.scale > 0 ? view.scale : 1
  return {
    x: (local.x - view.tx) / divisor,
    y: (local.y - view.ty) / divisor,
  }
}

/**
 * 设计坐标 → 宿主内屏幕坐标。
 * @param view 当前视口
 * @param design 设计坐标
 */
export function toLocalPoint(view: Twin2dViewport, design: Pt): Pt {
  return {
    x: design.x * view.scale + view.tx,
    y: design.y * view.scale + view.ty,
  }
}

/**
 * 指针的设计坐标：一步到位，画布层把它接给手势状态机。
 * @param view 当前视口
 * @param rect 画布宿主的原点
 * @param at 指针事件
 */
export function designPointAt(
  view: Twin2dViewport,
  rect: Twin2dHostRect,
  at: Twin2dClientPoint,
): Pt {
  return toDesignPoint(view, localPoint(rect, at))
}

/**
 * 按屏幕位移平移视口且保持倍率不变。
 * @param view 当前视口
 * @param dx 屏幕横向位移
 * @param dy 屏幕纵向位移
 */
export function panBy(
  view: Twin2dViewport,
  dx: number,
  dy: number,
): Twin2dViewport {
  return viewOf(
    view.scale,
    view.tx + finiteOr(dx, 0),
    view.ty + finiteOr(dy, 0),
  )
}

/**
 * 缩到指定倍率，并让 `anchor` 底下的那个设计坐标钉在原地。
 * @param view 当前视口
 * @param scale 目标倍率，越界自动夹取
 * @param anchor 锚点（宿主内屏幕坐标），一般就是指针位置
 */
export function zoomTo(
  view: Twin2dViewport,
  scale: number,
  anchor: Pt,
): Twin2dViewport {
  const next = clampZoom(scale)
  const at = toDesignPoint(view, anchor)
  return viewOf(next, anchor.x - at.x * next, anchor.y - at.y * next)
}

/**
 * 滚轮缩放：deltaY 折成档数再乘倍率，锚在指针上。
 * @param view 当前视口
 * @param deltaY 滚轮的纵向增量
 * @param anchor 指针位置（宿主内屏幕坐标）
 */
export function zoomByWheel(
  view: Twin2dViewport,
  deltaY: number,
  anchor: Pt,
): Twin2dViewport {
  const notches = clamp(
    finiteOr(-deltaY, 0) / WHEEL_NOTCH_PX,
    -MAX_WHEEL_NOTCHES,
    MAX_WHEEL_NOTCHES,
  )
  return zoomTo(view, view.scale * TWIN_2D_ZOOM_STEP ** notches, anchor)
}

/**
 * 以视口中心为锚按倍率因子缩放。
 * @param view 当前视口
 * @param box 视口容器尺寸
 * @param factor 缩放倍率因子
 */
export function zoomByFactor(
  view: Twin2dViewport,
  box: Twin2dViewBox,
  factor: number,
): Twin2dViewport {
  const anchor: Pt = {
    x: finiteOr(box.width, 0) / 2,
    y: finiteOr(box.height, 0) / 2,
  }
  return zoomTo(view, view.scale * finiteOr(factor, 1), anchor)
}

/**
 * 计算使整张画布等比居中放入容器的视口参数。
 * @param canvas 画布设计尺寸
 * @param box 视口容器尺寸
 * @param margin 四周留白比例
 */
export function fitView(
  canvas: Twin2dViewBox,
  box: Twin2dViewBox,
  margin = TWIN_2D_FIT_MARGIN,
): Twin2dViewport {
  const cw = finiteOr(canvas.width, 0)
  const ch = finiteOr(canvas.height, 0)
  const bw = finiteOr(box.width, 0)
  const bh = finiteOr(box.height, 0)
  if (cw <= 0 || ch <= 0 || bw <= 0 || bh <= 0)
    return { ...TWIN_2D_IDENTITY_VIEW }
  const keep = 1 - clamp(finiteOr(margin, 0), 0, 0.5)
  const scale = clampZoom(Math.min(bw / cw, bh / ch) * keep)
  return viewOf(scale, (bw - cw * scale) / 2, (bh - ch * scale) / 2)
}

/**
 * 生成画布舞台元素的尺寸与变换样式。
 * @param view 当前视口
 * @param canvas 画布设计尺寸
 */
export function stageStyle(
  view: Twin2dViewport,
  canvas: Twin2dViewBox,
): CSSProperties {
  return {
    width: `${canvas.width}px`,
    height: `${canvas.height}px`,
    transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})`,
    transformOrigin: '0 0',
  }
}
