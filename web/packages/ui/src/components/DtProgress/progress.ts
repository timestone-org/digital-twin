/**
 * @fileoverview 进度指示组件的数值归一化与环形几何计算工具。
 */
import type { DtSize } from '@dt/contracts'

const FALLBACK_MAX = 100 // 非法上限时的回退最大值

const RING_DIAMETER_PX: Record<DtSize, number> = { sm: 36, md: 52, lg: 72 } // 各尺寸环形进度直径
const RING_STROKE_PX: Record<DtSize, number> = { sm: 4, md: 5, lg: 6 } // 各尺寸环形描边宽度

/** 环形进度条几何尺寸参数。 */
export interface DtRingGeometry {
  diameter: number
  stroke: number
  radius: number
  circumference: number
}

/**
 * 将上限值归一化为正有限数，否则回退为默认值。
 * @param max 输入的上限值
 */
export function safeMax(max: number): number {
  return Number.isFinite(max) && max > 0 ? max : FALLBACK_MAX
}

/**
 * 将当前进度值夹取到合法区间内，非有限值视为 0。
 * @param value 当前进度值
 * @param max 已归一的上限值
 */
export function clampProgress(value: number, max: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(Math.max(value, 0), max)
}

/**
 * 计算归一化后的完成比例（0 到 1）。
 * @param value 当前进度值
 * @param max 输入的上限值
 */
export function progressFraction(value: number, max: number): number {
  const upper = safeMax(max)
  return clampProgress(value, upper) / upper
}

/**
 * 计算指定尺寸档位下环形进度条的几何参数。
 * @param size 尺寸档位
 */
export function ringGeometry(size: DtSize): DtRingGeometry {
  const diameter = RING_DIAMETER_PX[size]
  const stroke = RING_STROKE_PX[size]
  const radius = (diameter - stroke) / 2
  return { diameter, stroke, radius, circumference: 2 * Math.PI * radius }
}
