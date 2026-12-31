/**
 * @fileoverview 趋势图采样间隔档位选择、可用性校验、截断提示文案与空档值结转纯函数。
 */
import type { HistoryPoint } from '@dt/contracts'

const SECOND = 1000 // 一秒毫秒数
const MINUTE = 60 * SECOND // 一分钟毫秒数
const HOUR = 60 * MINUTE // 一小时毫秒数
const DAY = 24 * HOUR // 一天毫秒数

export const TREND_BUCKET_CAP = 200 // 单次聚合单点位最大桶数上限

const TREND_BUCKET_TARGET = 190 // 自动选档目标桶数上限

export const TREND_BUCKET_AUTO = 'auto' // 自动间隔档位标识

/** 单档采样间隔及其毫秒时长与显示文案。 */
export interface TrendBucket {
  /** 间隔参数取值（如 `15m`）。 */
  value: string
  ms: number
  /** 展示用间隔文案（如「15 分钟」）。 */
  label: string
}

/** 采样间隔下拉选项及其可用性状态。 */
export interface TrendBucketChoice {
  value: string
  label: string
  /** 当前窗口下该档位是否过细而不可选。 */
  isTooFine: boolean
}

// 可选间隔档位表（由细到粗）
const LADDER: readonly TrendBucket[] = [
  { value: '1s', ms: SECOND, label: '1 秒' },
  { value: '2s', ms: 2 * SECOND, label: '2 秒' },
  { value: '5s', ms: 5 * SECOND, label: '5 秒' },
  { value: '10s', ms: 10 * SECOND, label: '10 秒' },
  { value: '15s', ms: 15 * SECOND, label: '15 秒' },
  { value: '30s', ms: 30 * SECOND, label: '30 秒' },
  { value: '1m', ms: MINUTE, label: '1 分钟' },
  { value: '2m', ms: 2 * MINUTE, label: '2 分钟' },
  { value: '5m', ms: 5 * MINUTE, label: '5 分钟' },
  { value: '10m', ms: 10 * MINUTE, label: '10 分钟' },
  { value: '15m', ms: 15 * MINUTE, label: '15 分钟' },
  { value: '30m', ms: 30 * MINUTE, label: '30 分钟' },
  { value: '1h', ms: HOUR, label: '1 小时' },
  { value: '2h', ms: 2 * HOUR, label: '2 小时' },
  { value: '3h', ms: 3 * HOUR, label: '3 小时' },
  { value: '6h', ms: 6 * HOUR, label: '6 小时' },
  { value: '12h', ms: 12 * HOUR, label: '12 小时' },
  { value: '1d', ms: DAY, label: '1 天' },
]

const MAX_AMOUNT = 9999 // 间隔数值最大允许值

/**
 * 选择当前时间窗口允许的最细采样间隔。
 * @param windowMs 时间窗口长度（毫秒）
 */
export function chooseTrendBucket(windowMs: number): TrendBucket {
  const span = Math.max(windowMs, 1)
  const found = LADDER.find((one) => span / one.ms <= TREND_BUCKET_TARGET)
  if (found !== undefined) return found
  const days = Math.min(
    Math.ceil(span / (TREND_BUCKET_TARGET * DAY)),
    MAX_AMOUNT,
  )
  return { value: `${days}d`, ms: days * DAY, label: `${days} 天` }
}

/**
 * 将所选档位解析为当前窗口可用的具体间隔；无效或过细时回落自动档。
 * @param windowMs 时间窗口长度（毫秒）
 * @param wanted 期望档位值
 */
export function resolveTrendBucket(
  windowMs: number,
  wanted: string,
): TrendBucket {
  if (wanted === TREND_BUCKET_AUTO) return chooseTrendBucket(windowMs)
  const found = LADDER.find((one) => one.value === wanted)
  return found !== undefined && !isTooFine(windowMs, found)
    ? found
    : chooseTrendBucket(windowMs)
}

/**
 * 生成当前窗口下的采样间隔选项清单，包含自动档与各档可用标记。
 * @param windowMs 时间窗口长度（毫秒）
 */
export function trendBucketChoices(windowMs: number): TrendBucketChoice[] {
  const auto = chooseTrendBucket(windowMs)
  return [
    {
      value: TREND_BUCKET_AUTO,
      label: `自动（${auto.label}）`,
      isTooFine: false,
    },
    ...LADDER.map((one) => ({
      value: one.value,
      label: one.label,
      isTooFine: isTooFine(windowMs, one),
    })),
  ]
}

/**
 * 判断指定间隔在当前窗口下是否超出目标桶数。
 * @param windowMs 时间窗口长度（毫秒）
 * @param bucket 待检测间隔
 */
function isTooFine(windowMs: number, bucket: TrendBucket): boolean {
  return Math.max(windowMs, 1) / bucket.ms > TREND_BUCKET_TARGET
}

/**
 * 生成聚合结果超出桶数上限时的提示文案。
 * @param bucket 当前使用的采样间隔
 */
export function bucketTruncationHint(bucket: TrendBucket): string {
  return (
    `所选时段按 ${bucket.label} 聚合后超过 ${TREND_BUCKET_CAP} 个区间的上限，` +
    '仅显示查询时段内最早的一批记录。' +
    '如需查看后续记录，请缩小时间范围后重新查询。'
  )
}

/** 空档值结转参数集合。 */
export interface HoldWindow {
  bucketMs: number
  /** 允许保持上一读数的最大时长（毫秒）；0 表示不结转。 */
  holdMs: number
  /** 窗口右端时刻（毫秒）。 */
  toMs: number
}

/**
 * 在允许的保持时长内将空档补齐为上一读数，超出范围的间隙保留断档。
 * @param sorted 按时间升序排列的数据桶
 * @param window 桶宽、保持时长与窗口右端
 */
export function holdBucketValues(
  sorted: readonly HistoryPoint[],
  window: HoldWindow,
): HistoryPoint[] {
  const { bucketMs, holdMs, toMs } = window
  const holdBuckets =
    holdMs > 0 ? Math.max(1, Math.floor(holdMs / bucketMs)) : 0
  const found: HistoryPoint[] = []
  for (const [index, one] of sorted.entries()) {
    found.push(one)
    const next = sorted[index + 1]
    const nextAt = next?.t ?? toMs
    const missing = Math.round((nextAt - one.t) / bucketMs) - 1
    const held = Math.min(Math.max(missing, 0), holdBuckets)
    for (let step = 1; step <= held; step += 1) {
      found.push({ t: one.t + step * bucketMs, v: one.v })
    }
    if (next !== undefined && held < missing) {
      found.push({ t: one.t + (held + 1) * bucketMs, v: null })
    }
  }
  return found
}
