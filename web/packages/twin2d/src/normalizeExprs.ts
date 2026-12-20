/** @fileoverview 派生槽算式与变体触发条件的归一化处理。 */
import { TWIN_2D_MAX_EXPR_DEPTH, TWIN_2D_MAX_TAG_LENGTH } from './constants'
import {
  TWIN_2D_CONDITION_KINDS,
  TWIN_2D_EXPR_KINDS,
  TWIN_2D_FIELD_TESTS,
  TWIN_2D_HAS_MODES,
  TWIN_2D_NODE_FIELDS,
  TWIN_2D_STATES,
  TWIN_2D_STATUSES,
  TWIN_2D_THRESHOLD_OPS,
} from './kinds'
import {
  isRecord,
  oneOf,
  stringList,
  toArray,
  toFiniteNumber,
  trimmedString,
} from './sanitize'
import type {
  Twin2dConditionKind,
  Twin2dExprKind,
  Twin2dNodeField,
  Twin2dState,
  Twin2dThresholdOp,
} from './kinds'
import type { Twin2dCondition, Twin2dExpr } from './typesPrim'

const MAX_CONDITION_DEPTH = 4 // 条件取反的最大嵌套深度

/**
 * 归一化叶子算式节点（槽位引用或字面量）。
 * @param kind 算式类型
 * @param raw 原始算式记录
 */
function leafExpr(
  kind: 'slot' | 'lit',
  raw: Record<string, unknown>,
): Twin2dExpr | null {
  if (kind === 'slot') {
    const slot = trimmedString(raw.slot)
    return slot === '' ? null : { kind: 'slot', slot }
  }
  const value = raw.value
  if (typeof value === 'number') {
    return Number.isFinite(value) ? { kind: 'lit', value } : null
  }
  return typeof value === 'string' ? { kind: 'lit', value } : null
}

/**
 * 归一化多操作数列表型算式节点。
 * @param kind 算式类型
 * @param raw 原始算式记录
 * @param depth 当前递归深度
 */
function listExpr(
  kind: 'first' | 'sum' | 'join',
  raw: Record<string, unknown>,
  depth: number,
): Twin2dExpr | null {
  const of: Twin2dExpr[] = []
  for (const item of toArray(raw.of)) {
    const operand = normalizeExpr(item, depth + 1)
    if (operand !== null) of.push(operand)
  }
  if (of.length === 0) return null
  if (kind === 'first') return { kind: 'first', of }
  if (kind === 'sum') return { kind: 'sum', of }
  return { kind: 'join', of, sep: typeof raw.sep === 'string' ? raw.sep : '' }
}

/**
 * 归一化比例或缩放型数学算式节点。
 * @param kind 算式类型
 * @param raw 原始算式记录
 * @param depth 当前递归深度
 */
function mathExpr(
  kind: 'ratio' | 'scale',
  raw: Record<string, unknown>,
  depth: number,
): Twin2dExpr | null {
  if (kind === 'scale') {
    const of = normalizeExpr(raw.of, depth + 1)
    return of === null
      ? null
      : { kind: 'scale', of, by: toFiniteNumber(raw.by) ?? 1 }
  }
  const num = normalizeExpr(raw.num, depth + 1)
  const den = normalizeExpr(raw.den, depth + 1)
  if (num === null || den === null) return null
  return { kind: 'ratio', num, den, scale: toFiniteNumber(raw.scale) ?? 1 }
}

/**
 * 归一化派生槽算式配置，无效或超出深度限制时返回 null。
 * @param raw 原始算式配置
 * @param depth 当前递归深度
 */
export function normalizeExpr(raw: unknown, depth = 0): Twin2dExpr | null {
  if (!isRecord(raw) || depth >= TWIN_2D_MAX_EXPR_DEPTH) return null
  const kind = oneOf<Twin2dExprKind | ''>(raw.kind, TWIN_2D_EXPR_KINDS, '')
  if (kind === '') return null
  if (kind === 'slot' || kind === 'lit') return leafExpr(kind, raw)
  if (kind === 'first' || kind === 'sum' || kind === 'join') {
    return listExpr(kind, raw, depth)
  }
  return mathExpr(kind, raw, depth)
}

/**
 * 归一化交互态、运行态或标签匹配条件。
 * @param kind 条件类型
 * @param raw 原始条件记录
 */
function matchCondition(
  kind: 'state' | 'status' | 'tag',
  raw: Record<string, unknown>,
): Twin2dCondition | null {
  if (kind === 'state') {
    const state = oneOf<Twin2dState | ''>(raw.state, TWIN_2D_STATES, '')
    return state === '' ? null : { kind: 'state', state }
  }
  if (kind === 'status') {
    const wanted = new Set(stringList(raw.in))
    const inList = TWIN_2D_STATUSES.filter((status) => wanted.has(status))
    return inList.length === 0 ? null : { kind: 'status', in: inList }
  }
  const key = trimmedString(raw.key).slice(0, TWIN_2D_MAX_TAG_LENGTH)
  if (key === '') return null
  const values = stringList(raw.in).map((one) =>
    one.slice(0, TWIN_2D_MAX_TAG_LENGTH),
  )
  const inList = [...new Set(values)]
  return inList.length === 0 ? null : { kind: 'tag', key, in: inList }
}

/**
 * 归一化节点字段匹配条件。
 * @param raw 原始条件记录
 */
function fieldCondition(raw: Record<string, unknown>): Twin2dCondition | null {
  const field = oneOf<Twin2dNodeField | ''>(raw.field, TWIN_2D_NODE_FIELDS, '')
  if (field === '') return null
  const test = oneOf(raw.test, TWIN_2D_FIELD_TESTS, 'in')
  if (test === 'present') return { kind: 'field', field, test, in: [] }
  const inList = stringList(raw.in)
  return inList.length === 0 ? null : { kind: 'field', field, test, in: inList }
}

/**
 * 归一化槽位数值比较或存在性条件。
 * @param kind 条件类型
 * @param raw 原始条件记录
 */
function valueCondition(
  kind: 'slot' | 'has',
  raw: Record<string, unknown>,
): Twin2dCondition | null {
  if (kind === 'has') {
    const slots = stringList(raw.slots)
    if (slots.length === 0) return null
    const mode = oneOf(raw.mode, TWIN_2D_HAS_MODES, 'any')
    return { kind: 'has', slots, mode }
  }
  const slot = trimmedString(raw.slot)
  if (slot === '') return null
  const op = oneOf<Twin2dThresholdOp | ''>(raw.op, TWIN_2D_THRESHOLD_OPS, '')
  if (op === '') return null
  return {
    kind: 'slot',
    slot,
    op,
    value: toFiniteNumber(raw.value),
    value2: toFiniteNumber(raw.value2),
  }
}

/**
 * 按指定递归深度归一化变体条件。
 * @param raw 原始条件配置
 * @param depth 当前递归深度
 */
function conditionAt(raw: unknown, depth: number): Twin2dCondition | null {
  if (!isRecord(raw) || depth > MAX_CONDITION_DEPTH) return null
  const kind = oneOf<Twin2dConditionKind | ''>(
    raw.kind,
    TWIN_2D_CONDITION_KINDS,
    '',
  )
  if (kind === '') return null
  if (kind === 'not') {
    const of = conditionAt(raw.of, depth + 1)
    return of === null ? null : { kind: 'not', of }
  }
  if (kind === 'state' || kind === 'status' || kind === 'tag') {
    return matchCondition(kind, raw)
  }
  if (kind === 'field') return fieldCondition(raw)
  return valueCondition(kind, raw)
}

/**
 * 归一化变体触发条件配置，无效或超出深度限制时返回 null。
 * @param raw 原始条件配置
 */
export function normalizeCondition(raw: unknown): Twin2dCondition | null {
  return conditionAt(raw, 0)
}
