/**
 * @fileoverview 信息流模块的选项表与内置级别样式映射定义，供模块清单与渲染逻辑共用。
 */
import type { ConfigOption } from '@dt/contracts'

import {
  levelColor,
  SEVERITY_RANK,
  THRESHOLD_LEVELS,
  type ThresholdLevel,
} from '../../shared/thresholds'

/**
 * 从选项表提取有效取值列表。
 * @param options 配置选项列表
 */
function valuesOf<T extends string>(
  options: readonly { value: T; label: string }[],
): readonly T[] {
  return options.map((option) => option.value)
}

// 行分隔线线型选项表
export const FEED_BORDER_STYLES = [
  { value: 'dotted', label: '点线' },
  { value: 'dashed', label: '虚线' },
  { value: 'solid', label: '实线' },
  { value: 'none', label: '无' },
] as const satisfies readonly ConfigOption[]

/** 行分隔线线型取值。 */
export type FeedBorderStyle = (typeof FEED_BORDER_STYLES)[number]['value']
export const FEED_BORDER_STYLE_VALUES = valuesOf(FEED_BORDER_STYLES) // 行分隔线线型有效值清单

// 时间位置选项表
export const FEED_TIME_PLACES = [
  { value: 'right', label: '行尾' },
  { value: 'left', label: '行首' },
] as const satisfies readonly ConfigOption[]

/** 时间位置取值。 */
export type FeedTimePlace = (typeof FEED_TIME_PLACES)[number]['value']
export const FEED_TIME_PLACE_VALUES = valuesOf(FEED_TIME_PLACES) // 时间位置有效值清单

/** 单档级别的呈现样式。 */
export interface FeedLevelStyle {
  /** 级别颜色；空串表示使用中性默认色。 */
  color: string
  /** 级别显示文字；空串表示不显示文字。 */
  label: string
  /** 排序权重。 */
  rank: number
}

// 未识别级别的中性默认样式
export const FEED_UNKNOWN_LEVEL: FeedLevelStyle = {
  color: '',
  label: '',
  rank: 0,
}

// 内置级别对应的默认显示文字
export const FEED_LEVEL_LABELS: Record<ThresholdLevel, string> = {
  normal: '正常',
  info: '提示',
  warning: '警告',
  danger: '危险',
}

// 内置级别可匹配的别名词表
export const FEED_LEVEL_ALIASES: Record<ThresholdLevel, readonly string[]> = {
  danger: ['danger', 'red', 'error'],
  warning: ['warning', 'warn', 'yellow'],
  info: ['info', 'blue'],
  normal: ['success', 'normal', 'green'],
}

/**
 * 计算内置级别的排序权重，保证所有内置档高于未识别级别。
 * @param level 阈值严重度级别
 */
function builtinRank(level: ThresholdLevel): number {
  return SEVERITY_RANK[level] + 1
}

/** 生成内置级别别名到样式的映射表。 */
function buildBuiltinLevels(): Record<string, FeedLevelStyle> {
  const table: Record<string, FeedLevelStyle> = {}
  for (const level of THRESHOLD_LEVELS) {
    const style: FeedLevelStyle = {
      color: levelColor(level),
      label: FEED_LEVEL_LABELS[level],
      rank: builtinRank(level),
    }
    for (const key of FEED_LEVEL_ALIASES[level]) table[key] = style
  }
  return table
}

// 归一化级别词到内置样式的映射表
export const FEED_BUILTIN_LEVELS: Record<string, FeedLevelStyle> =
  buildBuiltinLevels()
