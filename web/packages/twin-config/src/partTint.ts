/** @fileoverview 部件外观派生，依据配置与实时值计算部件染色与透明度。 */
import { clamp, finiteValue, toFiniteNumber, trimmedString } from './sanitize'
import type {
  TwinPart,
  TwinPartAppearance,
  TwinPartColor,
  TwinPartTint,
  TwinTintStop,
} from './types'

const NO_COLOR: TwinPartColor = Object.freeze({ kind: 'none' }) // 无额外染色的共享常量

/**
 * 按文档顺序筛选配置了状态染色规则的部件。
 * @param parts 归一化后的部件列表
 */
export function tintedParts(parts: readonly TwinPart[]): TwinPart[] {
  return parts.filter((part) => part.tint !== null)
}

/**
 * 将颜色规格转换为取色结果；空串表示不染色。
 * @param spec 颜色规格
 */
function solid(spec: string): TwinPartColor {
  return spec === '' ? NO_COLOR : { kind: 'solid', spec }
}

/**
 * 将实时读数转为数值；布尔值映射为 1 或 0。
 * @param value 实时读数
 */
function numericReading(value: unknown): number | null {
  return typeof value === 'boolean' ? Number(value) : toFiniteNumber(value)
}

/**
 * 比较配置期望值与实时读数是否相等。
 * @param expected 配置中的期望文本
 * @param value 点位实时读数
 */
export function sameTwinValue(expected: string, value: unknown): boolean {
  const reading = finiteValue(value)
  if (reading === undefined || reading === null) return false
  const left = toFiniteNumber(expected)
  const right = numericReading(reading)
  if (left !== null && right !== null) return left === right
  if (
    typeof reading !== 'string' &&
    typeof reading !== 'number' &&
    typeof reading !== 'boolean'
  ) {
    return false
  }
  const text = typeof reading === 'string' ? reading.trim() : String(reading)
  return text.toLowerCase() === expected.trim().toLowerCase()
}

/**
 * 判断读数是否落在档位左闭右开区间内。
 * @param stop 染色档位配置
 * @param value 实时读数
 */
function inRange(stop: TwinTintStop, value: unknown): boolean {
  const parsed = numericReading(value)
  if (parsed === null) return false
  if (stop.from !== null && parsed < stop.from) return false
  return stop.to === null || parsed < stop.to
}

/**
 * 判断读数是否命中指定染色档位。
 * @param stop 染色档位配置
 * @param value 实时读数
 */
function hits(stop: TwinTintStop, value: unknown): boolean {
  return stop.match === 'equals'
    ? sameTwinValue(stop.equals, value)
    : inRange(stop, value)
}

/**
 * 计算数值在渐变区间内的归一化位置。
 * @param min 区间下限
 * @param max 区间上限
 * @param value 实时数值
 */
function gradientPosition(min: number, max: number, value: number): number {
  return max === min ? 0 : clamp((value - min) / (max - min), 0, 1)
}

/**
 * 根据染色规则与实时读数计算部件取色结果。
 * @param tint 归一化后的染色规则
 * @param value 部件实时读数
 */
export function partTintColor(
  tint: TwinPartTint,
  value: unknown,
): TwinPartColor {
  const reading = finiteValue(value)
  if (reading === undefined || reading === null) return solid(tint.fallback)
  if (tint.mode === 'gradient') {
    const parsed = numericReading(reading)
    if (parsed === null) return solid(tint.fallback)
    const { min, max, from, to } = tint.gradient
    return { kind: 'mix', from, to, t: gradientPosition(min, max, parsed) }
  }
  const stop = tint.stops.find((item) => hits(item, reading))
  return stop === undefined ? solid(tint.fallback) : solid(stop.color)
}

/**
 * 计算部件当前的完整外观，命中状态染色时覆盖常态色。
 * @param part 归一化后的部件
 * @param value 部件实时读数
 */
export function partAppearance(
  part: TwinPart,
  value: unknown,
): TwinPartAppearance {
  const { look } = part
  const tinted = part.tint === null ? NO_COLOR : partTintColor(part.tint, value)
  return {
    opacity: look.opacity,
    color: tinted.kind === 'none' ? solid(look.color) : tinted,
    blend: look.blend,
    glow: look.glow,
  }
}

/**
 * 生成染色档位在图例中的说明文案。
 * @param stop 归一化后的档位配置
 */
export function tintStopText(stop: TwinTintStop): string {
  const label = trimmedString(stop.label)
  if (label !== '') return label
  if (stop.match === 'equals') return `= ${stop.equals}`
  if (stop.from === null && stop.to === null) return '任意数值'
  if (stop.to === null) return `≥ ${stop.from}`
  if (stop.from === null) return `< ${stop.to}`
  return `${stop.from} ~ ${stop.to}`
}
