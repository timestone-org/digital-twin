/** @fileoverview 实时读数、采样时刻与质量状态的表格展示格式化。 */
import type { DtIntent, PointQuality, PointSample } from '@dt/contracts'

/** 表格中单条实时读数的展示信息。 */
export interface SampleLook {
  /** 含单位的读数文本。 */
  text: string
  /** 异常或陈旧状态徽标；正常现值为 null。 */
  badge: string | null
  intent: DtIntent
  /** 采样时刻本地时间字符串。 */
  at: string
  /** 读取失败时的原因说明。 */
  reason: string | null
}

// 采样质量对应的展示文案
const QUALITY_LABELS: Record<PointQuality, string> = {
  good: '',
  uncertain: '质量存疑',
  bad: '质量不可用',
}

/**
 * 返回采样质量对应的中文标签。
 * @param quality 采样质量枚举值
 */
export function qualityLabel(quality: PointQuality): string {
  return QUALITY_LABELS[quality] || '质量良好'
}

// 尚未收到上报时的默认展示对象
const MISSING: SampleLook = {
  text: '—',
  badge: '未上报',
  intent: 'neutral',
  at: '',
  reason: null,
}

const DECIMALS = 2 // 浮点数展示小数位数

/**
 * 将数值格式化为适合表格展示的字符串。
 * @param value 数值读数
 */
function numberText(value: number): string {
  if (!Number.isFinite(value) || Number.isInteger(value)) return String(value)
  return value.toFixed(DECIMALS)
}

/**
 * 将点位值与单位格式化为单行展示文本。
 * @param value 原始读数
 * @param unit 点位单位
 */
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
 * 格式化采样时刻；跨日记录附带月日信息。
 * @param timestampMs 采样时间戳（毫秒）
 * @param nowMs 当前参考时间戳（毫秒）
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
 * 计算单条实时读数在表格中的完整展示属性。
 * @param sample 收到的实时采样；未上报时为 undefined
 * @param unit 点位单位
 * @param nowMs 当前参考时间戳（毫秒）
 * @param isStreamStale 通道是否已处于陈旧状态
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
