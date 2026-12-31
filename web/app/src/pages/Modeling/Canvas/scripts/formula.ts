/** @fileoverview 算子公式树结构定义与纯文本序列化。 */
import { niceNumber } from './numbers'

/** 公式词项的语义类别。 */
export type FormulaTermKind = 'var' | 'num' | 'op' | 'name' | 'warn'

/** 公式中的单个词项。 */
export interface FormulaTerm {
  text: string
  kind: FormulaTermKind
  label?: { before: string; value: string; after: string }
}

/** 分段公式中的单个条件分支。 */
export interface FormulaCase {
  when: string
  then: FormulaNode[]
}

/** 公式语法树节点。 */
export type FormulaNode =
  | { node: 'run'; terms: FormulaTerm[]; startsLine?: boolean }
  | { node: 'frac'; over: FormulaNode[]; under: FormulaNode[] }
  | { node: 'sqrt'; of: FormulaNode[] }
  | { node: 'sum'; from: string; to: string; of: FormulaNode[] }
  | { node: 'cases'; rows: FormulaCase[] }

/**
 * 创建变量词项。
 * @param text 变量文本
 */
export const varOf = (text: string): FormulaTerm => ({ text, kind: 'var' })
/**
 * 创建运算符词项。
 * @param text 运算符文本
 */
export const opOf = (text: string): FormulaTerm => ({ text, kind: 'op' })
/**
 * 创建名称词项。
 * @param text 名称文本
 */
export const nameOf = (text: string): FormulaTerm => ({ text, kind: 'name' })
/**
 * 创建保留原始列名的词项。
 * @param value 列名文本
 * @param before 列名前缀
 * @param after 列名后缀
 */
export function columnOf(value: string, before = '', after = ''): FormulaTerm {
  return {
    kind: 'var',
    text: before + value + after,
    label: { before, value, after },
  }
}
/**
 * 创建提示词项。
 * @param text 提示文本
 */
export const warnOf = (text: string): FormulaTerm => ({ text, kind: 'warn' })

/**
 * 创建格式化后的数值词项。
 * @param value 数值
 */
export const numOf = (value: number): FormulaTerm => ({
  text: niceNumber(value),
  kind: 'num',
})

/**
 * 创建行内词项序列节点。
 * @param terms 词项列表
 */
export const run = (...terms: FormulaTerm[]): FormulaNode => ({
  node: 'run',
  terms,
})
/**
 * 创建独立起行的等式节点。
 * @param terms 词项列表
 */
export const equation = (...terms: FormulaTerm[]): FormulaNode => ({
  node: 'run',
  terms,
  startsLine: true,
})
/**
 * 创建分式节点。
 * @param over 分子节点列表
 * @param under 分母节点列表
 */
export const frac = (
  over: FormulaNode[],
  under: FormulaNode[],
): FormulaNode => ({ node: 'frac', over, under })
/**
 * 创建平方根节点。
 * @param of 被开方节点列表
 */
export const sqrt = (of: FormulaNode[]): FormulaNode => ({ node: 'sqrt', of })
/**
 * 创建求和节点。
 * @param from 求和下限
 * @param to 求和上限
 * @param of 求和体节点列表
 */
export const sum = (
  from: string,
  to: string,
  of: FormulaNode[],
): FormulaNode => ({ node: 'sum', from, to, of })
/**
 * 创建分段公式节点。
 * @param rows 分支条件与表达式列表
 */
export const cases = (rows: FormulaCase[]): FormulaNode => ({
  node: 'cases',
  rows,
})

// 数学符号到 ASCII 文本的映射表
const ASCII: Record<string, string> = {
  ŷ: 'y',
  β: 'b',
  α: 'alpha',
  σ: 'sigma',
  ν: 'nu',
  π: 'pi',
  Σ: 'sum',
  Δ: 'delta',
  '√': 'sqrt',
  '·': '*',
  '×': '*',
  '−': '-',
  '≥': '>=',
  '≤': '<=',
  '≠': '!=',
  '≈': '~=',
  '⌊': 'floor(',
  '⌋': ')',
  '…': '...',
  '∅': 'null',
  '₀': '0',
  '₁': '1',
  '₂': '2',
  ᵢ: 'i',
  ⱼ: 'j',
  ₖ: 'k',
  ₘ: 'm',
  ₙ: 'n',
  '²': '^2',
}

const TIGHT = new Set(['*', '/', '^']) // 两侧不留空格的运算符
const NO_SPACE_BEFORE = new Set([')', ']', ',', '^2']) // 前侧不留空格的符号
const NO_SPACE_AFTER = new Set(['(', '[']) // 后侧不留空格的符号

/**
 * 将文本中的数学符号转换为 ASCII 表达。
 * @param text 待转换文本
 */
function asciiOf(text: string): string {
  return [...text.normalize('NFC')]
    .map((glyph) => ASCII[glyph] ?? glyph)
    .join('')
}

/**
 * 按运算符间距规则拼接公式片段。
 * @param pieces 待拼接的片段列表
 */
function joined(pieces: string[]): string {
  let text = ''
  let last = ''
  for (const piece of pieces) {
    if (piece === '') continue
    const tight =
      TIGHT.has(piece) ||
      TIGHT.has(last) ||
      NO_SPACE_BEFORE.has(piece) ||
      NO_SPACE_AFTER.has(last)
    text += text === '' || tight ? piece : ` ${piece}`
    last = piece
  }
  return text
}

/**
 * 将单个公式节点转换为 ASCII 片段列表。
 * @param node 公式节点
 */
function piecesOf(node: FormulaNode): string[] {
  if (node.node === 'run') return node.terms.map((term) => asciiOf(term.text))
  if (node.node === 'frac') {
    return [`(${formulaText(node.over)}) / (${formulaText(node.under)})`]
  }
  if (node.node === 'sqrt') return [`sqrt(${formulaText(node.of)})`]
  if (node.node === 'sum') {
    const range = `${asciiOf(node.from)}..${asciiOf(node.to)}`
    return [`sum(${range}, ${formulaText(node.of)})`]
  }
  const rows = node.rows.map(
    (row) => `${formulaText(row.then)} 若 ${asciiOf(row.when)}`,
  )
  return [`{ ${rows.join('; ')} }`]
}

/**
 * 将公式节点序列序列化为单行纯文本。
 * @param nodes 公式节点列表
 */
export function formulaText(nodes: readonly FormulaNode[]): string {
  return joined(nodes.flatMap(piecesOf))
}

const BREAKING = new Set(['+', '−', '=', '≥', '≤', '<', '>', '≠', '≈', ',']) // 允许前置换行的运算符

/**
 * 按允许断行的顶层运算符将词项分组。
 * @param terms 词项列表
 */
export function termItems(terms: readonly FormulaTerm[]): FormulaTerm[][] {
  const items: FormulaTerm[][] = []
  let current: FormulaTerm[] = []
  let depth = 0
  for (const term of terms) {
    const op = term.kind === 'op' ? term.text : ''
    if (op === '(') depth++
    if (op === ')') depth--
    if (depth === 0 && BREAKING.has(op) && current.length > 0) {
      items.push(current)
      current = []
    }
    current.push(term)
  }
  if (current.length > 0) items.push(current)
  return items
}
