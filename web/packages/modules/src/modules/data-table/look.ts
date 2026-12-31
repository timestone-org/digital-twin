/**
 * @fileoverview 数据表格外观解析函数，负责将配置转换为样式类名、样式变量、尺寸数值与表头信息。
 */
import type { CSSProperties } from 'vue'

import {
  readBoolean,
  readEnum,
  readNumber,
  readTrimmedText,
} from '../../shared/config'
import {
  TABLE_DENSITY_PAD,
  TABLE_DENSITY_VALUES,
  TABLE_FONT_MAX,
  TABLE_FONT_MIN,
  TABLE_GRID_LINE_VALUES,
  TABLE_TONE_COLORS,
  TABLE_TONE_VALUES,
  type TableDensity,
  type TableGridLine,
} from './options'

export const NAME_HEADER_DEFAULT = '名称' // 行名列默认表头文案

const HEAD_SIZE_DEFAULT = 12 // 表头默认字号
const NAME_SIZE_DEFAULT = 13 // 行名默认字号
const VALUE_SIZE_DEFAULT = 14 // 读数默认字号

const BLOCK_PAD_X = 4 // 表格水平内边距（px）
const BLOCK_PAD_Y = 2 // 表格垂直内边距（px）

const COLUMN_GAP = 8 // 表格列间距（px）

/** 数据表格支持的自定义样式变量名联合。 */
type DtbVarName =
  | '--dtb-cols-tpl'
  | '--dtb-pad-x'
  | '--dtb-pad-y'
  | '--dtb-cell-px'
  | '--dtb-cell-py'
  | '--dtb-col-gap'
  | '--dtb-head-size'
  | '--dtb-head-color'
  | '--dtb-name-size'
  | '--dtb-name-color'
  | '--dtb-value-size'
  | '--dtb-value-color'

/** 数据表格的样式属性与自定义变量集合。 */
export type TableVars = CSSProperties & Partial<Record<DtbVarName, string>>

// 数据表格自定义样式变量名清单
export const DTB_VAR_NAMES: readonly DtbVarName[] = [
  '--dtb-cols-tpl',
  '--dtb-pad-x',
  '--dtb-pad-y',
  '--dtb-cell-px',
  '--dtb-cell-py',
  '--dtb-col-gap',
  '--dtb-head-size',
  '--dtb-head-color',
  '--dtb-name-size',
  '--dtb-name-color',
  '--dtb-value-size',
  '--dtb-value-color',
]

/** 解析后的表格字号与单元格间距数值。 */
export interface TableNums {
  headSize: number
  nameSize: number
  valueSize: number
  cellPadY: number
}

/** 表格表头显示形态。 */
export interface TableHeader {
  show: boolean
  sticky: boolean
  name: string
}

/** 表格完整外观解析结果。 */
export interface TableLook {
  classes: string[]
  vars: TableVars
  nums: TableNums
  header: TableHeader
  density: TableDensity
  gridLines: TableGridLine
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
 * 读取并限制字号配置到合法区间。
 * @param raw 原始字号配置值
 * @param fallback 默认字号
 */
function fontSize(raw: unknown, fallback: number): number {
  return clamp(
    Math.round(readNumber(raw, fallback)),
    TABLE_FONT_MIN,
    TABLE_FONT_MAX,
  )
}

/**
 * 读取表格表头显示与固定配置。
 * @param config 表格配置对象
 */
function readHeader(config: Record<string, unknown>): TableHeader {
  const show = readBoolean(config.showHeader, true)
  return {
    show,
    sticky: show && readBoolean(config.headerSticky, true),
    name: readTrimmedText(config.nameHeader) || NAME_HEADER_DEFAULT,
  }
}

/**
 * 解析表格外观配置并返回样式类名与变量。
 * @param config 表格配置对象
 */
export function readTableLook(config: Record<string, unknown>): TableLook {
  const density = readEnum(config.density, TABLE_DENSITY_VALUES, 'normal')
  const gridLines = readEnum(
    config.gridLines,
    TABLE_GRID_LINE_VALUES,
    'horizontal',
  )
  const header = readHeader(config)
  const nums: TableNums = {
    headSize: fontSize(config.headSize, HEAD_SIZE_DEFAULT),
    nameSize: fontSize(config.nameSize, NAME_SIZE_DEFAULT),
    valueSize: fontSize(config.valueSize, VALUE_SIZE_DEFAULT),
    cellPadY: TABLE_DENSITY_PAD[density],
  }
  const tone = readEnum(config.nameTone, TABLE_TONE_VALUES, 'secondary')
  const valueColor = readTrimmedText(config.valueColor)
  return {
    classes: [
      `dtb--density-${density}`,
      `dtb--lines-${gridLines}`,
      ...(readBoolean(config.striped, true) ? ['dtb--striped'] : []),
      ...(header.sticky ? ['dtb--sticky'] : []),
    ],
    vars: {
      '--dtb-pad-x': `${String(BLOCK_PAD_X)}px`,
      '--dtb-pad-y': `${String(BLOCK_PAD_Y)}px`,
      '--dtb-cell-px': `${String(COLUMN_GAP)}px`,
      '--dtb-cell-py': `${String(nums.cellPadY)}px`,
      '--dtb-col-gap': `${String(COLUMN_GAP)}px`,
      '--dtb-head-size': `${String(nums.headSize)}px`,
      '--dtb-head-color': TABLE_TONE_COLORS[tone],
      '--dtb-name-size': `${String(nums.nameSize)}px`,
      '--dtb-name-color': TABLE_TONE_COLORS[tone],
      '--dtb-value-size': `${String(nums.valueSize)}px`,
      ...(valueColor === '' ? {} : { '--dtb-value-color': valueColor }),
    },
    nums,
    header,
    density,
    gridLines,
  }
}
