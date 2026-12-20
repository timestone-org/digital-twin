/**
 * @fileoverview 台账新建与编辑表单的默认值、编码建议、校验及请求体构造逻辑。
 */

import type { DatasetCollectMode, DatasetTableSummary } from '@dt/contracts'
import type {
  DatasetTableCreateInput,
  DatasetTablePatchInput,
} from '@/api/dataset'

export const CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/ // 台账编码允许的字符正则
export const CODE_MAX = 64 // 台账编码最大长度
export const NAME_MAX = 64 // 台账名称最大长度
export const DESCRIPTION_MAX = 256 // 台账说明最大长度
export const INTERVAL_S_MIN = 1 // 采集周期最小值（秒）
export const INTERVAL_S_MAX = 86_400 // 采集周期最大值（秒）
export const DEFAULT_INTERVAL_S = 60 // 默认采集周期（秒）
export const RETENTION_DAYS_MAX = 36_500 // 保留期最大天数

/** 台账表单状态。 */
export interface TableFormState {
  code: string
  name: string
  description: string
  collectMode: DatasetCollectMode
  intervalSeconds: number | undefined
  retentionDays: number | undefined
  isEnabled: boolean
}

/** 台账表单字段校验错误信息。 */
export interface TableFormErrors {
  code: string
  name: string
}

/** 创建新建台账的默认表单状态。 */
export function emptyTableForm(): TableFormState {
  return {
    code: '',
    name: '',
    description: '',
    collectMode: 'manual',
    intervalSeconds: DEFAULT_INTERVAL_S,
    retentionDays: undefined,
    isEnabled: true,
  }
}

/**
 * 将台账摘要转换为表单状态；为 null 时返回新建默认值。
 * @param table 待编辑的台账摘要
 */
export function formStateOf(table: DatasetTableSummary | null): TableFormState {
  if (table === null) return emptyTableForm()
  return {
    code: table.code,
    name: table.name,
    description: table.description ?? '',
    collectMode: table.collect_mode,
    intervalSeconds: Math.round(table.collect_interval_ms / 1000),
    retentionDays: table.retention_days ?? undefined,
    isEnabled: table.is_enabled,
  }
}

/**
 * 根据台账名称生成建议编码。
 * @param name 台账名称
 */
export function suggestCode(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, CODE_MAX)
}

/**
 * 校验台账表单并返回各字段错误提示。
 * @param state 表单当前取值
 * @param isEdit 是否处于编辑模式
 */
export function validateTableForm(
  state: TableFormState,
  isEdit: boolean,
): TableFormErrors {
  return { code: isEdit ? '' : codeError(state.code), name: nameError(state) }
}

/**
 * 校验台账名称字段。
 * @param state 表单当前取值
 */
function nameError(state: TableFormState): string {
  const name = state.name.trim()
  if (name === '') return '请填台账名称'
  if (name.length > NAME_MAX) return `不超过 ${NAME_MAX} 个字`
  return ''
}

/**
 * 校验台账编码字段。
 * @param code 待校验的台账编码
 */
function codeError(code: string): string {
  if (code.trim() === '') return '请填台账编码'
  if (code.length > CODE_MAX) return `不超过 ${CODE_MAX} 个字符`
  if (!CODE_PATTERN.test(code)) {
    return '只能用字母、数字与 _ -，且以字母或数字开头'
  }
  return ''
}

/**
 * 构造新建与编辑共用的请求字段。
 * @param state 表单当前取值
 */
function sharedFields(state: TableFormState) {
  return {
    name: state.name.trim(),
    description: state.description.trim() || null,
    collect_mode: state.collectMode,
    collect_interval_ms: (state.intervalSeconds ?? DEFAULT_INTERVAL_S) * 1000,
    retention_days: state.retentionDays ?? null,
    is_enabled: state.isEnabled,
  }
}

/**
 * 将表单状态转换为新建台账请求参数。
 * @param state 表单当前取值
 */
export function toCreateInput(state: TableFormState): DatasetTableCreateInput {
  return { ...sharedFields(state), code: state.code.trim() }
}

/**
 * 将表单状态转换为更新台账请求参数。
 * @param state 表单当前取值
 * @param original 正在编辑的原始台账摘要
 */
export function toPatchInput(
  state: TableFormState,
  original: DatasetTableSummary | null = null,
): DatasetTablePatchInput {
  const patch: DatasetTablePatchInput = sharedFields(state)
  if (
    original !== null &&
    state.intervalSeconds === formStateOf(original).intervalSeconds
  ) {
    delete patch.collect_interval_ms
  }
  return patch
}
