/** @fileoverview 时刻字段的相对、绝对与留空三种写法及其判定和初值工具。 */

const RELATIVE = /^-\d+(s|m|h|d|w|mo|y)$/ // 相对时间写法匹配规则

/** 三种取值方式。 */
export type MomentMode = 'blank' | 'relative' | 'absolute'

// 相对写法的常用预设选项
export const RELATIVE_PRESETS: readonly { value: string; label: string }[] = [
  { value: '-1d', label: '最近 1 天' },
  { value: '-7d', label: '最近 7 天' },
  { value: '-30d', label: '最近 30 天' },
  { value: '-90d', label: '最近 90 天' },
  { value: '-180d', label: '最近 180 天' },
  { value: '-1y', label: '最近 1 年' },
]

/**
 * 判定时刻文本属于相对、绝对还是留空模式。
 * @param value 时刻文本
 */
export function modeOf(value: string): MomentMode {
  if (value.trim() === '') return 'blank'
  return RELATIVE.test(value.trim()) ? 'relative' : 'absolute'
}

/**
 * 判断文本是否为合法的相对时间写法。
 * @param value 时刻文本
 */
export function isRelative(value: string): boolean {
  return RELATIVE.test(value.trim())
}

/**
 * 返回指定时刻模式的默认初始值。
 * @param mode 目标时刻模式
 */
export function seedFor(mode: MomentMode): string {
  return mode === 'relative' ? '-90d' : ''
}
