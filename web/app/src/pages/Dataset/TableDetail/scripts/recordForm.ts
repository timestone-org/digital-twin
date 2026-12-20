/** @fileoverview 台账数据行新增与编辑表单的初始状态构建、提交载荷转换与字段提示文案。 */

import type { DatasetColumn, DatasetRecord } from '@dt/contracts'

import type { DatasetRecordInput } from '@/api/dataset'

/** 台账数据行表单状态。 */
export interface RecordFormState {
  /** 数据时间（UTC RFC3339），空串表示未选择。 */
  ts: string
  texts: Record<string, string>
}

// 布尔列的三态选项
export const BOOL_OPTIONS = [
  { value: '', label: '空' },
  { value: 'true', label: '是' },
  { value: 'false', label: '否' },
] as const

/**
 * 筛选可通过表单录入的列。
 * @param columns 全部列定义
 */
export function writableColumns(
  columns: readonly DatasetColumn[],
): DatasetColumn[] {
  return columns.filter((column) => column.source !== 'formula')
}

/**
 * 筛选只读展示的公式列。
 * @param columns 全部列定义
 */
export function formulaColumns(
  columns: readonly DatasetColumn[],
): DatasetColumn[] {
  return columns.filter((column) => column.source === 'formula')
}

/**
 * 将原始单元格值转换为表单文本。
 * @param value 原始值
 */
function toText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return JSON.stringify(value) ?? ''
}

/**
 * 将原始值转换为布尔列的三态文本。
 * @param value 原始值
 */
function toBoolText(value: unknown): string {
  if (value === null || value === undefined || value === '') return ''
  if (typeof value === 'boolean') return String(value)
  if (typeof value === 'number') return String(value !== 0)
  if (typeof value === 'string') {
    return String(['true', '1', 'yes', '是'].includes(value))
  }
  return ''
}

/**
 * 构建打开表单时的初始状态。
 * @param record 编辑中的记录，新建时为 null
 * @param columns 全部列定义
 * @param now 新建时的默认数据时间
 */
export function recordFormOf(
  record: DatasetRecord | null,
  columns: readonly DatasetColumn[],
  now: Date = new Date(),
): RecordFormState {
  const form: RecordFormState = {
    ts: record === null ? now.toISOString() : record.ts,
    texts: {},
  }
  for (const column of writableColumns(columns)) {
    const seeded = seedOf(record, column)
    form.texts[column.key] =
      column.data_type === 'bool'
        ? toBoolText(seeded)
        : seedText(seeded, column)
  }
  return form
}

/**
 * 格式化非布尔列的表单初始文本。
 * @param value 原始值
 * @param column 列定义
 */
function seedText(value: unknown, column: DatasetColumn): string {
  if (
    column.source === 'point' &&
    typeof value === 'number' &&
    column.decimals !== null
  ) {
    return value.toFixed(column.decimals)
  }
  return toText(value)
}

/**
 * 获取指定列的表单初始值。
 * @param record 编辑中的记录，新建时为 null
 * @param column 列定义
 */
function seedOf(record: DatasetRecord | null, column: DatasetColumn): unknown {
  if (record !== null) return record.values[column.key]
  return column.source === 'manual' ? column.default_value : null
}

/**
 * 读取表单中指定列对应的提交值。
 * @param form 当前表单状态
 * @param column 列定义
 */
function valueOf(form: RecordFormState, column: DatasetColumn): unknown {
  const text = form.texts[column.key] ?? ''
  if (text === '') return null
  return column.data_type === 'bool' ? text === 'true' : text
}

/**
 * 将表单状态转换为数据行提交载荷。
 * @param form 当前表单状态
 * @param opened 打开表单时的初始状态
 * @param columns 全部列定义
 */
export function toRecordInput(
  form: RecordFormState,
  opened: RecordFormState,
  columns: readonly DatasetColumn[],
): DatasetRecordInput {
  const values: Record<string, unknown> = {}
  for (const column of writableColumns(columns)) {
    if (column.source === 'point' && !isTouched(form, opened, column)) continue
    values[column.key] = valueOf(form, column)
  }
  return { ts: form.ts, values }
}

/**
 * 判断提交载荷中的所有字段值是否均为空。
 * @param input 提交载荷
 */
export function isBlankInput(input: DatasetRecordInput): boolean {
  return Object.values(input.values).every((value) => value === null)
}

/**
 * 判断指定列的值相对表单初始状态是否发生变动。
 * @param form 当前表单状态
 * @param opened 打开表单时的初始状态
 * @param column 列定义
 */
function isTouched(
  form: RecordFormState,
  opened: RecordFormState,
  column: DatasetColumn,
): boolean {
  return (form.texts[column.key] ?? '') !== (opened.texts[column.key] ?? '')
}

/**
 * 获取表单输入框下方的填写提示文案。
 * @param column 列定义
 * @param record 编辑中的记录，新建时为 null
 */
export function writeHint(
  column: DatasetColumn,
  record: DatasetRecord | null,
): string {
  if (column.source !== 'point') {
    return column.is_required ? '必填' : ''
  }
  const entry = record?.overrides?.[column.key]
  if (entry !== undefined) {
    return '当前显示人工修正值。清空并保存即可撤销修正，恢复自动采集值。'
  }
  return '在点位汇总列中输入数值将生成一条人工修正记录。原始采集值仍保留，可在表格中撤销修正。'
}
