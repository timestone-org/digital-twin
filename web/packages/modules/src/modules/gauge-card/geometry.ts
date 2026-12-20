/**
 * @fileoverview gauge-card 的几何与量程计算，提供极坐标转换、弧线与指针路径、取景范围、量程归一化及刻度位置计算。
 */
import { isPresent } from '../../shared/format'

import {
  GAUGE_SHAPE_THICKNESS,
  GAUGE_THICKNESS_MAX,
  GAUGE_THICKNESS_MIN,
  type GaugeShape,
} from './options'

/** 弧上的二维坐标点。 */
export interface GaugePoint {
  x: number
  y: number
}

/** 弧线的起止角度。 */
export interface GaugeArcAngles {
  start: number
  end: number
}

/** 贴边标签的水平对齐偏移档位。 */
export type GaugeLabelShift = '0' | '-50%' | '-100%'

export const GAUGE_ARC_BOX = 100 // 弧形画布边长

export const GAUGE_ARC_CENTER = GAUGE_ARC_BOX / 2 // 弧形圆心坐标

export const GAUGE_ARC_PATH_LENGTH = 100 // 弧线归一化路径长度

export const GAUGE_ARC_SPAN_MIN = 180 // 弧张角最小值
export const GAUGE_ARC_SPAN_MAX = 360 // 弧张角最大值
export const GAUGE_ARC_SPAN_DEFAULT = 270 // 弧张角默认值

export const GAUGE_TICK_COUNT_MIN = 2 // 刻度个数最小值
export const GAUGE_TICK_COUNT_MAX = 8 // 刻度个数最大值
export const GAUGE_TICK_COUNT_DEFAULT = 4 // 刻度个数默认值

const ARC_EDGE_PAD = 1 // 弧形描边与画布边缘的预留间距

const EDGE_PERCENT = 2 // 贴边标签对齐切换的百分比阈值

const PATH_DIGITS = 3 // 路径坐标小数保留位数

/**
 * 将有限数值限制在区间内，非有限数值使用默认值。
 * @param value 待处理数值
 * @param low 下界
 * @param high 上界
 * @param fallback 默认值
 */
function clampFinite(
  value: number,
  low: number,
  high: number,
  fallback: number,
): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(high, Math.max(low, value))
}

/**
 * 按路径精度四舍五入坐标值。
 * @param value 待取整的坐标值
 */
function round(value: number): number {
  const scale = 10 ** PATH_DIGITS
  return Math.round(value * scale) / scale
}

/**
 * 计算用于视觉填充的百分比。
 * @param percent 量程百分比
 */
export function fillPercent(percent: number | null): number {
  if (!isPresent(percent)) return 0
  return Math.min(100, Math.max(0, percent))
}

/**
 * 判断填充区域是否应当显示。
 * @param percent 量程百分比
 */
export function isFillVisible(percent: number | null): boolean {
  return fillPercent(percent) > 0
}

/**
 * 将读数按指定量程归一化为百分比；量程或读数无效时返回 null。
 * @param value 原始读数
 * @param min 量程下界
 * @param max 量程上界
 */
export function normalizePercent(
  value: unknown,
  min: number,
  max: number,
): number | null {
  if (!isPresent(value)) return null
  if (!(max > min)) return null
  return Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100))
}

/**
 * 计算相对目标值的完成率；无有效目标时回落至量程百分比。
 * @param value 原始读数
 * @param target 目标值
 * @param rangePercent 量程百分比
 */
export function completionPercent(
  value: unknown,
  target: unknown,
  rangePercent: number | null,
): number | null {
  if (!isPresent(value)) return null
  if (isPresent(target) && target !== 0) return (value / target) * 100
  return rangePercent
}

/**
 * 解析几何形状实际生效的厚度。
 * @param shape 几何形状
 * @param thickness 配置的厚度值
 */
export function resolveThickness(shape: GaugeShape, thickness: number): number {
  if (!Number.isFinite(thickness) || thickness <= 0) {
    return GAUGE_SHAPE_THICKNESS[shape]
  }
  return Math.min(GAUGE_THICKNESS_MAX, Math.max(GAUGE_THICKNESS_MIN, thickness))
}

/**
 * 将极坐标转换为画布直角坐标。
 * @param cx 圆心横坐标
 * @param cy 圆心纵坐标
 * @param radius 半径
 * @param angleDeg 顺时针角度
 */
export function polarToCartesian(
  cx: number,
  cy: number,
  radius: number,
  angleDeg: number,
): GaugePoint {
  const rad = ((angleDeg - 90) * Math.PI) / 180
  return { x: cx + radius * Math.cos(rad), y: cy + radius * Math.sin(rad) }
}

/**
 * 根据张角计算底部缺口居中的起止角。
 * @param spanDeg 弧张角
 */
export function arcAngles(spanDeg: number): GaugeArcAngles {
  const span = clampFinite(
    spanDeg,
    GAUGE_ARC_SPAN_MIN,
    GAUGE_ARC_SPAN_MAX,
    GAUGE_ARC_SPAN_DEFAULT,
  )
  const start = span === GAUGE_ARC_SPAN_MAX ? 0 : 360 - span / 2
  return { start, end: start + span }
}

/**
 * 计算指定描边宽度对应的弧线半径。
 * @param thickness 描边宽度
 */
export function arcRadius(thickness: number): number {
  return (
    GAUGE_ARC_CENTER - resolveThickness('arc', thickness) / 2 - ARC_EDGE_PAD
  )
}

/**
 * 生成圆弧路径数据字符串。
 * @param cx 圆心横坐标
 * @param cy 圆心纵坐标
 * @param radius 半径
 * @param startAngle 起始角度
 * @param endAngle 终止角度
 */
export function describeArc(
  cx: number,
  cy: number,
  radius: number,
  startAngle: number,
  endAngle: number,
): string {
  const from = polarToCartesian(cx, cy, radius, startAngle)
  const to = polarToCartesian(cx, cy, radius, endAngle)
  const sweep = (((endAngle - startAngle) % 360) + 360) % 360
  const largeArc = sweep > 180 ? 1 : 0
  const r = round(radius)
  const move = `M ${round(from.x)} ${round(from.y)}`
  const arc = `A ${r} ${r} 0 ${largeArc} 1`
  if (endAngle - startAngle === 360) {
    const opposite = polarToCartesian(cx, cy, radius, startAngle + 180)
    return `${move} ${arc} ${round(opposite.x)} ${round(opposite.y)} ${arc} ${round(to.x)} ${round(to.y)}`
  }
  return `${move} ${arc} ${round(to.x)} ${round(to.y)}`
}

/**
 * 生成弧度盘主弧路径数据。
 * @param thickness 描边宽度
 * @param spanDeg 弧张角
 */
export function arcPath(thickness: number, spanDeg: number): string {
  const { start, end } = arcAngles(spanDeg)
  return describeArc(
    GAUGE_ARC_CENTER,
    GAUGE_ARC_CENTER,
    arcRadius(thickness),
    start,
    end,
  )
}

/**
 * 计算指定百分比位置在弧线上对应的角度。
 * @param percent 量程百分比
 * @param spanDeg 弧张角
 */
export function arcAngleAt(percent: number | null, spanDeg: number): number {
  const { start, end } = arcAngles(spanDeg)
  return start + ((end - start) * fillPercent(percent)) / 100
}

export const GAUGE_NEEDLE_HUB_RADIUS = 4 // 指针轴心半径

const NEEDLE_READOUT_GAP = 3 // 读数与指针轴心下缘间距

const NEEDLE_READOUT_ROOM = 0.8 // 指针模式圆心下方读数预留比例

const CENTER_READOUT_ROOM = 0.3 // 居中模式圆心下方读数预留比例

/** 弧形裁剪后的取景范围及读数定位比例。 */
export interface GaugeArcFrame {
  /** 取景上沿纵坐标。 */
  minY: number
  /** 取景区域高度。 */
  height: number
  /** 圆心在取景区域中的纵向比例。 */
  centerRatio: number
  /** 指针模式下读数在取景区域中的纵向比例。 */
  needleReadRatio: number
}

/**
 * 计算弧形实际占用的纵向取景范围与读数定位比例。
 * @param thickness 描边宽度
 * @param spanDeg 弧张角
 * @param needle 是否启用指针模式
 */
export function arcFrame(
  thickness: number,
  spanDeg: number,
  needle: boolean,
): GaugeArcFrame {
  const stroke = resolveThickness('arc', thickness)
  const radius = arcRadius(thickness)
  const c = GAUGE_ARC_CENTER
  const { start, end } = arcAngles(spanDeg)
  const endY =
    end - start === 360 ? c + radius : polarToCartesian(c, c, radius, start).y
  const arcBottom = Math.max(endY, c) + stroke / 2 + ARC_EDGE_PAD
  const room = c + radius * (needle ? NEEDLE_READOUT_ROOM : CENTER_READOUT_ROOM)
  const minY = round(Math.max(0, c - radius - stroke / 2 - ARC_EDGE_PAD))
  const maxY = Math.min(GAUGE_ARC_BOX, Math.max(arcBottom, room))
  const height = round(maxY - minY)
  return {
    minY,
    height,
    centerRatio: (c - minY) / height,
    needleReadRatio:
      (c + GAUGE_NEEDLE_HUB_RADIUS + NEEDLE_READOUT_GAP - minY) / height,
  }
}

const NEEDLE_TIP_GAP = 6 // 指针尖端与弧内缘的间距
const NEEDLE_HALF_WIDTH = 2.6 // 指针根部半宽

/**
 * 生成指向指定读数位置的指针路径数据。
 * @param percent 量程百分比
 * @param spanDeg 弧张角
 * @param thickness 描边宽度
 */
export function needlePath(
  percent: number | null,
  spanDeg: number,
  thickness: number,
): string {
  const angle = arcAngleAt(percent, spanDeg)
  const inner =
    arcRadius(thickness) -
    resolveThickness('arc', thickness) / 2 -
    NEEDLE_TIP_GAP
  const c = GAUGE_ARC_CENTER
  const tip = polarToCartesian(c, c, Math.max(0, inner), angle)
  const left = polarToCartesian(c, c, NEEDLE_HALF_WIDTH, angle - 90)
  const right = polarToCartesian(c, c, NEEDLE_HALF_WIDTH, angle + 90)
  return `M ${fmt(left.x)} ${fmt(left.y)} L ${fmt(tip.x)} ${fmt(tip.y)} L ${fmt(right.x)} ${fmt(right.y)} Z`
}

/**
 * 格式化路径坐标数值为一位小数字符串。
 * @param value 待格式化数值
 */
function fmt(value: number): string {
  return value.toFixed(1)
}

/**
 * 计算弧形进度对应的描边偏移量。
 * @param percent 量程百分比
 */
export function arcDashOffset(percent: number | null): number {
  return GAUGE_ARC_PATH_LENGTH - fillPercent(percent)
}

/**
 * 生成等距刻度的百分比位置列表。
 * @param count 刻度数量
 */
export function tickPercents(count: number): number[] {
  const total = Math.round(
    clampFinite(
      count,
      GAUGE_TICK_COUNT_MIN,
      GAUGE_TICK_COUNT_MAX,
      GAUGE_TICK_COUNT_DEFAULT,
    ),
  )
  return Array.from(
    { length: total },
    (_, index) => (index / (total - 1)) * 100,
  )
}

/**
 * 根据标签所在百分比计算防裁切的水平对齐偏移。
 * @param percent 标签百分比位置
 */
export function labelAnchorShift(percent: number | null): GaugeLabelShift {
  const at = fillPercent(percent)
  if (at <= EDGE_PERCENT) return '0'
  if (at >= 100 - EDGE_PERCENT) return '-100%'
  return '-50%'
}
