/** @fileoverview 台账详情页的助手工作面定义，提供列读取与公式提议能力。 */
import { ref, type Ref } from 'vue'
import type { AssistantToolCall, DatasetColumn } from '@dt/contracts'

import type { AiSurface, SurfaceSnapshot } from '@/features/ai/surfaces'

// 当前工作面支持的客户端工具名称列表
export const TABLE_TOOLS = [
  'dataset.read_columns',
  'dataset.propose_formula',
] as const

/** 待用户确认的公式提议。 */
export interface FormulaProposal {
  /** 目标列标识；不存在时表示建议新建列。 */
  columnKey: string
  formula: string
  /** 公式业务含义说明。 */
  reading: string
  /** 目标列是否已存在。 */
  isExisting: boolean
}

/** 创建台账工作面所需的依赖。 */
export interface TableSurfaceDeps {
  tableId: () => string
  tableName: () => string
  columns: () => readonly DatasetColumn[]
}

/** 台账详情助手工作面及其待确认提议状态。 */
export interface TableSurface {
  surface: AiSurface
  /** 当前待确认的公式提议。 */
  proposal: Ref<FormulaProposal | null>
  clearProposal: () => void
}

/**
 * 创建台账详情页的助手工作面。
 * @param deps 工作面依赖项
 */
export function createTableSurface(deps: TableSurfaceDeps): TableSurface {
  const proposal = ref<FormulaProposal | null>(null)
  return {
    proposal,
    clearProposal: () => {
      proposal.value = null
    },
    surface: {
      kind: 'dataset-table',
      label: '台账详情',
      tools: TABLE_TOOLS,
      snapshot: () => snapshotOf(deps),
      run: (call) => settle(deps, proposal, call),
    },
  }
}

const MAX_SNAPSHOT_COLUMNS = 60 // 上下文快照最多包含的列数
const MAX_SNAPSHOT_FORMULA_CHARS = 120 // 上下文快照单条公式最大字符数
const MAX_SNAPSHOT_TEXT_CHARS = 80 // 上下文快照单段文本最大字符数

/**
 * 按最大字符数截断文本并附加省略号。
 * @param value 原始文本
 * @param maxChars 最大保留字符数
 */
function clipText(value: string, maxChars: number): string {
  return value.length <= maxChars ? value : `${value.slice(0, maxChars)}…`
}

/**
 * 构建供助手上下文使用的台账列快照。
 * @param deps 工作面依赖项
 */
function snapshotOf(deps: TableSurfaceDeps): SurfaceSnapshot {
  const all = deps.columns()
  const listed = all.slice(0, MAX_SNAPSHOT_COLUMNS)
  return {
    table_id: deps.tableId(),
    table_name: clipText(deps.tableName(), MAX_SNAPSHOT_TEXT_CHARS),
    column_count: all.length,
    ...(all.length > MAX_SNAPSHOT_COLUMNS ? { columns_truncated: true } : {}),
    columns: listed.map(snapshotColumnOf),
  }
}

/**
 * 将单列定义裁剪为快照字段对象。
 * @param column 列定义
 */
function snapshotColumnOf(column: DatasetColumn): SurfaceSnapshot {
  const formula = column.formula
  const formulaPreview =
    formula === null ? null : clipText(formula, MAX_SNAPSHOT_FORMULA_CHARS)
  return {
    key: column.key,
    name: clipText(column.name, MAX_SNAPSHOT_TEXT_CHARS),
    unit:
      column.unit === null
        ? null
        : clipText(column.unit, MAX_SNAPSHOT_TEXT_CHARS),
    data_type: column.data_type,
    source: column.source,
    formula: formulaPreview,
    ...(formula !== null && formula.length > MAX_SNAPSHOT_FORMULA_CHARS
      ? { formula_truncated: true, formula_length: formula.length }
      : {}),
  }
}

/**
 * 读取当前台账的完整列清单。
 * @param deps 工作面依赖项
 */
function readColumnsOf(deps: TableSurfaceDeps): SurfaceSnapshot {
  return {
    table_id: deps.tableId(),
    table_name: deps.tableName(),
    column_count: deps.columns().length,
    columns: deps.columns().map(columnOf),
  }
}

/**
 * 提取单列供工具返回的核心字段。
 * @param column 列定义
 */
function columnOf(column: DatasetColumn): SurfaceSnapshot {
  return {
    key: column.key,
    name: column.name,
    unit: column.unit,
    data_type: column.data_type,
    source: column.source,
    formula: column.formula,
  }
}

/**
 * 执行工具调用并将同步异常统一收敛为 Promise 拒绝结果。
 * @param deps 工作面依赖项
 * @param proposal 待确认提议引用
 * @param call 工具调用请求
 */
function settle(
  deps: TableSurfaceDeps,
  proposal: Ref<FormulaProposal | null>,
  call: AssistantToolCall,
): Promise<unknown> {
  try {
    return Promise.resolve(dispatch(deps, proposal, call))
  } catch (error) {
    return Promise.reject(
      error instanceof Error ? error : new Error('执行失败'),
    )
  }
}

/**
 * 根据工具名称分派对应处理逻辑。
 * @param deps 工作面依赖项
 * @param proposal 待确认提议引用
 * @param call 工具调用请求
 */
function dispatch(
  deps: TableSurfaceDeps,
  proposal: Ref<FormulaProposal | null>,
  call: AssistantToolCall,
): unknown {
  if (call.name === 'dataset.read_columns') return readColumnsOf(deps)
  if (call.name === 'dataset.propose_formula') {
    return propose(deps, proposal, call)
  }
  throw new Error(`当前页面没有实现 ${call.name}`)
}

/**
 * 暂存一条待用户确认的公式提议并返回确认摘要。
 * @param deps 工作面依赖项
 * @param proposal 待确认提议引用
 * @param call 工具调用请求
 */
function propose(
  deps: TableSurfaceDeps,
  proposal: Ref<FormulaProposal | null>,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const columnKey = textArg(call, 'column_key')
  const isExisting = deps.columns().some((one) => one.key === columnKey)
  proposal.value = {
    columnKey,
    formula: textArg(call, 'formula'),
    reading: textArg(call, 'reading'),
    isExisting,
  }
  return {
    ok: true,
    staged: true,
    column_key: columnKey,
    is_existing_column: isExisting,
    note: '已交给用户过目，落库要他自己点确认',
  }
}

/**
 * 从工具参数中提取必填非空字符串字段。
 * @param call 工具调用请求
 * @param name 参数字段名
 */
function textArg(call: AssistantToolCall, name: string): string {
  const given = call.arguments[name]
  if (typeof given !== 'string' || given === '') {
    throw new Error(`${call.name} 少了参数 ${name}`)
  }
  return given
}
