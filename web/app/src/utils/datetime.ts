/** @fileoverview 统一的日期时间、相对时间与耗时展示格式化工具。 */

import { formatLocalMinute } from '@dt/ui'

/**
 * 按本地时区格式化完整日期时间字符串。
 * @param value 待格式化的时刻字符串
 * @param empty 缺省值占位文本
 */
export function formatDateTime(value: string | null, empty = '—'): string {
  if (value === null) return empty
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return '—'
  return parsed.toLocaleString('zh-CN', { hour12: false })
}

/**
 * 按本地时区格式化到分钟的日期时间字符串。
 * @param value 待格式化的时刻字符串
 * @param empty 缺省值占位文本
 */
export function formatMinuteStamp(value: string | null, empty = '—'): string {
  if (value === null) return empty
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return '—'
  return formatLocalMinute(parsed.getTime())
}

/**
 * 按本地时区格式化年月日字符串。
 * @param value 待格式化的时刻字符串
 * @param empty 缺省值占位文本
 */
export function formatDay(value: string | null, empty = '—'): string {
  const stamp = formatMinuteStamp(value, empty)
  return stamp === empty || stamp === '—' ? stamp : stamp.slice(0, 10)
}

/**
 * 按本地时区格式化月日短字符串。
 * @param value 待格式化的时刻字符串
 */
export function formatMonthDay(value: string | null): string {
  const day = formatDay(value)
  return day === '—' ? day : day.slice(5)
}

const SECOND_MS = 1000 // 单秒毫秒数
const MINUTE_MS = 60 * SECOND_MS // 单分钟毫秒数
const HOUR_MS = 60 * MINUTE_MS // 单小时毫秒数
const DAY_MS = 24 * HOUR_MS // 单天毫秒数

/**
 * 格式化指定时刻距参考时刻的相对时间文案。
 * @param value 起始时刻字符串
 * @param now 参考当前时刻
 */
export function formatSince(value: string, now: Date = new Date()): string {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return '—'
  const elapsed = now.getTime() - parsed.getTime()
  if (elapsed < MINUTE_MS) return '刚刚'
  if (elapsed < HOUR_MS) return `${Math.floor(elapsed / MINUTE_MS)} 分钟前`
  if (elapsed < DAY_MS) return `${Math.floor(elapsed / HOUR_MS)} 小时前`
  return `${Math.floor(elapsed / DAY_MS)} 天前`
}

/** 获取当前时刻对象。 */
export function nowStamp(): Date {
  return new Date()
}

/**
 * 格式化从起始时刻到参考时刻的秒级耗时文案。
 * @param value 起始时刻字符串
 * @param now 参考当前时刻
 */
export function formatElapsed(value: string, now: Date = new Date()): string {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return '—'
  const seconds = Math.max(
    Math.floor((now.getTime() - parsed.getTime()) / 1000),
    0,
  )
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`
}

/**
 * 格式化指定时刻的本地时分秒文本。
 * @param at 待格式化的时刻对象
 */
export function formatTimeOfDay(at: Date = new Date()): string {
  return at.toLocaleTimeString('zh-CN', { hour12: false })
}

/**
 * 将时刻字符串格式化为本地时分秒文本。
 * @param value 待格式化的时刻字符串
 */
export function formatTimeAt(value: string): string {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return '—'
  return formatTimeOfDay(parsed)
}

/**
 * 格式化指定时刻的本地日期文本。
 * @param at 待格式化的时刻对象
 */
export function formatDate(at: Date = new Date()): string {
  return at.toLocaleDateString('zh-CN')
}

/**
 * 格式化毫秒时间戳为本地完整日期时间文本。
 * @param timestampMs 毫秒时间戳
 */
export function formatTimestampMs(timestampMs: number): string {
  const date = new Date(timestampMs)
  return Number.isNaN(date.getTime()) ? '—' : formatDateTime(date.toISOString())
}
