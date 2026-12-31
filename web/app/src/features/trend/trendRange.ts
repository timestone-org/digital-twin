/**
 * @fileoverview 趋势图相对时间窗口档位定义、自定义范围校验与 ISO 时间窗口转换工具。
 */

const HOUR_MS = 3_600_000 // 一小时毫秒数

/** 相对时间窗口档位定义。 */
export interface TrendRangePreset {
  value: string
  label: string
  hours: number
}

export const TREND_RANGE_CUSTOM = 'custom' // 自定义时间范围档位标识

// 可选相对时间窗口档位
export const TREND_RANGE_PRESETS: readonly TrendRangePreset[] = [
  { value: '1h', label: '最近 1 小时', hours: 1 },
  { value: '6h', label: '最近 6 小时', hours: 6 },
  { value: '24h', label: '最近 24 小时', hours: 24 },
  { value: '7d', label: '最近 7 天', hours: 24 * 7 },
  { value: '30d', label: '最近 30 天', hours: 24 * 30 },
  { value: TREND_RANGE_CUSTOM, label: '自定义', hours: 0 },
]

export const TREND_RANGE_DEFAULT = '24h' // 默认时间范围档位

/** 具体毫秒起止时间窗口。 */
export interface TrendWindow {
  fromMs: number
  toMs: number
}

/** 界面选中的时间范围取值。 */
export interface TrendRangeValue {
  preset: string
  from: string
  to: string
}

/** 返回初始默认时间范围取值。 */
export function defaultTrendRange(): TrendRangeValue {
  return { preset: TREND_RANGE_DEFAULT, from: '', to: '' }
}

/**
 * 将界面时间范围取值解析为毫秒窗口；无效时返回原因提示。
 * @param range 界面时间范围取值
 * @param nowMs 当前时刻（毫秒），用于相对窗口计算
 */
export function resolveTrendRange(
  range: TrendRangeValue,
  nowMs: number = Date.now(),
): { window: TrendWindow | null; problem: string | null } {
  if (range.preset !== TREND_RANGE_CUSTOM) {
    const preset = TREND_RANGE_PRESETS.find(
      (item) => item.value === range.preset,
    )
    const hours = preset?.hours ?? 24
    return {
      window: { fromMs: nowMs - hours * HOUR_MS, toMs: nowMs },
      problem: null,
    }
  }
  if (range.from === '' || range.to === '') {
    return { window: null, problem: '请选择开始时间和结束时间' }
  }
  const fromMs = Date.parse(range.from)
  const toMs = Date.parse(range.to)
  if (Number.isNaN(fromMs) || Number.isNaN(toMs)) {
    return { window: null, problem: '时间格式无效，请重新选择。' }
  }
  if (fromMs >= toMs) {
    return { window: null, problem: '开始时间必须早于结束时间' }
  }
  return { window: { fromMs, toMs }, problem: null }
}

/**
 * 将毫秒窗口转换为 UTC ISO 时间范围。
 * @param window 毫秒时间窗口
 */
export function toIsoWindow(window: TrendWindow): {
  since: string
  until: string
} {
  return {
    since: new Date(window.fromMs).toISOString(),
    until: new Date(window.toMs).toISOString(),
  }
}

/**
 * 生成以指定记录所在时刻收尾的 24 小时自定义窗口。
 * @param timestamp 目标记录的 UTC 时间字符串
 */
export function rangeEndingAtRecord(timestamp: string): TrendRangeValue {
  const minute = 60_000
  const toMs = (Math.floor(Date.parse(timestamp) / minute) + 1) * minute
  const { since, until } = toIsoWindow({ fromMs: toMs - 24 * HOUR_MS, toMs })
  return { preset: TREND_RANGE_CUSTOM, from: since, to: until }
}
