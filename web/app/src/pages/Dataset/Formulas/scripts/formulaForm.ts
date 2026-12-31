/** @fileoverview 公式表单的草稿状态、形参默认值转换、本地校验与提交载荷构造。 */

import type { DatasetFormulaDef, DatasetFormulaParam } from '@dt/contracts'
import { DATASET_FORMULA_PARAM_KINDS } from '@dt/contracts'

import type {
  DatasetFormulaCreateInput,
  DatasetFormulaPatchInput,
} from '@/api/datasetFormulas'

import { KEY_CHARSET_HINT, KEY_PATTERN } from '../../scripts/datasetKey'
import { DEFAULT_CATEGORY } from './formulaView'

export const CODE_MAX = 64 // 调用标识最大长度
export const NAME_MAX = 64 // 公式名称最大长度
export const DESCRIPTION_MAX = 256 // 公式说明最大长度
export const EXPRESSION_MAX = 2000 // 公式体最大长度
export const PARAMS_MAX = 8 // 形参数量上限
export const PARAM_LABEL_MAX = 64 // 形参显示名最大长度
export const PARAM_HINT_MAX = 128 // 形参填写提示最大长度

/** 表单中的单个形参草稿项。 */
export interface ParamDraft extends DatasetFormulaParam {
  rowId: string
}

/** 公式表单的完整草稿状态。 */
export interface FormulaFormState {
  code: string
  name: string
  category: string
  expression: string
  description: string
  params: ParamDraft[]
}

/** 公式表单各字段的本地校验错误消息。 */
export interface FormulaFormErrors {
  code: string
  name: string
  expression: string
  params: string
}

/** 生成新建公式时的空白表单草稿。 */
function blankState(): FormulaFormState {
  return {
    code: '',
    name: '',
    category: DEFAULT_CATEGORY,
    expression: '',
    description: '',
    params: [],
  }
}

/**
 * 根据公式定义构造打开弹窗时的初始表单状态。
 * @param formula 待编辑的公式定义，新建时为 null
 * @param nextRowId 生成唯一形参行标识的函数
 */
export function formStateOf(
  formula: DatasetFormulaDef | null,
  nextRowId: () => string,
): FormulaFormState {
  if (formula === null) return blankState()
  return {
    code: formula.code,
    name: formula.name,
    category: formula.category,
    expression: formula.expression,
    description: formula.description ?? '',
    params: formula.params.map((param) => ({
      ...param,
      rowId: nextRowId(),
    })),
  }
}

/**
 * 创建一个空白形参草稿行。
 * @param rowId 形参行唯一标识
 */
export function blankParam(rowId: string): ParamDraft {
  return { rowId, name: '', kind: 'column', label: '', hint: '', default: null }
}

/**
 * 将字符串收窄为合法的形参类型。
 * @param value 待转换的类型字符串
 */
export function toParamKind(
  value: string,
): DatasetFormulaParam['kind'] | undefined {
  return DATASET_FORMULA_PARAM_KINDS.find((kind) => kind === value)
}

/**
 * 将默认值输入文本解析为存储值。
 * @param text 用户输入的默认值文本
 */
export function parseParamDefault(text: string): unknown {
  const trimmed = text.trim()
  if (trimmed === '') return null
  const unquoted = trimmed.replace(/^['"]|['"]$/g, '')
  if (unquoted === '') return null
  return Number.isFinite(Number(unquoted)) ? Number(unquoted) : unquoted
}

/**
 * 将形参默认值格式化为输入框展示文本。
 * @param value 形参默认值
 */
export function paramDefaultText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/**
 * 判断取值型形参是否缺少默认值。
 * @param param 形参定义
 */
export function lacksDefault(param: DatasetFormulaParam): boolean {
  return param.kind === 'value' && paramDefaultText(param.default) === ''
}

/**
 * 校验调用标识字段。
 * @param code 调用标识输入值
 * @param isEdit 是否处于编辑模式
 */
function codeError(code: string, isEdit: boolean): string {
  if (isEdit) return ''
  const trimmed = code.trim()
  if (trimmed === '') return '请填调用标识'
  if (trimmed.length > CODE_MAX) return `不超过 ${CODE_MAX} 个字符`
  return KEY_PATTERN.test(trimmed) ? '' : KEY_CHARSET_HINT
}

/**
 * 校验形参列表的长度、名称合法性与唯一性。
 * @param params 形参列表
 */
function paramsError(params: readonly DatasetFormulaParam[]): string {
  if (params.length > PARAMS_MAX) return `形参最多 ${PARAMS_MAX} 个`
  const names = params.map((param) => param.name.trim())
  if (names.some((name) => name === '')) return '请填写所有形参的名称'
  const bad = names.find((name) => !KEY_PATTERN.test(name))
  if (bad !== undefined) return `形参「${bad}」${KEY_CHARSET_HINT}`
  const seen = new Set(names)
  if (seen.size !== names.length) return '形参名不能重复'
  return ''
}

/**
 * 校验公式体字段的非空与长度限制。
 * @param expression 公式体输入值
 */
function expressionError(expression: string): string {
  const trimmed = expression.trim()
  if (trimmed === '') return '请填写公式体'
  return trimmed.length > EXPRESSION_MAX
    ? `不超过 ${EXPRESSION_MAX} 个字符`
    : ''
}

/**
 * 执行公式表单的本地字段校验。
 * @param state 当前表单草稿
 * @param isEdit 是否处于编辑模式
 */
export function validateFormulaForm(
  state: FormulaFormState,
  isEdit: boolean,
): FormulaFormErrors {
  return {
    code: codeError(state.code, isEdit),
    name: state.name.trim() === '' ? '请填名称' : '',
    expression: expressionError(state.expression),
    params: paramsError(state.params),
  }
}

/**
 * 判断表单错误对象中是否存在任一校验错误。
 * @param errors 表单错误对象
 */
export function hasError(errors: FormulaFormErrors): boolean {
  return Object.values(errors).some((message) => message !== '')
}

/**
 * 规整形参列表字段用于提交。
 * @param params 原始形参列表
 */
function cleanParams(
  params: readonly DatasetFormulaParam[],
): DatasetFormulaParam[] {
  return params.map((param) => ({
    name: param.name.trim(),
    kind: param.kind,
    label: param.label.trim(),
    hint: param.hint.trim(),
    default: param.default ?? null,
  }))
}

/**
 * 将表单草稿转换为创建公式的请求体。
 * @param state 当前表单草稿
 */
export function toCreateInput(
  state: FormulaFormState,
): DatasetFormulaCreateInput {
  const description = state.description.trim()
  return {
    code: state.code.trim(),
    name: state.name.trim(),
    category: state.category,
    expression: state.expression.trim(),
    params: cleanParams(state.params),
    description: description === '' ? null : description,
  }
}

/**
 * 将表单草稿转换为更新公式的请求体。
 * @param state 当前表单草稿
 */
export function toPatchInput(
  state: FormulaFormState,
): DatasetFormulaPatchInput {
  const description = state.description.trim()
  return {
    name: state.name.trim(),
    category: state.category,
    expression: state.expression.trim(),
    params: cleanParams(state.params),
    description: description === '' ? null : description,
  }
}

/**
 * 判断表单草稿相对原公式是否变更了公式体或形参口径。
 * @param before 修改前的公式定义
 * @param state 当前表单草稿
 */
export function isSemanticChange(
  before: DatasetFormulaDef,
  state: FormulaFormState,
): boolean {
  const sameExpression = before.expression === state.expression.trim()
  const sameParams =
    JSON.stringify(before.params) === JSON.stringify(cleanParams(state.params))
  return !sameExpression || !sameParams
}
