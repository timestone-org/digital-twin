/** @fileoverview 页签栏配置到渲染规格（页签项、选中位置、样式类与 CSS 变量）的转换。 */
import type { CSSProperties } from 'vue'

import {
  readArray,
  readBoolean,
  readEnum,
  readNumber,
  readRecord,
  readText,
  readTrimmedText,
} from '../../shared/config'
import {
  TABS_ALIGN_VALUES,
  TABS_HOVER_VALUES,
  TABS_ICON_VALUES,
  TABS_INDICATOR_VALUES,
  TABS_ITEM_ALIGN_VALUES,
  TABS_ORIENTATION_VALUES,
  TABS_PRESS_VALUES,
  TABS_SHAPE_VALUES,
  TABS_SIZING_VALUES,
  TABS_TONE_COLORS,
  TABS_TONE_VALUES,
  TABS_VALIGN_VALUES,
  TABS_VARIANT_VALUES,
  type TabsShape,
  type TabsToneColors,
} from './options'

export const TABS_ITEM_LABEL_DEFAULT = '页签' // 未配置文案时的默认页签标题

const PILL_RADIUS_PX = 999 // 胶囊轮廓圆角像素值

const ICON_TO_FONT_RATIO = 1.1 // 图标字号跟随文字时的缩放比例

const FIRST_INDEX = 1 // 配置层默认选中项的 1 基起始值

// 水平对齐方式到 flex 主轴值映射
const JUSTIFY = {
  left: 'flex-start',
  center: 'center',
  right: 'flex-end',
} as const

// 垂直对齐方式到 flex 交叉轴值映射
const ALIGN_ITEMS = {
  top: 'flex-start',
  center: 'center',
  bottom: 'flex-end',
} as const

/** 页签栏 CSS 变量名。 */
type TabsVarName =
  | '--tab-accent'
  | '--tab-on'
  | '--tab-text'
  | '--tab-active-text'
  | '--tab-track'
  | '--tab-radius'
  | '--tab-item-radius'
  | '--tab-cut'
  | '--tab-border-w'
  | '--tab-font-size'
  | '--tab-weight'
  | '--tab-active-weight'
  | '--tab-tracking'
  | '--tab-gap'
  | '--tab-px'
  | '--tab-py'
  | '--tab-pad'
  | '--tab-glow'
  | '--tab-ind'

/** 页签栏 CSS 变量样式集合。 */
export type TabsVars = CSSProperties & Partial<Record<TabsVarName, string>>

// 页签栏 CSS 变量名清单
export const TABS_VAR_NAMES: readonly TabsVarName[] = [
  '--tab-accent',
  '--tab-on',
  '--tab-text',
  '--tab-active-text',
  '--tab-track',
  '--tab-radius',
  '--tab-item-radius',
  '--tab-cut',
  '--tab-border-w',
  '--tab-font-size',
  '--tab-weight',
  '--tab-active-weight',
  '--tab-tracking',
  '--tab-gap',
  '--tab-px',
  '--tab-py',
  '--tab-pad',
  '--tab-glow',
  '--tab-ind',
]

/** 单个页签的渲染视图数据。 */
export interface TabView {
  key: string
  label: string
  icon: string
  emitValue: string
  isDisabled: boolean
}

/** 整条页签栏的渲染规格。 */
export interface TabsSpec {
  items: TabView[]
  activeAt: number
  iconSize: number
  classes: string[]
  vars: TabsVars
  hostStyle: CSSProperties
}

/**
 * 将数值限制在指定闭区间内。
 * @param value 待限制的数值
 * @param low 下界
 * @param high 上界
 */
function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

/**
 * 解析当前配置的主色与前景文字色。
 * @param config 模块配置对象
 */
function toneColors(config: Record<string, unknown>): TabsToneColors {
  const tone = readEnum(config.tone, TABS_TONE_VALUES, 'primary')
  if (tone !== 'custom') return TABS_TONE_COLORS[tone]
  const accent = readTrimmedText(config.accent)
  return {
    accent: accent === '' ? 'var(--accent-primary)' : accent,
    on: 'var(--text-inverse)',
  }
}

/**
 * 解析页签轮廓类型及对应的圆角与切角尺寸。
 * @param config 模块配置对象
 */
function cornerOf(config: Record<string, unknown>): {
  shape: TabsShape
  radius: number
  cut: number
} {
  const shape = readEnum(config.shape, TABS_SHAPE_VALUES, 'rounded')
  const size = clamp(readNumber(config.itemRadius, 6), 0, 40)
  if (shape === 'pill') return { shape, radius: PILL_RADIUS_PX, cut: 0 }
  if (shape === 'sharp') return { shape, radius: 0, cut: 0 }
  if (shape === 'cut') return { shape, radius: 0, cut: size }
  return { shape, radius: size, cut: 0 }
}

/**
 * 读取并限制页签文字字号。
 * @param config 模块配置对象
 */
function fontSizeOf(config: Record<string, unknown>): number {
  return clamp(readNumber(config.fontSize, 14), 8, 64)
}

/**
 * 计算页签图标像素尺寸。
 * @param config 模块配置对象
 */
function iconSizeOf(config: Record<string, unknown>): number {
  const configured = clamp(readNumber(config.iconSize, 0), 0, 64)
  if (configured > 0) return Math.round(configured)
  return Math.round(fontSizeOf(config) * ICON_TO_FONT_RATIO)
}

/**
 * 将单条原始页签配置归一化为页签视图。
 * @param raw 原始页签配置
 * @param index 页签下标
 */
function readItem(raw: unknown, index: number): TabView {
  const row = readRecord(raw)
  const fallback = `${TABS_ITEM_LABEL_DEFAULT} ${index + 1}`
  const configured = readText(row.label)
  const label = configured.trim() === '' ? fallback : configured
  return {
    key: `${index}:${label}`,
    label,
    icon: readEnum(row.icon, TABS_ICON_VALUES, ''),
    emitValue: readTrimmedText(row.emitValue),
    isDisabled: readBoolean(row.disabled),
  }
}

/**
 * 读取并归一化全部页签配置项。
 * @param config 模块配置对象
 */
function readItems(config: Record<string, unknown>): TabView[] {
  return readArray(config.items).map(readItem)
}

/**
 * 计算默认选中页签的 0 基下标。
 * @param config 模块配置对象
 * @param count 实际页签数量
 */
function activeAtOf(config: Record<string, unknown>, count: number): number {
  const configured = readNumber(config.activeIndex, FIRST_INDEX)
  return clamp(Math.round(configured) - FIRST_INDEX, 0, Math.max(0, count - 1))
}

/**
 * 根据当前联动值查找匹配页签的下标。
 * @param items 归一化页签列表
 * @param activeValue 当前激活的联动值
 */
export function boundTabIndex(
  items: readonly TabView[],
  activeValue: string,
): number {
  return activeValue === ''
    ? -1
    : items.findIndex((tab) => tab.emitValue === activeValue)
}

/**
 * 解析页签栏初始高亮项对应的联动值。
 * @param config 模块配置对象
 * @param activeValue 当前激活的联动值
 */
export function initialTabSelection(
  config: Record<string, unknown>,
  activeValue: string,
): string | undefined {
  const items = readItems(config)
  const bound = boundTabIndex(items, activeValue)
  const value =
    items[bound >= 0 ? bound : activeAtOf(config, items.length)]?.emitValue
  return value === '' ? undefined : value
}

/**
 * 生成页签栏所需的 CSS 自定义属性集合。
 * @param config 模块配置对象
 */
function cssVars(config: Record<string, unknown>): TabsVars {
  const colors = toneColors(config)
  const corner = cornerOf(config)
  const vars: TabsVars = {
    '--tab-accent': colors.accent,
    '--tab-on': colors.on,
    '--tab-radius': `${clamp(readNumber(config.trackRadius, 10), 0, 40)}px`,
    '--tab-item-radius': `${corner.radius}px`,
    '--tab-cut': `${corner.cut}px`,
    '--tab-border-w': `${clamp(readNumber(config.borderWidth, 1), 0, 4)}px`,
    '--tab-font-size': `${fontSizeOf(config)}px`,
    '--tab-weight': `${clamp(readNumber(config.fontWeight, 500), 100, 900)}`,
    '--tab-tracking': `${clamp(readNumber(config.letterSpacing, 0), 0, 20)}px`,
    '--tab-gap': `${clamp(readNumber(config.gap, 4), 0, 40)}px`,
    '--tab-px': `${clamp(readNumber(config.itemPaddingX, 16), 0, 64)}px`,
    '--tab-py': `${clamp(readNumber(config.itemPaddingY, 8), 0, 48)}px`,
    '--tab-pad': `${clamp(readNumber(config.trackPadding, 3), 0, 32)}px`,
    '--tab-ind': `${clamp(readNumber(config.indicatorSize, 2), 1, 12)}px`,
  }
  const textColor = readTrimmedText(config.textColor)
  if (textColor !== '') vars['--tab-text'] = textColor
  const activeTextColor = readTrimmedText(config.activeTextColor)
  if (activeTextColor !== '') vars['--tab-active-text'] = activeTextColor
  const trackColor = readTrimmedText(config.trackColor)
  if (trackColor !== '') vars['--tab-track'] = trackColor
  const activeWeight = clamp(readNumber(config.activeFontWeight, 0), 0, 900)
  if (activeWeight > 0) vars['--tab-active-weight'] = `${activeWeight}`
  if (readBoolean(config.glow)) {
    vars['--tab-glow'] = `${clamp(readNumber(config.glowRadius, 12), 0, 40)}px`
  }
  return vars
}

/**
 * 生成页签栏根节点的样式修饰类名列表。
 * @param config 模块配置对象
 */
function classesOf(config: Record<string, unknown>): string[] {
  const classes = [
    `dt-tabs--${readEnum(config.variant, TABS_VARIANT_VALUES, 'track')}`,
    `dt-tabs--shape-${cornerOf(config).shape}`,
    `dt-tabs--${readEnum(config.orientation, TABS_ORIENTATION_VALUES, 'row')}`,
    `dt-tabs--ind-${readEnum(config.indicator, TABS_INDICATOR_VALUES, 'bar')}`,
    `dt-tabs--just-${readEnum(config.itemAlign, TABS_ITEM_ALIGN_VALUES, 'center')}`,
    `dt-tabs--hover-${readEnum(config.hover, TABS_HOVER_VALUES, 'tint')}`,
    `dt-tabs--press-${readEnum(config.press, TABS_PRESS_VALUES, 'none')}`,
  ]
  if (readEnum(config.sizing, TABS_SIZING_VALUES, 'fill') === 'fill') {
    classes.push('dt-tabs--fill')
  }
  if (readBoolean(config.stretch, true)) classes.push('dt-tabs--stretch')
  if (readBoolean(config.divider)) classes.push('dt-tabs--divider')
  if (readBoolean(config.glow)) classes.push('dt-tabs--glow')
  return classes
}

/**
 * 生成外层容器的对齐样式。
 * @param config 模块配置对象
 */
function hostStyle(config: Record<string, unknown>): CSSProperties {
  if (readEnum(config.sizing, TABS_SIZING_VALUES, 'fill') === 'fill') {
    return { justifyContent: 'flex-start', alignItems: 'stretch' }
  }
  return {
    justifyContent:
      JUSTIFY[readEnum(config.align, TABS_ALIGN_VALUES, 'center')],
    alignItems:
      ALIGN_ITEMS[readEnum(config.vAlign, TABS_VALIGN_VALUES, 'center')],
  }
}

/**
 * 解析并生成完整的页签栏渲染规格。
 * @param config 模块配置对象
 */
export function readTabsSpec(config: Record<string, unknown>): TabsSpec {
  const items = readItems(config)
  return {
    items,
    activeAt: activeAtOf(config, items.length),
    iconSize: iconSizeOf(config),
    classes: classesOf(config),
    vars: cssVars(config),
    hostStyle: hostStyle(config),
  }
}
