/**
 * @fileoverview 舞台缩放倍率计算及其对应的设计画布尺寸反算工具。
 */
import { TWIN_2D_MAX_CANVAS_SIZE, TWIN_2D_MIN_CANVAS_SIZE } from './constants'
import { clamp, finiteOr } from './sanitize'
import type { Twin2dFitMode } from './kinds'

const PERCENT = 100 // 百分比归一化分母

/** 一块矩形区域的宽高。 */
export interface Twin2dBox {
  width: number
  height: number
}

/** 舞台缩放贴合参数。 */
export interface Twin2dFitView {
  fitMode: Twin2dFitMode
  /** 四周安全留白（%），只有 `contain` 吃它。 */
  fitPadding: number
}

/**
 * 两轴缩放倍率：`屏幕像素 = 设计像素 × 倍率`。
 * @param view 缩放档与留白
 * @param canvas 画布自己的坐标系
 * @param box 容器尺寸（CSS 像素）
 */
export function twin2dFitScales(
  view: Twin2dFitView,
  canvas: Twin2dBox,
  box: Twin2dBox,
): [number, number] {
  const kx = box.width / canvas.width
  const ky = box.height / canvas.height
  switch (view.fitMode) {
    case 'contain': {
      const scale = Math.min(kx, ky) * (1 - view.fitPadding / PERCENT)
      return [scale, scale]
    }
    case 'width':
      return [kx, kx]
    case 'height':
      return [ky, ky]
    case 'stretch':
      return [kx, ky]
    case 'none':
      return [1, 1]
  }
}

/**
 * 计算按当前贴合策略达到等比显示时的画布设计尺寸。
 * @param cell 目标容器格子尺寸
 * @param view 缩放档与留白参数
 * @param current 当前画布尺寸
 */
export function twin2dDesignSize(
  cell: Twin2dBox,
  view: Twin2dFitView,
  current: Twin2dBox,
): Twin2dBox {
  const shrink = 1 - finiteOr(view.fitPadding, 0) / PERCENT
  switch (view.fitMode) {
    case 'contain':
      return sized(cell.width * shrink, cell.height * shrink)
    case 'width':
      return sized(cell.width, current.height)
    case 'height':
      return sized(current.width, cell.height)
    case 'stretch':
      return sized(cell.width, cell.height)
    case 'none':
      return sized(current.width, current.height)
  }
}

/**
 * 将一对宽高收整为合法的画布尺寸。
 * @param width 原始宽度
 * @param height 原始高度
 */
function sized(width: number, height: number): Twin2dBox {
  return { width: side(width), height: side(height) }
}

/**
 * 一条边长。
 * @param value 原始值
 */
function side(value: number): number {
  return clamp(
    Math.round(finiteOr(value, TWIN_2D_MIN_CANVAS_SIZE)),
    TWIN_2D_MIN_CANVAS_SIZE,
    TWIN_2D_MAX_CANVAS_SIZE,
  )
}
