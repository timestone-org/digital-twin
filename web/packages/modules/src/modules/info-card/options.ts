/** @fileoverview 信息卡片的排布、外壳、标签、数值、单位、图标、对比及状态选项定义。 */
import type { ConfigOption } from '@dt/contracts'

import type { ThresholdLevel } from '../../shared/thresholds'

/**
 * 从选项列表中提取取值数组。
 * @param options 选项定义列表
 */
function valuesOf<T extends string>(
  options: readonly { value: T; label: string }[],
): readonly T[] {
  return options.map((option) => option.value)
}

export const PERCENT_RAIL_MIN_MAX = 95 // 百分比细轨下限上界

// 卡片排布模式选项
export const CARD_LAYOUTS = [
  { value: 'auto', label: '自动' },
  { value: 'single', label: '单格大字' },
  { value: 'grid', label: '网格' },
] as const satisfies readonly ConfigOption[]

/** 卡片排布模式取值类型。 */
export type CardLayout = (typeof CARD_LAYOUTS)[number]['value']
export const CARD_LAYOUT_VALUES = valuesOf(CARD_LAYOUTS) // 排布模式取值列表

// 网格列数选项
export const CARD_COLUMNS = [
  { value: 'auto', label: '自动' },
  { value: '1', label: '1 列' },
  { value: '2', label: '2 列' },
  { value: '3', label: '3 列' },
  { value: '4', label: '4 列' },
  { value: '5', label: '5 列' },
  { value: '6', label: '6 列' },
] as const satisfies readonly ConfigOption[]

/** 网格列数取值类型。 */
export type CardColumns = (typeof CARD_COLUMNS)[number]['value']
export const CARD_COLUMN_VALUES = valuesOf(CARD_COLUMNS) // 网格列数取值列表

// 指标格外壳样式选项
export const CARD_CELL_SHELLS = [
  { value: 'plain', label: '裸排（无框）' },
  { value: 'card', label: '卡片' },
  { value: 'accent', label: '卡片 + 左色条' },
  { value: 'tile', label: '指标磁贴 · 涨跌胶囊' },
] as const satisfies readonly ConfigOption[]

/** 指标格外壳取值类型。 */
export type CardCellShell = (typeof CARD_CELL_SHELLS)[number]['value']
export const CARD_CELL_SHELL_VALUES = valuesOf(CARD_CELL_SHELLS) // 外壳样式取值列表

// 悬停反馈选项
export const CARD_HOVERS = [
  { value: 'none', label: '无' },
  { value: 'tint', label: '提亮' },
  { value: 'lift', label: '上浮' },
] as const satisfies readonly ConfigOption[]

/** 悬停反馈取值类型。 */
export type CardHover = (typeof CARD_HOVERS)[number]['value']
export const CARD_HOVER_VALUES = valuesOf(CARD_HOVERS) // 悬停反馈取值列表

// 格内横向对齐选项
export const CARD_ALIGNS = [
  { value: 'left', label: '左对齐' },
  { value: 'center', label: '居中' },
  { value: 'right', label: '右对齐' },
] as const satisfies readonly ConfigOption[]

/** 格内横向对齐取值类型。 */
export type CardAlign = (typeof CARD_ALIGNS)[number]['value']
export const CARD_ALIGN_VALUES = valuesOf(CARD_ALIGNS) // 横向对齐取值列表

// 标签相对读数的位置选项
export const CARD_LABEL_PLACES = [
  { value: 'above', label: '读数上方' },
  { value: 'below', label: '读数下方' },
  { value: 'left', label: '读数左侧' },
] as const satisfies readonly ConfigOption[]

/** 标签位置取值类型。 */
export type CardLabelPlace = (typeof CARD_LABEL_PLACES)[number]['value']
export const CARD_LABEL_PLACE_VALUES = valuesOf(CARD_LABEL_PLACES) // 标签位置取值列表

// 标签文字层级选项
export const CARD_LABEL_TONES = [
  { value: 'secondary', label: '次要' },
  { value: 'primary', label: '正文' },
  { value: 'title', label: '标题' },
  { value: 'muted', label: '弱化' },
] as const satisfies readonly ConfigOption[]

/** 标签文字层级取值类型。 */
export type CardLabelTone = (typeof CARD_LABEL_TONES)[number]['value']
export const CARD_LABEL_TONE_VALUES = valuesOf(CARD_LABEL_TONES) // 标签文字层级取值列表

// 标签文字层级对应的主题颜色变量
export const CARD_LABEL_TONE_COLORS: Record<CardLabelTone, string> = {
  secondary: 'var(--text-secondary)',
  primary: 'var(--text-primary)',
  title: 'var(--text-title)',
  muted: 'var(--text-disabled)',
}

// 数值填充方式选项
export const CARD_VALUE_FILLS = [
  { value: 'solid', label: '纯色' },
  { value: 'gradient', label: '渐变文字' },
] as const satisfies readonly ConfigOption[]

/** 数值填充方式取值类型。 */
export type CardValueFill = (typeof CARD_VALUE_FILLS)[number]['value']
export const CARD_VALUE_FILL_VALUES = valuesOf(CARD_VALUE_FILLS) // 数值填充取值列表

// 读数字体选项
export const CARD_VALUE_FONTS = [
  { value: 'digit', label: '数字字体' },
  { value: 'body', label: '正文字体' },
] as const satisfies readonly ConfigOption[]

/** 读数字体取值类型。 */
export type CardValueFont = (typeof CARD_VALUE_FONTS)[number]['value']
export const CARD_VALUE_FONT_VALUES = valuesOf(CARD_VALUE_FONTS) // 读数字体取值列表

// 单位位置选项
export const CARD_UNIT_PLACES = [
  { value: 'baseline', label: '读数右侧' },
  { value: 'attached', label: '紧跟读数' },
] as const satisfies readonly ConfigOption[]

/** 单位位置取值类型。 */
export type CardUnitPlace = (typeof CARD_UNIT_PLACES)[number]['value']
export const CARD_UNIT_PLACE_VALUES = valuesOf(CARD_UNIT_PLACES) // 单位位置取值列表

// 单位文字层级选项
export const CARD_UNIT_TONES = [
  { value: 'secondary', label: '次要' },
  { value: 'muted', label: '弱化' },
  { value: 'primary', label: '正文' },
  { value: 'accent', label: '跟随数值色' },
] as const satisfies readonly ConfigOption[]

/** 单位文字层级取值类型。 */
export type CardUnitTone = (typeof CARD_UNIT_TONES)[number]['value']
export const CARD_UNIT_TONE_VALUES = valuesOf(CARD_UNIT_TONES) // 单位文字层级取值列表

// 单位层级对应的主题颜色变量（accent 由动态数值色接管）
export const CARD_UNIT_TONE_COLORS: Record<CardUnitTone, string> = {
  secondary: 'var(--text-secondary)',
  muted: 'var(--text-disabled)',
  primary: 'var(--text-primary)',
  accent: '',
}

// 图标展示样式选项
export const CARD_ICON_MODES = [
  { value: 'none', label: '不画' },
  { value: 'corner', label: '右上角标' },
  { value: 'badge', label: '图标容器' },
] as const satisfies readonly ConfigOption[]

/** 图标展示样式取值类型。 */
export type CardIconMode = (typeof CARD_ICON_MODES)[number]['value']
export const CARD_ICON_MODE_VALUES = valuesOf(CARD_ICON_MODES) // 图标样式取值列表

// 图标容器方位选项
export const CARD_ICON_POSITIONS = [
  { value: 'left', label: '文字左侧' },
  { value: 'top', label: '文字上方' },
] as const satisfies readonly ConfigOption[]

/** 图标容器方位取值类型。 */
export type CardIconPosition = (typeof CARD_ICON_POSITIONS)[number]['value']
export const CARD_ICON_POSITION_VALUES = valuesOf(CARD_ICON_POSITIONS) // 图标方位取值列表

// 图标容器形状选项
export const CARD_ICON_SHAPES = [
  { value: 'circle', label: '正圆' },
  { value: 'rounded', label: '圆角方' },
  { value: 'square', label: '直角方' },
] as const satisfies readonly ConfigOption[]

/** 图标容器形状取值类型。 */
export type CardIconShape = (typeof CARD_ICON_SHAPES)[number]['value']
export const CARD_ICON_SHAPE_VALUES = valuesOf(CARD_ICON_SHAPES) // 图标形状取值列表

// 图标容器形状对应的圆角值
export const CARD_ICON_RADII: Record<CardIconShape, string> = {
  circle: '50%',
  rounded: 'var(--radius-md)',
  square: '0',
}

// 涨跌对比显示模式选项
export const CARD_COMPARE_MODES = [
  { value: 'percent', label: '百分比' },
  { value: 'delta', label: '绝对差值' },
  { value: 'both', label: '差值 + 百分比' },
] as const satisfies readonly ConfigOption[]

/** 涨跌对比显示模式取值类型。 */
export type CardCompareMode = (typeof CARD_COMPARE_MODES)[number]['value']
export const CARD_COMPARE_MODE_VALUES = valuesOf(CARD_COMPARE_MODES) // 对比模式取值列表

// 状态点显示策略选项
export const CARD_STATUS_DOTS = [
  { value: 'none', label: '不画' },
  { value: 'auto', label: '命中规则时' },
] as const satisfies readonly ConfigOption[]

/** 状态点显示策略取值类型。 */
export type CardStatusDot = (typeof CARD_STATUS_DOTS)[number]['value']
export const CARD_STATUS_DOT_VALUES = valuesOf(CARD_STATUS_DOTS) // 状态点取值列表

// 指标格值类型选项
export const CARD_VALUE_KINDS = [
  { value: 'number', label: '数值' },
  { value: 'boolean', label: '开关量' },
  { value: 'text', label: '文本' },
] as const satisfies readonly ConfigOption[]

/** 指标格值类型取值类型。 */
export type CardValueKind = (typeof CARD_VALUE_KINDS)[number]['value']
export const CARD_VALUE_KIND_VALUES = valuesOf(CARD_VALUE_KINDS) // 格值类型取值列表

// 严重度对应的状态点中文提示词
export const LEVEL_TEXT: Record<ThresholdLevel, string> = {
  normal: '正常',
  info: '提示',
  warning: '警告',
  danger: '危急',
}
