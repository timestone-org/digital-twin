/**
 * @fileoverview 2D 孪生派生槽算式求值与槽位引用收集工具。
 */
import { TWIN_2D_MAX_EXPR_DEPTH } from './constants'
import { formatSlotValue, isPresent } from './format'
import { trimmedString } from './sanitize'
import { twin2dExprSlotRefs } from './slotRefs'
import type { Twin2dSlotFormat } from './format'
import type { Twin2dExpr } from './typesPrim'

/** 派生槽算式的求值结果类型。 */
export type Twin2dExprValue = number | string

/** 槽位键到原始读数的映射类型。 */
export type Twin2dSlotValues = ReadonlyMap<string, unknown>

/** 槽位键到显示格式配置的映射类型。 */
export type Twin2dSlotFormats = ReadonlyMap<string, Twin2dSlotFormat>

/** 单次算式求值所需的读数与格式上下文。 */
interface EvalScope {
  values: Twin2dSlotValues
  formats: Twin2dSlotFormats
}

/**
 * 保留有限数值，非有限值返回 null。
 * @param value 待检查数值
 */
function finiteOrNull(value: number): number | null {
  return Number.isFinite(value) ? value : null
}

/**
 * 仅提取数值型求值结果。
 * @param value 待检查的算式结果
 */
function numberOf(value: Twin2dExprValue | null): number | null {
  return typeof value === 'number' ? value : null
}

/**
 * 从原始槽位读数中提取有效的数值或非空文本。
 * @param raw 原始槽位读数
 */
function slotValue(raw: unknown): Twin2dExprValue | null {
  if (isPresent(raw)) return raw
  const text = trimmedString(raw)
  return text === '' ? null : text
}

/**
 * 规范化字面量表达式取值。
 * @param value 字面量数值或文本
 */
function litValue(value: number | string): Twin2dExprValue | null {
  if (typeof value === 'number') return finiteOrNull(value)
  return value
}

/**
 * 计算备选列表中首个有效表达式的值。
 * @param of 候选表达式列表
 * @param scope 求值上下文
 * @param depth 当前递归深度
 */
function firstValue(
  of: readonly Twin2dExpr[],
  scope: EvalScope,
  depth: number,
): Twin2dExprValue | null {
  for (const item of of) {
    const value = evalAt(item, scope, depth + 1)
    if (value !== null) return value
  }
  return null
}

/**
 * 计算表达式列表之和，任一项无效则返回 null。
 * @param of 求和项表达式列表
 * @param scope 求值上下文
 * @param depth 当前递归深度
 */
function sumValue(
  of: readonly Twin2dExpr[],
  scope: EvalScope,
  depth: number,
): number | null {
  if (of.length === 0) return null
  let total = 0
  for (const item of of) {
    const num = numberOf(evalAt(item, scope, depth + 1))
    if (num === null) return null
    total += num
  }
  return finiteOrNull(total)
}

/**
 * 计算比例表达式的值，分母无效或非正时返回 null。
 * @param expr 比例表达式节点
 * @param scope 求值上下文
 * @param depth 当前递归深度
 */
function ratioValue(
  expr: Extract<Twin2dExpr, { kind: 'ratio' }>,
  scope: EvalScope,
  depth: number,
): number | null {
  const den = numberOf(evalAt(expr.den, scope, depth + 1))
  if (den === null || den <= 0) return null
  const num = numberOf(evalAt(expr.num, scope, depth + 1))
  if (num === null) return null
  return finiteOrNull((num / den) * expr.scale)
}

/**
 * 计算缩放表达式的值。
 * @param expr 缩放表达式节点
 * @param scope 求值上下文
 * @param depth 当前递归深度
 */
function scaleValue(
  expr: Extract<Twin2dExpr, { kind: 'scale' }>,
  scope: EvalScope,
  depth: number,
): number | null {
  const num = numberOf(evalAt(expr.of, scope, depth + 1))
  return num === null ? null : finiteOrNull(num * expr.by)
}

/**
 * 将拼接表达式中的单个片段格式化为文本。
 * @param item 片段表达式
 * @param value 片段求值结果
 * @param formats 槽位显示格式映射表
 */
function partText(
  item: Twin2dExpr,
  value: Twin2dExprValue,
  formats: Twin2dSlotFormats,
): string {
  if (item.kind !== 'slot') return String(value)
  const format = formats.get(item.slot)
  if (format === undefined) return String(value)
  return formatSlotValue(value, format)
}

/**
 * 计算多段文本拼接表达式的值，无有效片段时返回 null。
 * @param expr 拼接表达式节点
 * @param scope 求值上下文
 * @param depth 当前递归深度
 */
function joinValue(
  expr: Extract<Twin2dExpr, { kind: 'join' }>,
  scope: EvalScope,
  depth: number,
): string | null {
  const parts: string[] = []
  for (const item of expr.of) {
    const value = evalAt(item, scope, depth + 1)
    if (value !== null) parts.push(partText(item, value, scope.formats))
  }
  return parts.length === 0 ? null : parts.join(expr.sep)
}

/**
 * 按当前递归深度执行算式求值。
 * @param expr 算式节点
 * @param scope 求值上下文
 * @param depth 当前递归深度
 */
function evalAt(
  expr: Twin2dExpr,
  scope: EvalScope,
  depth: number,
): Twin2dExprValue | null {
  if (depth >= TWIN_2D_MAX_EXPR_DEPTH) return null
  switch (expr.kind) {
    case 'slot':
      return slotValue(scope.values.get(expr.slot))
    case 'lit':
      return litValue(expr.value)
    case 'first':
      return firstValue(expr.of, scope, depth)
    case 'sum':
      return sumValue(expr.of, scope, depth)
    case 'ratio':
      return ratioValue(expr, scope, depth)
    case 'scale':
      return scaleValue(expr, scope, depth)
    default:
      return joinValue(expr, scope, depth)
  }
}

/**
 * 对派生槽算式求值，无效或超深时返回 null。
 * @param expr 派生槽算式
 * @param values 槽位键到读数的映射
 * @param formats 槽位键到显示格式配置的映射
 */
export function evalExpr(
  expr: Twin2dExpr,
  values: Twin2dSlotValues,
  formats: Twin2dSlotFormats,
): Twin2dExprValue | null {
  return evalAt(expr, { values, formats }, 0)
}

/**
 * 收集算式中引用的去重槽位键列表。
 * @param expr 派生槽算式
 */
export function exprSlotRefs(expr: Twin2dExpr): string[] {
  return [...new Set(twin2dExprSlotRefs(expr, '').map((ref) => ref.key))]
}
