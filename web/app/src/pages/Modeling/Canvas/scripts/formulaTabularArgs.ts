/** @fileoverview 表格算子说明的公式行与冻结参数呈现。 */
import { nameOf, opOf, equation, varOf } from './formula'
import type { FormulaContext, FormulaLegend, FormulaSpec } from './formulaArgs'
import { NO_CONFIG } from './formulaArgs'
import { niceNumber } from './numbers'
import {
  fieldsOf,
  visibleFields,
} from '@/features/modeling-config/scripts/schemaForm'

/** 表格算子说明配置。 */
interface Explanation {
  id: string
  title: string
  expressions: readonly string[]
  parameters: readonly (readonly [string, string])[]
  notes: string[]
  legend?: FormulaLegend[]
}
/**
 * 将参数值格式化为适合展示的文本。
 * @param value 参数值
 */
function parameterText(value: unknown): string | null {
  if (typeof value === 'number')
    return Number.isFinite(value) ? niceNumber(value) : null
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value === 'string')
    return value.length > 48 ? `${value.slice(0, 48)}…` : JSON.stringify(value)
  if (!Array.isArray(value)) return null
  const texts = value
    .slice(0, 3)
    .map(parameterText)
    .filter((text) => text !== null)
  return `[${texts.join('、')}${value.length > 3 ? `，另 ${value.length - 3} 项` : ''}]`
}
/**
 * 构建表格算子的公式说明与参数代入项。
 * @param context 公式上下文
 * @param description 算子说明配置
 */
export function tableExplanation(
  context: FormulaContext,
  description: Explanation,
): FormulaSpec {
  const visible = context.schema
    ? new Set(
        visibleFields(fieldsOf(context.schema), context.config).map(
          (field) => field.key,
        ),
      )
    : null
  const filled = description.parameters.flatMap(([key, label]) => {
    if (visible && !visible.has(key)) return []
    const text = parameterText(context.config[key])
    return text === null
      ? []
      : [equation(nameOf(label), opOf('='), nameOf(text))]
  })
  return {
    id: description.id,
    title: description.title,
    symbolic: description.expressions.map((expression) =>
      equation(varOf(expression)),
    ),
    filled: filled.length > 0 ? filled : null,
    fallback: filled.length > 0 ? null : NO_CONFIG,
    isOpen: false,
    legend: description.legend ?? [],
    notes: description.notes,
  }
}
