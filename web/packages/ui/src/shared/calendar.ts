/** @fileoverview 日历面板的本地时刻拆合、月格排布、范围夹取与时分选项生成。 */
import { localMinuteOf } from './datetime'

const LOCAL_MINUTE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/ // 本地分钟格式匹配规则
const DAYS_PER_WEEK = 7 // 每周天数
const HOURS_PER_DAY = 24 // 每天小时数
const MINUTES_PER_HOUR = 60 // 每小时分钟数

/** 本地时刻拆解后的年月日时分分量。 */
export interface LocalMinuteParts {
  year: number
  /** 月份（1–12）。 */
  month: number
  day: number
  hour: number
  minute: number
}

/** 日历当前展示的年月游标。 */
export interface MonthCursor {
  year: number
  month: number
}

/**
 * 读取正则匹配分组并转为数值。
 * @param found 正则匹配结果
 * @param index 分组下标
 */
function digits(found: RegExpExecArray, index: number): number {
  return Number(found[index] ?? '0')
}

/**
 * 将本地分钟字符串拆解为年月日时分；格式无效时返回 null。
 * @param local 本地分钟字符串
 */
export function splitLocalMinute(local: string): LocalMinuteParts | null {
  const found = LOCAL_MINUTE.exec(local)
  if (found === null) return null
  return {
    year: digits(found, 1),
    month: digits(found, 2),
    day: digits(found, 3),
    hour: digits(found, 4),
    minute: digits(found, 5),
  }
}

/**
 * 将年月日时分合并为归一化后的本地分钟字符串。
 * @param parts 年月日时分分量
 */
export function joinLocalMinute(parts: LocalMinuteParts): string {
  return localMinuteOf(
    new Date(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute),
  )
}

/**
 * 提取本地分钟字符串所属的年月游标；格式无效时返回 null。
 * @param local 本地分钟字符串
 */
export function cursorOf(local: string): MonthCursor | null {
  const parts = splitLocalMinute(local)
  return parts === null ? null : { year: parts.year, month: parts.month }
}

/** 返回当前本地时刻所在的年月游标。 */
export function currentCursor(): MonthCursor {
  const now = new Date()
  return { year: now.getFullYear(), month: now.getMonth() + 1 }
}

/**
 * 按指定月数偏移年月游标。
 * @param cursor 当前年月游标
 * @param delta 偏移月数，负数表示往前
 */
export function shiftMonth(cursor: MonthCursor, delta: number): MonthCursor {
  const moved = new Date(cursor.year, cursor.month - 1 + delta, 1)
  return { year: moved.getFullYear(), month: moved.getMonth() + 1 }
}

/** 日历网格中的单个单元格。 */
export interface MonthCell {
  /** 单元格稳定标识。 */
  key: string
  /** 日期号；补位单元格为 null。 */
  day: number | null
}

/**
 * 生成指定月份的周一起始日历网格，首尾补齐整周。
 * @param cursor 目标年月游标
 */
export function monthCells(cursor: MonthCursor): MonthCell[] {
  const stamp = `${cursor.year}-${cursor.month}`
  const first = new Date(cursor.year, cursor.month - 1, 1)
  const blanks = (first.getDay() + 6) % DAYS_PER_WEEK
  const total = new Date(cursor.year, cursor.month, 0).getDate()
  const cells: MonthCell[] = Array.from({ length: blanks }, (_u, index) => ({
    key: `${stamp}-head${index}`,
    day: null,
  }))
  for (let day = 1; day <= total; day += 1) {
    cells.push({ key: `${stamp}-${day}`, day })
  }
  while (cells.length % DAYS_PER_WEEK !== 0) {
    cells.push({ key: `${stamp}-tail${cells.length}`, day: null })
  }
  return cells
}

/**
 * 将本地分钟取值夹取到给定上下界内。
 * @param local 待夹取的本地时刻
 * @param min 下界，空串表示不限
 * @param max 上界，空串表示不限
 */
export function clampLocal(local: string, min: string, max: string): string {
  if (local === '') return local
  if (min !== '' && local < min) return min
  if (max !== '' && local > max) return max
  return local
}

/**
 * 这一天有没有任何一分钟落在界内。整天都在界外才禁用。
 * @param cursor 年月
 * @param day 几号
 * @param min 下界，空串表示不限
 * @param max 上界，空串表示不限
 */
export function isDaySelectable(
  cursor: MonthCursor,
  day: number,
  min: string,
  max: string,
): boolean {
  const start = joinLocalMinute({ ...cursor, day, hour: 0, minute: 0 })
  const end = joinLocalMinute({ ...cursor, day, hour: 23, minute: 59 })
  if (min !== '' && end < min) return false
  if (max !== '' && start > max) return false
  return true
}

/**
 * 生成从 0 开始的补零计数选项列表。
 * @param total 选项总数
 */
function counting(total: number): { value: string; label: string }[] {
  return Array.from({ length: total }, (_unused, index) => ({
    value: String(index),
    label: String(index).padStart(2, '0'),
  }))
}

/** 生成一天内 00–23 的小时选项列表。 */
export function hourOptions(): { value: string; label: string }[] {
  return counting(HOURS_PER_DAY)
}

/** 生成一小时内 00–59 的分钟选项列表。 */
export function minuteOptions(): { value: string; label: string }[] {
  return counting(MINUTES_PER_HOUR)
}
