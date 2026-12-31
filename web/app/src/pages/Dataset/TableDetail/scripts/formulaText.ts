/** @fileoverview 台账公式编辑器的文本插入片段、引用提取与分支公式拆分拼接工具。 */

import type { InsertPayload } from '@/features/dataset-formula/text'
export {
  columnRef,
  externalRef,
  spliceText,
} from '@/features/dataset-formula/text'
export type { InsertPayload } from '@/features/dataset-formula/text'

/** 分支公式的单个条件与取值项。 */
export interface BranchArm {
  cond: string
  value: string
}

/** 分支公式编辑表单的草稿结构。 */
export interface BranchDraft {
  arms: BranchArm[]
  otherwise: string
  form: 'IF' | 'IFS'
}

/** 构造公式插入片段所需的函数目录项。 */
export interface SnippetFunction {
  name: string
  min_args: number
  signature: string
}

/**
 * 从函数签名中提取建议的时间窗口字面量。
 * @param signature 函数签名文本
 */
export function windowHint(signature: string): string | null {
  const found = /'([^']+)'/.exec(signature)
  return found?.[1] ?? null
}

/**
 * 生成函数的插入片段与目标光标位置。
 * @param fn 函数目录项
 * @param selection 当前选中的文本
 */
export function functionSnippet(
  fn: SnippetFunction,
  selection = '',
): InsertPayload {
  if (fn.min_args === 0) {
    const snippet = `${fn.name}()`
    return { snippet, caret: snippet.length }
  }
  const hint = windowHint(fn.signature)
  const tail = hint === null ? '' : `, '${hint}'`
  if (selection !== '') {
    const snippet = `${fn.name}(${selection}${tail})`
    return { snippet, caret: snippet.length }
  }
  return { snippet: `${fn.name}(${tail})`, caret: fn.name.length + 1 }
}

/**
 * 生成库公式调用片段与目标光标位置。
 * @param code 库公式标识
 */
export function librarySnippet(code: string): InsertPayload {
  return { snippet: `@${code}()`, caret: code.length + 2 }
}

/**
 * 将运算符速查文本拆分为可逐个插入的符号列表。
 * @param value 运算符速查文本
 */
export function operatorTokens(value: string): string[] {
  const trimmed = value.trim()
  return trimmed === '' ? [] : trimmed.split(/\s+/)
}

/**
 * 生成运算符插入片段与目标光标位置。
 * @param symbol 运算符符号
 */
export function operatorSnippet(symbol: string): InsertPayload {
  if (symbol === '(' || symbol === ')') {
    return { snippet: symbol, caret: symbol.length }
  }
  const snippet = ` ${symbol} `
  return { snippet, caret: snippet.length }
}

/**
 * 生成带引号的时间窗口字面量片段与目标光标位置。
 * @param unit 时间窗口标识
 */
export function windowSnippet(unit: string): InsertPayload {
  const snippet = `'${unit}'`
  return { snippet, caret: snippet.length }
}

/**
 * 将分支公式草稿拼接为单行公式文本。
 * @param draft 分支公式草稿
 */
export function composeBranches(draft: BranchDraft): string {
  const parts = draft.arms.flatMap((arm) => [arm.cond.trim(), arm.value.trim()])
  parts.push(draft.otherwise.trim())
  const name = draft.arms.length > 1 ? 'IFS' : draft.form
  return `${name}(${parts.join(', ')})`
}

/**
 * 将单条分支公式文本拆分为草稿结构；无法识别时返回 null。
 * @param formula 公式原文
 */
export function splitBranches(formula: string): BranchDraft | null {
  const text = formula.trim()
  const head = /^(IFS|IF)\s*\(/.exec(text)
  if (head === null || !text.endsWith(')')) return null
  const form = head[1] === 'IFS' ? 'IFS' : 'IF'
  const parts = splitTopLevel(text.slice(head[0].length, -1))
  if (parts === null || !isBranchArity(form, parts.length)) return null
  return { arms: armsOf(parts), otherwise: parts[parts.length - 1] ?? '', form }
}

/**
 * 校验参数数量是否符合指定分支函数的要求。
 * @param form 分支函数名
 * @param count 参数个数
 */
function isBranchArity(form: 'IF' | 'IFS', count: number): boolean {
  return form === 'IF' ? count === 3 : count >= 3 && count % 2 === 1
}

/**
 * 将除末项兜底值外的参数两两组合为分支项列表。
 * @param parts 拆分后的顶层参数列表
 */
function armsOf(parts: readonly string[]): BranchArm[] {
  const arms: BranchArm[] = []
  for (let at = 0; at + 1 < parts.length - 1; at += 2) {
    arms.push({ cond: parts[at] ?? '', value: parts[at + 1] ?? '' })
  }
  return arms
}

// 圆括号与方括号的嵌套深度增量
const DEPTH_STEP: Record<string, number> = {
  '(': 1,
  '[': 1,
  ')': -1,
  ']': -1,
}
const QUOTES = `'"` // 支持的字符串引号字符

/**
 * 按顶层逗号拆分参数文本；结构不完整时返回 null。
 * @param inner 函数括号内的参数文本
 */
function splitTopLevel(inner: string): string[] | null {
  const cuts = topLevelCommas(inner)
  if (cuts === null) return null
  const parts: string[] = []
  let from = 0
  for (const at of cuts) {
    parts.push(inner.slice(from, at))
    from = at + 1
  }
  parts.push(inner.slice(from))
  return parts.map((one) => one.trim())
}

/**
 * 查找顶层逗号下标列表；括号未配对或引号未闭合时返回 null。
 * @param inner 函数括号内的参数文本
 */
function topLevelCommas(inner: string): number[] | null {
  const cuts: number[] = []
  let depth = 0
  let quote = ''
  for (let at = 0; at < inner.length; at += 1) {
    const char = inner.charAt(at)
    const quoted = quote !== '' || QUOTES.includes(char)
    quote = quoteAfter(char, quote)
    if (quoted) continue
    depth += DEPTH_STEP[char] ?? 0
    if (depth < 0) return null
    if (char === ',' && depth === 0) cuts.push(at)
  }
  return depth === 0 && quote === '' ? cuts : null
}

/**
 * 计算读取当前字符后的引号状态。
 * @param char 当前字符
 * @param quote 当前字符之前的引号状态
 */
function quoteAfter(char: string, quote: string): string {
  if (quote !== '') return char === quote ? '' : quote
  return QUOTES.includes(char) ? char : ''
}

/**
 * 提取公式文本中出现的全部列引用标识集合。
 * @param formula 公式原文
 */
export function referencedKeys(formula: string): Set<string> {
  const found = new Set<string>()
  for (const match of formula.matchAll(/\{([^{}]+)\}/g)) {
    const key = match[1]?.trim()
    if (key !== undefined && key !== '') found.add(key)
  }
  return found
}
