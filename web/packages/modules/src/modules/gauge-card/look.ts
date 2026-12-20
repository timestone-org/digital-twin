/**
 * @fileoverview gauge-card 外观配置解析：将卡片外观配置归一化为样式类、样式变量、几何参数及网格布局样式。
 */
import type { CSSProperties } from 'vue'

import {
  readArray,
  readEnum,
  readNumber,
  readRecord,
  readText,
  readTrimmedText,
} from '../../shared/config'

import {
  arcPath,
  GAUGE_ARC_SPAN_DEFAULT,
  GAUGE_ARC_SPAN_MAX,
  GAUGE_ARC_SPAN_MIN,
  resolveThickness,
} from './geometry'
import {
  GAUGE_COLUMN_VALUES,
  GAUGE_FILL_STYLE_VALUES,
  GAUGE_INDICATOR_VALUES,
  GAUGE_LABEL_PLACE_VALUES,
  GAUGE_LABEL_TONE_COLORS,
  GAUGE_LABEL_TONE_VALUES,
  GAUGE_LAYOUT_VALUES,
  GAUGE_READOUT_PLACE_VALUES,
  GAUGE_SHAPE_VALUES,
  GAUGE_UNIT_PLACE_VALUES,
  type GaugeColumns,
  type GaugeFillStyle,
  type GaugeIndicator,
  type GaugeLabelPlace,
  type GaugeLayout,
  type GaugeReadoutPlace,
  type GaugeShape,
} from './options'

/** 已收敛的实际网格排布模式。 */
export type GaugeGridLayout = Exclude<GaugeLayout, 'auto'>

// 储罐宽、温度计管宽与球径的可配范围及默认值
export const GAUGE_SIZE_BOUNDS = {
  tankWidth: { min: 16, max: 200, fallback: 56 },
  tubeWidth: { min: 6, max: 60, fallback: 14 },
  bulbSize: { min: 10, max: 96, fallback: 26 },
} as const

// 储罐居中读数描边阴影
const TANK_OUTLINE =
  '0 0 4px var(--surface-sunken), 0 0 8px var(--surface-sunken)'

const AUTO_MIN_COL = 120 // 自适应网格最小列宽

const MAX_PAD = 40 // 间距与内边距上限
const MIN_FONT = 8 // 常规字号下限
const MAX_LABEL_FONT = 48 // 标签字号上限
const MAX_UNIT_FONT = 32 // 单位字号上限
const MAX_VALUE_FONT = 200 // 读数字号上限
const MIN_TICK_FONT = 8 // 刻度字号下限
const MAX_TICK_FONT = 20 // 刻度字号上限
const MAX_GLOW = 24 // 读数辉光上限

/** 仪表卡片模块支持的样式变量名。 */
type GcVarName =
  | '--gc-track-color'
  | '--gc-fill-color'
  | '--gc-thickness'
  | '--gc-tank-w'
  | '--gc-tube-w'
  | '--gc-bulb'
  | '--gc-value-size'
  | '--gc-value-color'
  | '--gc-value-glow'
  | '--gc-unit-size'
  | '--gc-label-size'
  | '--gc-label-color'
  | '--gc-tick-size'
  | '--gc-outline'

/** 仪表卡片注入的样式变量集合。 */
export type GaugeVars = CSSProperties & Partial<Record<GcVarName, string>>

// 仪表卡片样式变量名清单
export const GC_VAR_NAMES: readonly GcVarName[] = [
  '--gc-track-color',
  '--gc-fill-color',
  '--gc-thickness',
  '--gc-tank-w',
  '--gc-tube-w',
  '--gc-bulb',
  '--gc-value-size',
  '--gc-value-color',
  '--gc-value-glow',
  '--gc-unit-size',
  '--gc-label-size',
  '--gc-label-color',
  '--gc-tick-size',
  '--gc-outline',
]

/** 自定义渐变色标项。 */
export interface GaugeColorStop {
  at: number
  color: string
}

/**
 * 解析并按位置排序自定义色标列表；有效色标不足两项时返回空数组。
 * @param raw 原始色标配置数组
 */
export function readColorStops(raw: unknown): GaugeColorStop[] {
  const stops = readArray(raw).flatMap((one) => {
    const row = readRecord(one)
    const color = readText(row.color).trim()
    return color === ''
      ? []
      : [{ at: clamp(readNumber(row.at, 0), 0, 100), color }]
  })
  return stops.length < 2 ? [] : [...stops].sort((a, b) => a.at - b.at)
}

/** 几何渲染参数。 */
export interface GaugeGeometryLook {
  /** 弧形描边宽或条形轨道高度。 */
  thickness: number
  arcSpan: number
  tankWidth: number
  tubeWidth: number
  bulbSize: number
  /** 弧度盘主路径数据。 */
  arcPath: string
}

/** 归一化后的外观尺寸集合。 */
export interface GaugeNums {
  gap: number
  padX: number
  padY: number
  /** 读数字号；0 表示自适应。 */
  valueSize: number
  valueGlow: number
  unitSize: number
  labelSize: number
  tickSize: number
}

/** 仪表卡片的完整外观配置。 */
export interface GaugeLook {
  classes: string[]
  vars: GaugeVars
  nums: GaugeNums
  /** 生效的网格排布模式。 */
  layout: GaugeGridLayout
  shape: GaugeShape
  fillStyle: GaugeFillStyle
  /** 读数指示方式。 */
  indicator: GaugeIndicator
  /** 排序后的自定义色标列表。 */
  colorStops: GaugeColorStop[]
  readoutPlace: GaugeReadoutPlace
  /** 标签相对读数的位置。 */
  labelPlace: GaugeLabelPlace
  geometry: GaugeGeometryLook
  gridStyle: CSSProperties
}

/**
 * 将数值限制在闭区间内。
 * @param value 待限制的数值
 * @param low 下界
 * @param high 上界
 */
function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

/**
 * 按指定范围读取并夹取尺寸值。
 * @param raw 原始尺寸值
 * @param bound 尺寸区间与默认值
 */
function readSize(
  raw: unknown,
  bound: { min: number; max: number; fallback: number },
): number {
  return clamp(readNumber(raw, bound.fallback), bound.min, bound.max)
}

/**
 * 读取并归一化几何参数。
 * @param config 模块配置
 * @param shape 几何形状
 */
function readGeometry(
  config: Record<string, unknown>,
  shape: GaugeShape,
): GaugeGeometryLook {
  const geometry = readRecord(config.geometry)
  const thickness = resolveThickness(shape, readNumber(geometry.thickness, 0))
  const arcSpan = clamp(
    readNumber(geometry.arcSpan, GAUGE_ARC_SPAN_DEFAULT),
    GAUGE_ARC_SPAN_MIN,
    GAUGE_ARC_SPAN_MAX,
  )
  return {
    thickness,
    arcSpan,
    tankWidth: readSize(geometry.tankWidth, GAUGE_SIZE_BOUNDS.tankWidth),
    tubeWidth: readSize(geometry.tubeWidth, GAUGE_SIZE_BOUNDS.tubeWidth),
    bulbSize: readSize(geometry.bulbSize, GAUGE_SIZE_BOUNDS.bulbSize),
    arcPath: arcPath(thickness, arcSpan),
  }
}

/**
 * 读取并夹取外观尺寸配置。
 * @param config 模块配置
 */
function readNums(config: Record<string, unknown>): GaugeNums {
  return {
    gap: clamp(readNumber(config.gap, 10), 0, MAX_PAD),
    padX: clamp(readNumber(config.padX, 10), 0, MAX_PAD),
    padY: clamp(readNumber(config.padY, 6), 0, MAX_PAD),
    valueSize: clamp(readNumber(config.valueSize, 0), 0, MAX_VALUE_FONT),
    valueGlow: clamp(readNumber(config.valueGlow, 0), 0, MAX_GLOW),
    unitSize: clamp(readNumber(config.unitSize, 12), MIN_FONT, MAX_UNIT_FONT),
    labelSize: clamp(
      readNumber(config.labelSize, 12),
      MIN_FONT,
      MAX_LABEL_FONT,
    ),
    tickSize: clamp(
      readNumber(config.tickSize, 10),
      MIN_TICK_FONT,
      MAX_TICK_FONT,
    ),
  }
}

/**
 * 根据配置与仪表数量确定实际排布模式。
 * @param config 模块配置
 * @param count 仪表数量
 */
function resolveLayout(
  config: Record<string, unknown>,
  count: number,
): GaugeGridLayout {
  const layout = readEnum(config.layout, GAUGE_LAYOUT_VALUES, 'auto')
  if (layout !== 'auto') return layout
  return count > 1 ? 'grid' : 'single'
}

/**
 * 生成外层容器的网格布局样式。
 * @param nums 外观尺寸集合
 * @param columns 列数配置
 * @param layout 生效的排布模式
 */
function gridStyle(
  nums: GaugeNums,
  columns: GaugeColumns,
  layout: GaugeGridLayout,
): CSSProperties {
  const template =
    columns === 'auto'
      ? `repeat(auto-fit, minmax(${AUTO_MIN_COL}px, 1fr))`
      : `repeat(${columns}, minmax(0, 1fr))`
  return {
    display: 'grid',
    gridTemplateColumns: layout === 'single' ? 'minmax(0, 1fr)' : template,
    gridAutoRows: 'minmax(0, 1fr)',
    gap: `${nums.gap}px`,
    padding: `${nums.padY}px ${nums.padX}px`,
  }
}

/**
 * 生成几何尺寸对应的样式变量。
 * @param geometry 几何参数
 * @param shape 几何形状
 */
function shapeVars(geometry: GaugeGeometryLook, shape: GaugeShape): GaugeVars {
  const vars: GaugeVars = {
    '--gc-tank-w': `${geometry.tankWidth}px`,
    '--gc-tube-w': `${geometry.tubeWidth}px`,
    '--gc-bulb': `${geometry.bulbSize}px`,
  }
  if (geometry.thickness > 0) {
    vars['--gc-thickness'] = `${geometry.thickness}px`
  }
  if (shape === 'tank') vars['--gc-outline'] = TANK_OUTLINE
  return vars
}

/**
 * 生成文字排版与配色相关的样式变量。
 * @param config 模块配置
 * @param nums 外观尺寸集合
 */
function textVars(config: Record<string, unknown>, nums: GaugeNums): GaugeVars {
  const tone = readEnum(config.labelTone, GAUGE_LABEL_TONE_VALUES, 'secondary')
  const fill = readTrimmedText(config.fillColor)
  const track = readTrimmedText(config.trackColor)
  const value = readTrimmedText(config.valueColor)
  const vars: GaugeVars = {
    '--gc-unit-size': `${nums.unitSize}px`,
    '--gc-label-size': `${nums.labelSize}px`,
    '--gc-label-color': GAUGE_LABEL_TONE_COLORS[tone],
    '--gc-tick-size': `${nums.tickSize}px`,
  }
  if (fill !== '') vars['--gc-fill-color'] = fill
  if (track !== '') vars['--gc-track-color'] = track
  if (value !== '') vars['--gc-value-color'] = value
  if (nums.valueSize > 0) vars['--gc-value-size'] = `${nums.valueSize}px`
  if (nums.valueGlow > 0) vars['--gc-value-glow'] = `${nums.valueGlow}px`
  return vars
}

/** 仪表卡片的核心外观档位集合。 */
interface GaugeModes {
  shape: GaugeShape
  fillStyle: GaugeFillStyle
  indicator: GaugeIndicator
  readoutPlace: GaugeReadoutPlace
}

/**
 * 读取核心外观档位配置。
 * @param config 模块配置
 */
function readModes(config: Record<string, unknown>): GaugeModes {
  return {
    shape: readEnum(config.shape, GAUGE_SHAPE_VALUES, 'arc'),
    fillStyle: readEnum(config.fillStyle, GAUGE_FILL_STYLE_VALUES, 'solid'),
    indicator: readEnum(config.indicator, GAUGE_INDICATOR_VALUES, 'fill'),
    readoutPlace: readEnum(
      config.readoutPlace,
      GAUGE_READOUT_PLACE_VALUES,
      'center',
    ),
  }
}

/**
 * 生成仪表卡片的修饰样式类名列表。
 * @param config 模块配置
 * @param layout 生效的排布模式
 * @param modes 核心外观档位
 */
function classesOf(
  config: Record<string, unknown>,
  layout: GaugeGridLayout,
  modes: GaugeModes,
): string[] {
  return [
    `gc--layout-${layout}`,
    `gc--shape-${modes.shape}`,
    `gc--fill-${modes.fillStyle}`,
    `gc--ind-${modes.indicator}`,
    `gc--read-${modes.readoutPlace}`,
    `gc--unit-${readEnum(config.unitPlace, GAUGE_UNIT_PLACE_VALUES, 'baseline')}`,
  ]
}

/**
 * 从模块配置中解析完整的外观描述。
 * @param config 模块配置
 * @param count 仪表数量
 */
export function readGaugeLook(
  config: Record<string, unknown>,
  count = 0,
): GaugeLook {
  const layout = resolveLayout(config, count)
  const modes = readModes(config)
  const nums = readNums(config)
  const geometry = readGeometry(config, modes.shape)
  const columns = readEnum(config.columns, GAUGE_COLUMN_VALUES, 'auto')
  return {
    classes: classesOf(config, layout, modes),
    vars: { ...textVars(config, nums), ...shapeVars(geometry, modes.shape) },
    nums,
    layout,
    ...modes,
    colorStops: readColorStops(config.colorStops),
    labelPlace: readEnum(config.labelPlace, GAUGE_LABEL_PLACE_VALUES, 'below'),
    geometry,
    gridStyle: gridStyle(nums, columns, layout),
  }
}
