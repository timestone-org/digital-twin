/**
 * @fileoverview 数据表格选项表与边界常量，统一提供列键、对齐、行密度、网格线、文字层级与数值范围定义。
 */
import type { ConfigOption } from '@dt/contracts'

/**
 * 从选项列表中提取全部取值。
 * @param options 选项定义数组
 */
function valuesOf<T extends string>(
  options: readonly { value: T; label: string }[],
): readonly T[] {
  return options.map((option) => option.value)
}

// 固定列键选项列表
export const TABLE_COLUMN_KEYS = [
  { value: 'c1', label: '列 1' },
  { value: 'c2', label: '列 2' },
  { value: 'c3', label: '列 3' },
  { value: 'c4', label: '列 4' },
  { value: 'c5', label: '列 5' },
  { value: 'c6', label: '列 6' },
  { value: 'c7', label: '列 7' },
  { value: 'c8', label: '列 8' },
] as const satisfies readonly ConfigOption[]

/** 表格固定列键联合类型。 */
export type TableColumnKey = (typeof TABLE_COLUMN_KEYS)[number]['value']
export const TABLE_COLUMN_KEY_VALUES = valuesOf(TABLE_COLUMN_KEYS) // 列键取值数组

// 每一行的默认首个列键
export const TABLE_FIRST_COLUMN_KEY: TableColumnKey = TABLE_COLUMN_KEYS[0].value

// 值规则适用列选项列表
export const TABLE_RULE_COLUMNS = [
  { value: '', label: '全部列' },
  ...TABLE_COLUMN_KEYS,
] as const satisfies readonly ConfigOption[]

/** 值规则适用列取值联合类型。 */
export type TableRuleColumn = (typeof TABLE_RULE_COLUMNS)[number]['value']
export const TABLE_RULE_COLUMN_VALUES = valuesOf(TABLE_RULE_COLUMNS) // 规则列取值数组

// 单元格水平对齐选项列表
export const TABLE_ALIGNS = [
  { value: 'left', label: '左对齐' },
  { value: 'center', label: '居中' },
  { value: 'right', label: '右对齐' },
] as const satisfies readonly ConfigOption[]

/** 单元格水平对齐联合类型。 */
export type TableAlign = (typeof TABLE_ALIGNS)[number]['value']
export const TABLE_ALIGN_VALUES = valuesOf(TABLE_ALIGNS) // 对齐方式取值数组

// 行高密度选项列表
export const TABLE_DENSITIES = [
  { value: 'compact', label: '紧凑' },
  { value: 'normal', label: '标准' },
  { value: 'loose', label: '宽松' },
] as const satisfies readonly ConfigOption[]

/** 表格行高密度联合类型。 */
export type TableDensity = (typeof TABLE_DENSITIES)[number]['value']
export const TABLE_DENSITY_VALUES = valuesOf(TABLE_DENSITIES) // 行密度取值数组

// 各行密度对应的上下内边距（px）
export const TABLE_DENSITY_PAD: Record<TableDensity, number> = {
  compact: 3,
  normal: 7,
  loose: 12,
}

// 网格线显示选项列表
export const TABLE_GRID_LINES = [
  { value: 'none', label: '无' },
  { value: 'horizontal', label: '仅横线' },
  { value: 'both', label: '横竖都画' },
] as const satisfies readonly ConfigOption[]

/** 表格网格线样式联合类型。 */
export type TableGridLine = (typeof TABLE_GRID_LINES)[number]['value']
export const TABLE_GRID_LINE_VALUES = valuesOf(TABLE_GRID_LINES) // 网格线取值数组

// 行名与表头文字层级选项列表
export const TABLE_TONES = [
  { value: 'secondary', label: '次要' },
  { value: 'primary', label: '正文' },
  { value: 'title', label: '标题' },
  { value: 'muted', label: '弱化' },
] as const satisfies readonly ConfigOption[]

/** 文字层级联合类型。 */
export type TableTone = (typeof TABLE_TONES)[number]['value']
export const TABLE_TONE_VALUES = valuesOf(TABLE_TONES) // 文字层级取值数组

// 文字层级对应的主题颜色变量
export const TABLE_TONE_COLORS: Record<TableTone, string> = {
  secondary: 'var(--text-secondary)',
  primary: 'var(--text-primary)',
  title: 'var(--text-title)',
  muted: 'var(--text-disabled)',
}

export const TABLE_FONT_MIN = 8 // 表格最小字号
export const TABLE_FONT_MAX = 48 // 表格最大字号

export const TABLE_WIDTH_MAX = 480 // 列宽上限（px）

export const TABLE_PRECISION_MAX = 6 // 小数位上限

export const TABLE_MAX_ROWS_CAP = 500 // 最多显示行数上限
