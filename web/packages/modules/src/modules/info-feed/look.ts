/**
 * @fileoverview 信息流模块的外观解析逻辑，将外观配置转换为样式类名、样式变量、尺寸数值与显示开关。
 */
import type { CSSProperties } from 'vue'

import { readBoolean, readEnum, readNumber } from '../../shared/config'

import {
  FEED_BORDER_STYLE_VALUES,
  FEED_TIME_PLACE_VALUES,
  type FeedBorderStyle,
  type FeedTimePlace,
} from './options'

/** 尺寸配置项的取值区间与默认值。 */
interface SizeBound {
  min: number
  max: number
  fallback: number
}

// 信息流各尺寸项的取值区间与默认值
export const FEED_SIZE_BOUNDS = {
  dotSize: { min: 4, max: 24, fallback: 8 },
  dotGlow: { min: 0, max: 24, fallback: 6 },
  levelSize: { min: 10, max: 32, fallback: 12 },
  timeSize: { min: 10, max: 32, fallback: 12 },
  textSize: { min: 10, max: 32, fallback: 13 },
  rowPadX: { min: 0, max: 24, fallback: 4 },
  rowPadY: { min: 0, max: 24, fallback: 7 },
} as const satisfies Record<string, SizeBound>

/** 信息流块级样式变量名。 */
type IfVarName =
  | '--if-dot-size'
  | '--if-dot-glow'
  | '--if-level-size'
  | '--if-time-size'
  | '--if-text-size'
  | '--if-row-px'
  | '--if-row-py'

/** 信息流块级样式变量映射。 */
export type FeedVars = CSSProperties & Partial<Record<IfVarName, string>>

// 信息流块级样式变量名清单
export const IF_VAR_NAMES: readonly IfVarName[] = [
  '--if-dot-size',
  '--if-dot-glow',
  '--if-level-size',
  '--if-time-size',
  '--if-text-size',
  '--if-row-px',
  '--if-row-py',
]

/** 解析并夹取后的信息流尺寸数值集合。 */
export type FeedNums = Record<keyof typeof FEED_SIZE_BOUNDS, number>

/** 信息流各元素的显示开关。 */
export interface FeedShow {
  /** 是否显示级别圆点。 */
  dot: boolean
  /** 是否显示级别文字。 */
  level: boolean
  /** 是否显示时间列。 */
  time: boolean
}

/** 信息流的外观解析结果。 */
export interface FeedLook {
  classes: string[]
  vars: FeedVars
  nums: FeedNums
  show: FeedShow
  borderStyle: FeedBorderStyle
  timePlace: FeedTimePlace
}

/**
 * 读取并夹取单个尺寸配置项，结果取整并限定在声明区间内。
 * @param raw 配置项原值
 * @param bound 取值区间与默认值
 */
function size(raw: unknown, bound: SizeBound): number {
  const value = Math.round(readNumber(raw, bound.fallback))
  return Math.min(bound.max, Math.max(bound.min, value))
}

/**
 * 解析并夹取信息流全部尺寸项。
 * @param config 节点配置对象
 */
function readNums(config: Record<string, unknown>): FeedNums {
  const bounds = FEED_SIZE_BOUNDS
  return {
    dotSize: size(config.dotSize, bounds.dotSize),
    dotGlow: size(config.dotGlow, bounds.dotGlow),
    levelSize: size(config.levelSize, bounds.levelSize),
    timeSize: size(config.timeSize, bounds.timeSize),
    textSize: size(config.textSize, bounds.textSize),
    rowPadX: size(config.rowPadX, bounds.rowPadX),
    rowPadY: size(config.rowPadY, bounds.rowPadY),
  }
}

/**
 * 生成信息流块级样式变量映射。
 * @param nums 已夹取的尺寸集合
 */
function cssVars(nums: FeedNums): FeedVars {
  return {
    '--if-dot-size': `${nums.dotSize}px`,
    '--if-dot-glow': `${nums.dotGlow}px`,
    '--if-level-size': `${nums.levelSize}px`,
    '--if-time-size': `${nums.timeSize}px`,
    '--if-text-size': `${nums.textSize}px`,
    '--if-row-px': `${nums.rowPadX}px`,
    '--if-row-py': `${nums.rowPadY}px`,
  }
}

/**
 * 读取并解析信息流的外观配置。
 * @param config 节点配置对象
 */
export function readFeedLook(config: Record<string, unknown>): FeedLook {
  const nums = readNums(config)
  const borderStyle = readEnum(
    config.rowBorderStyle,
    FEED_BORDER_STYLE_VALUES,
    'dotted',
  )
  const timePlace = readEnum(config.timePlace, FEED_TIME_PLACE_VALUES, 'right')
  return {
    classes: [
      `if--border-${borderStyle}`,
      `if--time-${timePlace}`,
      ...(readBoolean(config.levelPill) ? ['if--level-pill'] : []),
      ...(readBoolean(config.pulseDanger) ? ['if--pulse-danger'] : []),
    ],
    vars: cssVars(nums),
    nums,
    show: {
      dot: readBoolean(config.showDot, true),
      level: readBoolean(config.showLevel, true),
      time: readBoolean(config.showTime, true),
    },
    borderStyle,
    timePlace,
  }
}
