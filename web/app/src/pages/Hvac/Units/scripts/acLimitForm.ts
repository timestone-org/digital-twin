/** @fileoverview 达标范围表单的精确数值比较、校验、合理性提醒与载荷组装工具。 */
import type { AcDataset, AcMetricLimit } from '@dt/contracts'

/** 单个可配指标的达标范围表单行，空串表示对应侧不限制。 */
export interface LimitRow {
  metric: string
  name: string
  unit: string
  /** 指标所属量纲分组。 */
  group: string
  lower: string
  upper: string
}

const DECIMAL = /^-?\d+(?:\.\d+)?$/ // 十进制数值格式校验规则

/** 拆解后的十进制数值结构。 */
interface Decimal {
  sign: 1 | -1
  int: string
  frac: string
}

/**
 * 将十进制数值文本拆解为符号、整数部与小数部。
 * @param text 十进制数值文本
 */
function parseDecimal(text: string): Decimal {
  const digits = text.replace(/^[-+]/, '')
  const [int = '0', frac = ''] = digits.split('.')
  return {
    sign: text.startsWith('-') && /[1-9]/.test(digits) ? -1 : 1,
    int: int.replace(/^0+(?=\d)/, ''),
    frac,
  }
}

/**
 * 比较两个非负数字串的数值大小，返回 -1 / 0 / 1。
 * @param left 左操作数
 * @param right 右操作数
 */
function compareDigits(left: string, right: string): number {
  if (left.length !== right.length) return left.length < right.length ? -1 : 1
  if (left === right) return 0
  return left < right ? -1 : 1
}

/**
 * 比较两个十进制数值字面量的大小，返回 -1 / 0 / 1。
 * @param left 左值
 * @param right 右值
 */
export function compareDecimal(left: string, right: string): number {
  const a = parseDecimal(left)
  const b = parseDecimal(right)
  if (a.sign !== b.sign) return a.sign < b.sign ? -1 : 1
  const width = Math.max(a.frac.length, b.frac.length)
  const magnitude =
    compareDigits(a.int, b.int) ||
    compareDigits(a.frac.padEnd(width, '0'), b.frac.padEnd(width, '0'))
  return a.sign * magnitude
}

/**
 * 汇总全部可配指标并回填已有的达标范围取值。
 * @param datasets 数据集目录
 * @param existing 已有的达标范围列表
 */
export function buildLimitRows(
  datasets: readonly AcDataset[],
  existing: readonly AcMetricLimit[],
): LimitRow[] {
  const saved = new Map(existing.map((item) => [item.metric, item]))
  const rows = new Map<string, LimitRow>()
  for (const dataset of datasets) {
    for (const metric of dataset.metrics) {
      if (!metric.is_limitable || rows.has(metric.key)) continue
      const found = saved.get(metric.key)
      rows.set(metric.key, {
        metric: metric.key,
        name: metric.name,
        unit: metric.unit,
        group: metric.group,
        lower: found?.lower_limit ?? '',
        upper: found?.upper_limit ?? '',
      })
    }
  }
  return [...rows.values()]
}

/**
 * 将输入文本归一为边界值，空白文本返回 null。
 * @param text 原始输入文本
 */
function boundOf(text: string): string | null {
  const trimmed = text.trim()
  return trimmed === '' ? null : trimmed
}

/**
 * 逐行校验达标范围格式与大小顺序，返回首条错误文案或 null。
 * @param rows 表单当前的全部行
 */
export function validateRows(rows: readonly LimitRow[]): string | null {
  for (const row of rows) {
    const lower = boundOf(row.lower)
    const upper = boundOf(row.upper)
    for (const [text, side] of [
      [lower, '下限'],
      [upper, '上限'],
    ] as const) {
      if (text !== null && !DECIMAL.test(text)) {
        return `${row.name}的${side}不是一个数`
      }
    }
    if (lower !== null && upper !== null && compareDecimal(lower, upper) > 0) {
      return `${row.name}的下限不能大于上限`
    }
  }
  return null
}

// 各量纲分组的常识区间，用于异常值提醒
const PLAUSIBLE: Record<string, { low: string; high: string }> = {
  temperature: { low: '-20', high: '40' },
  humidity: { low: '40', high: '100' },
}

/**
 * 提取单个指标行的上下限文本及其标签。
 * @param row 单个指标表单行
 */
function bounds(row: LimitRow): readonly (readonly [string | null, string])[] {
  return [
    [boundOf(row.lower), '下限'],
    [boundOf(row.upper), '上限'],
  ] as const
}

/**
 * 检测超出常识区间的取值并返回提醒文案列表。
 * @param rows 表单当前的全部行
 */
export function implausibleWarnings(rows: readonly LimitRow[]): string[] {
  const found: string[] = []
  for (const row of rows) {
    const band = PLAUSIBLE[row.group]
    if (band === undefined) continue
    for (const [text, side] of bounds(row)) {
      if (text === null || !DECIMAL.test(text)) continue
      const off =
        compareDecimal(text, band.low) < 0 ||
        compareDecimal(text, band.high) > 0
      if (off) {
        found.push(
          `${row.name}的${side} ${text}${row.unit} 超出常见的 ` +
            `${band.low}~${band.high}${row.unit}，请确认没有把温度与湿度填反。`,
        )
      }
    }
  }
  return found
}

/**
 * 将全部可配指标转换为提交载荷，留空边界映射为 null。
 * @param rows 表单当前的全部行
 */
export function toLimitPayload(rows: readonly LimitRow[]): AcMetricLimit[] {
  return rows.map((row) => ({
    metric: row.metric,
    lower_limit: boundOf(row.lower),
    upper_limit: boundOf(row.upper),
  }))
}
