/**
 * @fileoverview 对比柱图历史模式共享时间轴构建、刻度格式化与序列对齐工具。
 */
import type { HistoryPoint } from '@dt/contracts'

const MINUTE_MS = 60_000 // 一分钟毫秒数
const DAY_MS = 86_400_000 // 一天毫秒数

const MONTH_MS = 28 * DAY_MS // 切换为年月刻度的间隔阈值

/** 共享时间轴与对应刻度标签。 */
export interface BucketGrid {
  /** 升序去重的 UTC 毫秒时间戳列表。 */
  stamps: number[]
  /** 与时间戳一一对应的刻度标签。 */
  labels: string[]
}

/**
 * 将数字补足为两位字符串。
 * @param value 待格式化数值
 */
function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * 计算相邻时间戳的最小正间隔。
 * @param stamps 升序时间戳列表
 */
export function stepOf(stamps: readonly number[]): number {
  let step = Number.POSITIVE_INFINITY
  for (let at = 1; at < stamps.length; at += 1) {
    const gap = (stamps[at] ?? 0) - (stamps[at - 1] ?? 0)
    if (gap > 0 && gap < step) step = gap
  }
  return Number.isFinite(step) ? step : 0
}

/**
 * 按时间间隔与跨度格式化刻度文案。
 * @param stampMs UTC 毫秒时间戳
 * @param step 相邻时间戳最小间隔（毫秒）
 * @param spanMs 时间轴总跨度（毫秒）
 */
export function labelOf(stampMs: number, step: number, spanMs: number): string {
  const at = new Date(stampMs)
  if (Number.isNaN(at.getTime())) return ''
  const date = `${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}`
  const clock = `${pad2(at.getHours())}:${pad2(at.getMinutes())}`
  if (step >= MONTH_MS) return `${String(at.getFullYear())}-${date}`
  if (step >= DAY_MS) return date
  if (step > 0 && step < MINUTE_MS) {
    return `${clock}:${pad2(at.getSeconds())}`
  }
  return spanMs > DAY_MS ? `${date} ${clock}` : clock
}

/**
 * 合并多组历史序列为共享时间轴。
 * @param rows 各组历史序列列表
 */
export function buildGrid(
  rows: readonly (readonly HistoryPoint[] | undefined)[],
): BucketGrid {
  const seen = new Set<number>()
  for (const points of rows) {
    for (const point of points ?? []) {
      if (Number.isFinite(point.t)) seen.add(point.t)
    }
  }
  const stamps = [...seen].sort((left, right) => left - right)
  const step = stepOf(stamps)
  const span = (stamps[stamps.length - 1] ?? 0) - (stamps[0] ?? 0)
  return { stamps, labels: stamps.map((at) => labelOf(at, step, span)) }
}

/**
 * 将单组历史序列对齐到共享时间轴。
 * @param stamps 共享时间轴时间戳列表
 * @param points 该组历史序列
 */
export function alignTo(
  stamps: readonly number[],
  points: readonly HistoryPoint[] | undefined,
): (number | null)[] {
  const byStamp = new Map<number, number | null>()
  for (const point of points ?? []) {
    const value = point.v
    byStamp.set(
      point.t,
      typeof value === 'number' && Number.isFinite(value) ? value : null,
    )
  }
  return stamps.map((at) => byStamp.get(at) ?? null)
}
