/** @fileoverview 提供数值范围计算、画幅坐标投影与坐标轴刻度生成。 */

/** 单条坐标轴的数值上下界。 */
export interface Bounds {
  low: number
  high: number
}

const EMPTY: Bounds = { low: 0, high: 1 } // 无有效数值时的默认范围
const MAX_TICKS = 64 // 生成刻度的最大数量上限

/**
 * 将归一化步长规整到标准档位。
 * @param normalized 归一化后的步长值
 */
function stepScale(normalized: number): number {
  if (normalized > 5) return 10
  if (normalized > 2) return 5
  if (normalized > 1) return 2
  return 1
}

/**
 * 计算数值集合的有限上下界。
 * @param values 输入数值序列
 */
export function bounds(values: readonly number[]): Bounds {
  let low = Number.POSITIVE_INFINITY
  let high = Number.NEGATIVE_INFINITY
  for (const value of values) {
    if (!Number.isFinite(value)) continue
    if (value < low) low = value
    if (value > high) high = value
  }
  if (low > high) return EMPTY
  if (high > low) return { low, high }
  const reach = Math.abs(low) / 2 || 1
  return { low: low - reach, high: high + reach }
}

/**
 * 将数据值线性投影到画幅坐标。
 * @param value 待投影的数值
 * @param at 坐标轴数值上下界
 * @param size 画幅总边长
 * @param pad 两端留白尺寸
 */
export function project(
  value: number,
  at: Bounds,
  size: number,
  pad: number,
): number {
  const span = at.high - at.low
  const reach = size - pad * 2
  if (!(span > 0)) return pad + reach / 2
  return pad + ((value - at.low) / span) * reach
}

/**
 * 在给定数值范围内生成规整的坐标轴刻度数组。
 * @param at 坐标轴数值上下界
 * @param count 期望的刻度数量
 */
export function niceTicks(at: Bounds, count: number): number[] {
  const span = at.high - at.low
  if (!(span > 0) || count < 1) return [at.low]
  const rough = span / count
  const magnitude = 10 ** Math.floor(Math.log10(rough))
  const step = stepScale(rough / magnitude) * magnitude
  const decimals = Math.max(0, -Math.floor(Math.log10(step)))
  const first = Math.ceil(at.low / step) * step
  const ticks: number[] = []
  for (let index = 0; index < MAX_TICKS; index += 1) {
    const value = Number((first + index * step).toFixed(decimals)) + 0
    if (value > at.high) break
    ticks.push(value)
  }
  return ticks.length > 0 ? ticks : [at.low, at.high]
}
