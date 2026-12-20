/** @fileoverview 台账列表单的默认状态、标识建议、校验与请求参数转换逻辑。 */

import type {
  DatasetAggFunc,
  DatasetColumn,
  DatasetColumnSource,
  DatasetColumnType,
} from '@dt/contracts'
import type {
  DatasetColumnCreateInput,
  DatasetColumnPatchInput,
} from '@/api/dataset'

import { KEY_PATTERN } from '../../scripts/datasetKey'

export const KEY_MAX = 64 // 列标识最大字符数
export const NAME_MAX = 64 // 列名称最大字符数
export const UNIT_MAX = 32 // 单位最大字符数
export const DECIMALS_MIN = 0 // 小数位数最小值
export const DECIMALS_MAX = 10 // 小数位数最大值
export const NODE_KEY_MIN = 3 // 点位标识最小字符数
export const NODE_KEY_MAX = 256 // 点位标识最大字符数
export const FORMULA_MAX = 2000 // 公式最大字符数

/** 列表单的当前取值状态。 */
export interface ColumnFormState {
  key: string
  name: string
  unit: string
  decimals: number | undefined
  dataType: DatasetColumnType
  source: DatasetColumnSource
  /** 绑定点位的唯一标识。 */
  nodeKey: string
  agg: DatasetAggFunc
  formula: string
  isRequired: boolean
  /** 录入表单的默认预填值文本。 */
  defaultValue: string
}

/** 列表单各项校验错误信息。 */
export interface ColumnFormErrors {
  key: string
  name: string
  nodeKey: string
  formula: string
}

/** 创建空的列表单初始状态。 */
export function emptyColumnForm(): ColumnFormState {
  return {
    key: '',
    name: '',
    unit: '',
    decimals: undefined,
    dataType: 'number',
    source: 'manual',
    nodeKey: '',
    agg: 'avg',
    formula: '',
    isRequired: false,
    defaultValue: '',
  }
}

/**
 * 将列默认值转换为表单输入文本。
 * @param value 原始默认值
 */
function defaultValueText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return JSON.stringify(value)
}

/** 打开列表单弹窗时的预填参数。 */
export interface ColumnFormSeed {
  formula?: string
  /** 仅新增时生效的建议列标识。 */
  key?: string
}

/**
 * 根据目标列定义与预填参数生成表单初值。
 * @param column 正在编辑的列定义；为空表示新增
 * @param seed 表单预填参数
 */
export function formStateOf(
  column: DatasetColumn | null,
  seed: ColumnFormSeed = {},
): ColumnFormState {
  const base = column === null ? emptyColumnForm() : fromColumn(column)
  const formula = seed.formula ?? ''
  if (formula === '') return base
  return {
    ...base,
    key: column === null ? (seed.key ?? base.key) : base.key,
    source: 'formula',
    formula,
  }
}

/**
 * 将现有列定义映射为表单状态。
 * @param column 现有列定义
 */
function fromColumn(column: DatasetColumn): ColumnFormState {
  return {
    key: column.key,
    name: column.name,
    unit: column.unit ?? '',
    decimals: column.decimals ?? undefined,
    dataType: column.data_type,
    source: column.source,
    nodeKey: column.node_key ?? '',
    agg: column.agg,
    formula: column.formula ?? '',
    isRequired: column.is_required,
    defaultValue: defaultValueText(column.default_value),
  }
}

/**
 * 根据列名称生成建议的列标识。
 * @param name 列名称
 */
export function suggestKey(name: string): string {
  return name
    .trim()
    .replace(/[\s@'"(),.:{}[\]]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, KEY_MAX)
}

/**
 * 校验列表单各字段并返回错误映射。
 * @param state 表单取值
 * @param isEdit 是否为编辑模式
 */
export function validateColumnForm(
  state: ColumnFormState,
  isEdit: boolean,
): ColumnFormErrors {
  return {
    key: isEdit ? '' : keyError(state.key),
    name: nameError(state.name),
    nodeKey: state.source === 'point' ? nodeKeyError(state.nodeKey) : '',
    formula: state.source === 'formula' ? formulaError(state.formula) : '',
  }
}

/**
 * 判断校验错误映射是否全部为空。
 * @param errors 校验结果对象
 */
export function hasNoError(errors: ColumnFormErrors): boolean {
  return Object.values(errors).every((one) => one === '')
}

/**
 * 校验列名称并返回错误文案。
 * @param name 列名称
 */
function nameError(name: string): string {
  const trimmed = name.trim()
  if (trimmed === '') return '请填列名称'
  if (trimmed.length > NAME_MAX) return `不超过 ${NAME_MAX} 个字`
  return ''
}

/**
 * 校验列标识并返回错误文案。
 * @param key 列标识
 */
function keyError(key: string): string {
  const trimmed = key.trim()
  if (trimmed === '') return '请填列标识'
  if (trimmed.length > KEY_MAX) return `不超过 ${KEY_MAX} 个字符`
  if (!KEY_PATTERN.test(trimmed)) {
    return '不能含空格、@、引号、括号、逗号、点号、冒号或花括号'
  }
  return ''
}

/**
 * 校验点位标识并返回错误文案。
 * @param nodeKey 点位标识
 */
function nodeKeyError(nodeKey: string): string {
  const trimmed = nodeKey.trim()
  if (trimmed.length < NODE_KEY_MIN) return '请选择点位'
  if (trimmed.length > NODE_KEY_MAX) return `不超过 ${NODE_KEY_MAX} 个字符`
  return ''
}

/**
 * 校验公式内容并返回错误文案。
 * @param formula 公式文本
 */
function formulaError(formula: string): string {
  const trimmed = formula.trim()
  if (trimmed === '') return '请写公式'
  if (trimmed.length > FORMULA_MAX) return `不超过 ${FORMULA_MAX} 个字符`
  return ''
}

/**
 * 按列数据类型解析表单默认值文本。
 * @param state 表单取值
 */
export function parseDefaultValue(state: ColumnFormState): unknown {
  const text = state.defaultValue.trim()
  if (text === '') return null
  if (state.dataType === 'number') {
    const parsed = Number(text)
    return Number.isFinite(parsed) ? parsed : null
  }
  if (state.dataType === 'bool') {
    return ['true', '1', '是', 'on'].includes(text.toLowerCase())
  }
  return text
}

/**
 * 组装新增与修改列共用的请求字段。
 * @param state 表单取值
 */
function sharedFields(state: ColumnFormState) {
  const isPoint = state.source === 'point'
  const isManual = state.source === 'manual'
  return {
    name: state.name.trim(),
    unit: state.unit.trim().slice(0, UNIT_MAX) || null,
    decimals: state.decimals ?? null,
    data_type: state.dataType,
    source: state.source,
    agg: isPoint ? state.agg : ('avg' satisfies DatasetAggFunc),
    node_key: isPoint ? state.nodeKey.trim() : null,
    formula: state.source === 'formula' ? state.formula.trim() : null,
    is_required: isManual ? state.isRequired : false,
    default_value: isManual ? parseDefaultValue(state) : null,
  }
}

/**
 * 将表单状态转换为新增列请求参数。
 * @param state 表单取值
 */
export function toCreateInput(
  state: ColumnFormState,
): DatasetColumnCreateInput {
  return { ...sharedFields(state), key: state.key.trim() }
}

/**
 * 将表单状态转换为修改列请求参数。
 * @param state 表单取值
 */
export function toPatchInput(state: ColumnFormState): DatasetColumnPatchInput {
  return sharedFields(state)
}
