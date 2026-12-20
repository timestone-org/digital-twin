/** @fileoverview 信息卡片外观配置解析纯函数，将配置转换为修饰类、CSS 变量、规范化尺寸与网格布局样式。 */
import type { CSSProperties } from 'vue'

import {
  readArray,
  readEnum,
  readNumber,
  readRecord,
  readTrimmedText,
} from '../../shared/config'
import {
  CARD_ALIGN_VALUES,
  CARD_CELL_SHELL_VALUES,
  CARD_COLUMN_VALUES,
  CARD_HOVER_VALUES,
  CARD_ICON_MODE_VALUES,
  CARD_ICON_POSITION_VALUES,
  CARD_ICON_RADII,
  CARD_ICON_SHAPE_VALUES,
  CARD_LABEL_PLACE_VALUES,
  CARD_LABEL_TONE_COLORS,
  CARD_LABEL_TONE_VALUES,
  CARD_LAYOUT_VALUES,
  CARD_UNIT_PLACE_VALUES,
  CARD_UNIT_TONE_COLORS,
  CARD_UNIT_TONE_VALUES,
  CARD_VALUE_FILL_VALUES,
  CARD_VALUE_FONT_VALUES,
  type CardColumns,
  type CardIconMode,
  type CardIconPosition,
  type CardLabelPlace,
  type CardLayout,
} from './options'

/** 已收敛的具体排布类型。 */
export type CardGridLayout = Exclude<CardLayout, 'auto'>

// 渐变文字默认色标列表
export const CARD_VALUE_STOPS = [
  'var(--accent-secondary)',
  'var(--accent-primary)',
] as const

const DEFAULT_VALUE_COLOR = 'var(--accent-primary)' // 数值默认纯色

// 图标容器默认渐变起点色
const ICON_BG_FROM =
  'color-mix(in srgb, var(--accent-primary) 26%, transparent)'
const ICON_BG_TO = 'color-mix(in srgb, var(--accent-primary) 8%, transparent)' // 图标容器默认渐变终点色
const ICON_BORDER = 'color-mix(in srgb, var(--accent-primary) 35%, transparent)' // 图标容器默认描边色
const ICON_GLOW = 'color-mix(in srgb, var(--accent-primary) 45%, transparent)' // 图标容器默认发光色

const AUTO_MIN_COL = 120 // 自适应网格最小列宽（像素）

const MAX_PAD = 40 // 间距与内边距上限（像素）
const MIN_FONT = 8 // 文本字号下限（像素）
const MAX_LABEL_FONT = 48 // 标签字号上限（像素）
const MAX_UNIT_FONT = 32 // 单位字号上限（像素）
const MAX_VALUE_FONT = 200 // 读数字号上限（像素）
const MAX_GLOW = 24 // 发光半径上限（像素）
const MIN_ICON = 16 // 图标直径下限（像素）
const MAX_ICON = 96 // 图标直径上限（像素）
const MIN_ICON_FONT = 8 // emoji 字号下限（像素）
const MAX_ICON_FONT = 48 // emoji 字号上限（像素）
const MIN_OPACITY = 0.2 // 透明度下限
const OPAQUE = 1 // 完全不透明值
const DEGREES = 360 // 角度归一周期

/** 信息卡片块级 CSS 变量名联合类型。 */
type IcVarName =
  | '--ic-cell-px'
  | '--ic-cell-py'
  | '--ic-label-size'
  | '--ic-label-color'
  | '--ic-label-opacity'
  | '--ic-value-size'
  | '--ic-value-color'
  | '--ic-value-glow'
  | '--ic-value-gradient'
  | '--ic-unit-size'
  | '--ic-unit-color'
  | '--ic-unit-opacity'
  | '--ic-icon-size'
  | '--ic-icon-radius'
  | '--ic-icon-bg'
  | '--ic-icon-border'
  | '--ic-icon-glow'
  | '--ic-icon-font'
  | '--ic-icon-gap'
  | '--ic-icon-opacity'

/** 信息卡片块级 CSS 变量集合。 */
export type CardVars = CSSProperties & Partial<Record<IcVarName, string>>

// 信息卡片块级 CSS 变量名列表
export const IC_VAR_NAMES: readonly IcVarName[] = [
  '--ic-cell-px',
  '--ic-cell-py',
  '--ic-label-size',
  '--ic-label-color',
  '--ic-label-opacity',
  '--ic-value-size',
  '--ic-value-color',
  '--ic-value-glow',
  '--ic-value-gradient',
  '--ic-unit-size',
  '--ic-unit-color',
  '--ic-unit-opacity',
  '--ic-icon-size',
  '--ic-icon-radius',
  '--ic-icon-bg',
  '--ic-icon-border',
  '--ic-icon-glow',
  '--ic-icon-font',
  '--ic-icon-gap',
  '--ic-icon-opacity',
]

/** 图标展示模式与方位配置。 */
export interface CardIconLook {
  /** 图标展示模式。 */
  mode: CardIconMode
  /** 图标容器相对文字的方位。 */
  position: CardIconPosition
}

/** 归一化并夹取后的尺寸与透明度参数。 */
export interface CardNums {
  gapX: number
  gapY: number
  padX: number
  padY: number
  cellPadX: number
  cellPadY: number
  labelSize: number
  labelOpacity: number
  /** 读数字号；0 表示自适应。 */
  valueSize: number
  valueGlow: number
  unitSize: number
  unitOpacity: number
  iconSize: number
  iconGlow: number
  iconFont: number
  iconGap: number
  iconOpacity: number
}

/** 信息卡片整体外观计算结果。 */
export interface CardLook {
  /** 外观修饰类名列表。 */
  classes: string[]
  /** 块级 CSS 变量。 */
  vars: CardVars
  /** 归一化后的数值参数。 */
  nums: CardNums
  /** 收敛后的排布模式。 */
  layout: CardGridLayout
  /** 标签位置档位。 */
  labelPlace: CardLabelPlace
  /** 图标外观配置。 */
  icon: CardIconLook
  /** 网格容器样式。 */
  gridStyle: CSSProperties
}

/**
 * 将数值限制在闭区间内。
 * @param value 待限制数值
 * @param low 下限
 * @param high 上限
 */
function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

/**
 * 将角度归一到 [0, 360) 区间。
 * @param raw 原始角度值
 * @param fallback 非有限数时的回退角度
 */
function normalizeAngle(raw: unknown, fallback: number): number {
  return ((readNumber(raw, fallback) % DEGREES) + DEGREES) % DEGREES
}

/**
 * 提取有效渐变色标，不足两个时回落默认色标。
 * @param raw 渐变色标数组原始值
 */
function valueStops(raw: unknown): string[] {
  const stops = readArray(raw)
    .map((row) => readTrimmedText(readRecord(row).color))
    .filter((color) => color !== '')
  return stops.length >= 2 ? stops : [...CARD_VALUE_STOPS]
}

/**
 * 构建数值文字渐变样式值。
 * @param config 节点配置对象
 */
function valueGradient(config: Record<string, unknown>): string {
  const angle = normalizeAngle(config.gradientAngle, 0)
  return `linear-gradient(${angle}deg, ${valueStops(config.valueGradient).join(', ')})`
}

/**
 * 构建图标容器背景渐变样式值。
 * @param icon 图标配置对象
 */
function iconBackground(icon: Record<string, unknown>): string {
  const from = readTrimmedText(icon.bgFrom) || ICON_BG_FROM
  const to = readTrimmedText(icon.bgTo) || ICON_BG_TO
  return `linear-gradient(${normalizeAngle(icon.bgAngle, 135)}deg, ${from}, ${to})`
}

/**
 * 解析并收敛卡片排布模式。
 * @param config 节点配置对象
 * @param count 实际指标格数量
 */
function resolveLayout(
  config: Record<string, unknown>,
  count: number,
): CardGridLayout {
  const layout = readEnum(config.layout, CARD_LAYOUT_VALUES, 'auto')
  if (layout !== 'auto') return layout
  return count > 1 ? 'grid' : 'single'
}

/**
 * 生成外层网格容器样式。
 * @param nums 归一化后的尺寸参数
 * @param columns 列数配置档位
 * @param layout 收敛后的排布模式
 */
function gridStyle(
  nums: CardNums,
  columns: CardColumns,
  layout: CardGridLayout,
): CSSProperties {
  const template =
    columns === 'auto'
      ? `repeat(auto-fit, minmax(${AUTO_MIN_COL}px, 1fr))`
      : `repeat(${columns}, minmax(0, 1fr))`
  return {
    display: 'grid',
    gridTemplateColumns: layout === 'single' ? 'minmax(0, 1fr)' : template,
    gridAutoRows: 'minmax(0, 1fr)',
    gap: `${nums.gapY}px ${nums.gapX}px`,
    padding: `${nums.padY}px ${nums.padX}px`,
  }
}

/**
 * 解析并夹取卡片全部尺寸与透明度参数。
 * @param config 节点配置对象
 */
function readNums(config: Record<string, unknown>): CardNums {
  const icon = readRecord(config.icon)
  const unit = readRecord(config.unit)
  return {
    gapX: clamp(readNumber(config.gapX, 10), 0, MAX_PAD),
    gapY: clamp(readNumber(config.gapY, 10), 0, MAX_PAD),
    padX: clamp(readNumber(config.padX, 10), 0, MAX_PAD),
    padY: clamp(readNumber(config.padY, 6), 0, MAX_PAD),
    cellPadX: clamp(readNumber(config.cellPadX, 12), 0, MAX_PAD),
    cellPadY: clamp(readNumber(config.cellPadY, 8), 0, MAX_PAD),
    labelSize: clamp(
      readNumber(config.labelSize, 12),
      MIN_FONT,
      MAX_LABEL_FONT,
    ),
    labelOpacity: clamp(
      readNumber(config.labelOpacity, OPAQUE),
      MIN_OPACITY,
      OPAQUE,
    ),
    valueSize: clamp(readNumber(config.valueSize, 0), 0, MAX_VALUE_FONT),
    valueGlow: clamp(readNumber(config.valueGlow, 0), 0, MAX_GLOW),
    unitSize: clamp(readNumber(unit.size, 12), MIN_FONT, MAX_UNIT_FONT),
    unitOpacity: clamp(readNumber(unit.opacity, OPAQUE), MIN_OPACITY, OPAQUE),
    iconSize: clamp(readNumber(icon.size, 20), MIN_ICON, MAX_ICON),
    iconGlow: clamp(readNumber(icon.glow, 8), 0, MAX_GLOW),
    iconFont: clamp(
      readNumber(icon.fontSize, 18),
      MIN_ICON_FONT,
      MAX_ICON_FONT,
    ),
    iconGap: clamp(readNumber(icon.gap, 10), 0, MAX_PAD),
    iconOpacity: clamp(readNumber(icon.opacity, OPAQUE), MIN_OPACITY, OPAQUE),
  }
}

/**
 * 构建格内边距与文本相关的 CSS 变量。
 * @param config 节点配置对象
 * @param nums 归一化后的尺寸参数
 */
function textVars(config: Record<string, unknown>, nums: CardNums): CardVars {
  const tone = readEnum(config.labelTone, CARD_LABEL_TONE_VALUES, 'secondary')
  const unitTone = readEnum(
    readRecord(config.unit).tone,
    CARD_UNIT_TONE_VALUES,
    'secondary',
  )
  const vars: CardVars = {
    '--ic-cell-px': `${nums.cellPadX}px`,
    '--ic-cell-py': `${nums.cellPadY}px`,
    '--ic-label-size': `${nums.labelSize}px`,
    '--ic-label-color': CARD_LABEL_TONE_COLORS[tone],
    '--ic-label-opacity': `${nums.labelOpacity}`,
    '--ic-value-color':
      readTrimmedText(config.valueColor) || DEFAULT_VALUE_COLOR,
    '--ic-unit-size': `${nums.unitSize}px`,
    '--ic-unit-opacity': `${nums.unitOpacity}`,
  }
  if (nums.valueSize > 0) vars['--ic-value-size'] = `${nums.valueSize}px`
  if (nums.valueGlow > 0) vars['--ic-value-glow'] = `${nums.valueGlow}px`
  if (readEnum(config.valueFill, CARD_VALUE_FILL_VALUES, 'solid') !== 'solid') {
    vars['--ic-value-gradient'] = valueGradient(config)
  }
  if (CARD_UNIT_TONE_COLORS[unitTone] !== '') {
    vars['--ic-unit-color'] = CARD_UNIT_TONE_COLORS[unitTone]
  }
  return vars
}

/**
 * 构建图标容器相关的 CSS 变量；未启用图标时返回空对象。
 * @param config 节点配置对象
 * @param nums 归一化后的尺寸参数
 */
function iconVars(config: Record<string, unknown>, nums: CardNums): CardVars {
  const icon = readRecord(config.icon)
  if (readEnum(icon.mode, CARD_ICON_MODE_VALUES, 'none') === 'none') return {}
  const shape = readEnum(icon.shape, CARD_ICON_SHAPE_VALUES, 'circle')
  return {
    '--ic-icon-size': `${nums.iconSize}px`,
    '--ic-icon-radius': CARD_ICON_RADII[shape],
    '--ic-icon-bg': iconBackground(icon),
    '--ic-icon-border': readTrimmedText(icon.borderColor) || ICON_BORDER,
    '--ic-icon-glow': `0 0 ${nums.iconGlow}px ${ICON_GLOW}`,
    '--ic-icon-font': `${nums.iconFont}px`,
    '--ic-icon-gap': `${nums.iconGap}px`,
    '--ic-icon-opacity': `${nums.iconOpacity}`,
  }
}

/**
 * 生成卡片与各指标格共用的外观修饰类名列表。
 * @param config 节点配置对象
 * @param layout 收敛后的排布模式
 */
function classesOf(
  config: Record<string, unknown>,
  layout: CardGridLayout,
): string[] {
  const icon = readRecord(config.icon)
  const unit = readRecord(config.unit)
  const classes = [
    `ic--layout-${layout}`,
    `ic--shell-${readEnum(config.cellShell, CARD_CELL_SHELL_VALUES, 'plain')}`,
    `ic--hover-${readEnum(config.hover, CARD_HOVER_VALUES, 'none')}`,
    `ic--align-${readEnum(config.align, CARD_ALIGN_VALUES, 'center')}`,
    `ic--icon-${readEnum(icon.mode, CARD_ICON_MODE_VALUES, 'none')}`,
    `ic--icon-at-${readEnum(icon.position, CARD_ICON_POSITION_VALUES, 'left')}`,
    `ic--unit-${readEnum(unit.place, CARD_UNIT_PLACE_VALUES, 'baseline')}`,
    `ic--font-${readEnum(config.valueFont, CARD_VALUE_FONT_VALUES, 'digit')}`,
  ]
  if (readEnum(unit.tone, CARD_UNIT_TONE_VALUES, 'secondary') === 'accent') {
    classes.push('ic--unit-tone-accent')
  }
  return classes
}

/**
 * 解析信息卡片整体外观配置。
 * @param config 节点配置对象
 * @param count 实际指标格数量
 */
export function readCardLook(
  config: Record<string, unknown>,
  count = 0,
): CardLook {
  const layout = resolveLayout(config, count)
  const nums = readNums(config)
  const icon = readRecord(config.icon)
  const columns = readEnum(config.columns, CARD_COLUMN_VALUES, 'auto')
  return {
    classes: classesOf(config, layout),
    vars: { ...textVars(config, nums), ...iconVars(config, nums) },
    nums,
    layout,
    labelPlace: readEnum(config.labelPlace, CARD_LABEL_PLACE_VALUES, 'above'),
    icon: {
      mode: readEnum(icon.mode, CARD_ICON_MODE_VALUES, 'none'),
      position: readEnum(icon.position, CARD_ICON_POSITION_VALUES, 'left'),
    },
    gridStyle: gridStyle(nums, columns, layout),
  }
}
