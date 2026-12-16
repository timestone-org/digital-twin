/**
 * @fileoverview 实时读数在表格里怎么显示。
 *
 * 读数保留未上报、取不到、陈旧和正常状态：
 * - **没收到过**：采集侧还没上报过它。空着，不写 0、不写「—」以外的任何值。
 * - **取不到**（`error`）：连原因一起摆出来。
 * - **陈旧**（`stale`）：保留最后读数及其采样时刻，显示陈旧徽标。
 * - **有值**（`ok`）：值与它的**采样时刻**一起摆出来。时刻不许用当前墙钟
 *   顶替——顶替之后每个点位都显示「刚刚」，而那一列正是判断现场还动不动的
 *   唯一依据（runtime-resilience §9）。
 * ⚠ 时刻旧不构成一档状态：订阅只在值变化时回调，一个一天变一次的点位按时刻
 *   判就会每天被标 23 小时，而它的值一直是对的。
 */
import type { DtIntent, PointQuality, PointSample } from '@dt/contracts'

export interface SampleLook {
  /** 值本身，带单位。 */
  text: string
  /** 状态标签；没有状态可说时为 null（正常现值）。 */
  badge: string | null
  intent: DtIntent
  /** 采样时刻的本地时间；没有就是空串。 */
  at: string
  /** 出错原因；没有就是 null。 */
  reason: string | null
}

const QUALITY_LABELS: Record<PointQuality, string> = {
  good: '',
  uncertain: '质量存疑',
  bad: '质量不可用',
}

/** 采样和归档记录的质量文案。 */
export function qualityLabel(quality: PointQuality): string {
  return QUALITY_LABELS[quality] || '质量良好'
}

const MISSING: SampleLook = {
  text: '—',
  badge: '未上报',
  intent: 'neutral',
  at: '',
  reason: null,
}

/** 小数位数。现场的模拟量是 32 位浮点，原样显示会摆出一长串换算噪声。 */
const DECIMALS = 2

/**
 * 数值转成能显示的一段。
 *
 * ⚠ 整数不补小数位：开关量、计数器、状态码都是整数点位，把它们写成 `1.00`
 * 会让人以为那是一个测量值。
 * ⚠ 非有限值原样透出：`toFixed` 会把 NaN 写成 `"NaN"` 而把 Infinity 写成
 * `"Infinity"`，两者都不该冒充成一个读数。
 * @param value 读数
 */
function numberText(value: number): string {
  if (!Number.isFinite(value) || Number.isInteger(value)) return String(value)
  return value.toFixed(DECIMALS)
}

/** 值转成能显示的一行。⚠ `0` / `false` / `''` 都是合法读数，不当成「没有值」。 */
export function formatPointValue(
  value: unknown,
  unit: string | null | undefined,
): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  const body =
    typeof value === 'number'
      ? numberText(value)
      : typeof value === 'string'
        ? value
        : JSON.stringify(value)
  if (body === undefined) return '—'
  return unit === null || unit === undefined || unit === ''
    ? body
    : `${body} ${unit}`
}

/**
 * 采样时刻。⚠ 不是今天的要带上月日：订阅模式下稳定点位的时刻可能是几天前，
 * 只给时分秒会让它看着像刚刚采到的。
 * @param timestampMs 采样时刻
 * @param nowMs 现在
 */
function timeOf(timestampMs: number, nowMs: number): string {
  const at = new Date(timestampMs)
  const time = at.toLocaleTimeString('zh-CN', { hour12: false })
  if (at.toDateString() === new Date(nowMs).toDateString()) return time
  const month = String(at.getMonth() + 1).padStart(2, '0')
  const day = String(at.getDate()).padStart(2, '0')
  return `${month}-${day} ${time}`
}

/**
 * 一条读数的长相。
 * @param sample 收到的读数；没收到过就是 undefined
 * @param unit 点位单位
 * @param nowMs 现在，判断采样是不是今天的
 * @param isStreamStale 实时通道断开或该点缺少心跳
 */
export function formatSample(
  sample: PointSample | undefined,
  unit: string | null | undefined,
  nowMs: number = Date.now(),
  isStreamStale = false,
): SampleLook {
  if (sample === undefined) return MISSING
  if (sample.state === 'error') {
    return {
      text: '—',
      badge: '读取失败',
      intent: 'danger',
      at: '',
      reason: sample.errorMessage,
    }
  }
  const quality = QUALITY_LABELS[sample.quality]
  const isStale = isStreamStale || sample.state === 'stale'
  const badge = [isStale ? '陈旧' : '', quality].filter(Boolean).join(' · ')
  const intent: DtIntent =
    sample.quality === 'bad' ? 'danger' : badge ? 'warning' : 'success'
  return {
    text: formatPointValue(sample.value, unit),
    badge: badge || null,
    intent,
    at: timeOf(sample.timestampMs, nowMs),
    reason: sample.errorMessage ?? null,
  }
}
