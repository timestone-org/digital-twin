/** @fileoverview 台账公式的展示记号。只折叠明确分组，计算顺序和合法性由平台判定。 */
import { mathText } from '@/utils/mathText'

// 运算符记号到 LaTeX 符号的映射表
const OPERATORS = new Map(
  Object.entries({
    '+': '+',
    '-': '-',
    '−': '-',
    '*': '\\times',
    '×': '\\times',
    '/': '\\div',
    '//': '\\mathbin{\\text{整除}}',
    整除: '\\mathbin{\\text{整除}}',
    '%': '\\bmod',
    mod: '\\bmod',
    '**': '\\mathbin{**}',
    '==': '=',
    '!=': '\\ne',
    '≠': '\\ne',
    '=': '=',
    '<': '<',
    '>': '>',
    '>=': '\\ge',
    '<=': '\\le',
    '≥': '\\ge',
    '≤': '\\le',
    and: '\\mathbin{\\text{且}}',
    or: '\\mathbin{\\text{或}}',
    not: '\\text{非}\\,',
    且: '\\mathbin{\\text{且}}',
    或: '\\mathbin{\\text{或}}',
  }),
)

/**
 * 将运算符记号转换为 LaTeX 符号。
 * @param token 运算符记号
 */
export function mathOperator(token: string): string {
  return OPERATORS.get(token) ?? mathText(token || '?')
}

/**
 * 将数值记号格式化为 LaTeX 表达式。
 * @param value 数值文本
 */
export function numberLatex(value: string): string {
  const number = /^([+-]?(?:\d+\.?\d*|\.\d+))(?:[eE]([+-]?\d+))?$/u.exec(value)
  if (!number) return mathText(value || '?')
  return number[2] ? `${number[1]} \\times 10^{${number[2]}}` : value
}

/**
 * 构建分段条件表达式的 LaTeX 文本。
 * @param rows 各条件分支的 LaTeX 行
 * @param otherwise 默认分支的 LaTeX 文本
 */
export function casesLatex(rows: string[], otherwise: string): string {
  return `\\begin{cases}${[...rows, otherwise + ' & \\text{否则}'].join(' \\\\ ')}\\end{cases}`
}

/**
 * 构建普通函数调用的 LaTeX 文本。
 * @param name 函数名
 * @param args 参数 LaTeX 列表
 */
export function functionLatex(name: string, args: string[]): string {
  const body = args.join(', \\allowbreak ')
  return `\\operatorname{${mathText(name)}}(${body})`
}

/**
 * 构建聚合调用的 LaTeX 文本。
 * @param symbol 聚合符号
 * @param label 下标范围说明
 * @param body 聚合体 LaTeX 文本
 */
export function aggregateLatex(
  symbol: string,
  label: string,
  body: string,
): string {
  const sign = symbol === 'Σ' ? '\\sum' : `\\mathop{${mathText(symbol)}}`
  return `${sign}\\limits_{${label}}(${body})`
}

// 聚合函数前缀到展示符号的映射表
const AGGREGATES = new Map(
  Object.entries({
    SUM: 'Σ',
    MIN: 'min',
    MAX: 'max',
    AVG: 'avg',
    COUNT: 'count',
    FIRST: 'first',
    LAST: 'last',
    ALL_ZERO: '全为零',
  }),
)

/**
 * 判断函数调用是否按分段条件形式展示。
 * @param name 函数名
 * @param count 参数个数
 */
function hasCases(name: string, count: number): boolean {
  return (
    (name === 'IF' && count === 3) ||
    (name === 'IFS' && count >= 3 && count % 2 === 1)
  )
}

/**
 * 将函数调用格式化为对应的 LaTeX 结构。
 * @param name 函数名
 * @param args 参数 LaTeX 列表
 */
function groupedCall(name: string, args: string[]): string {
  const [first, second] = args
  if (name === 'SQRT' && args.length === 1) return `\\sqrt{${first}}`
  if (name === 'POW' && args.length === 2)
    return `\\left(${first}\\right)^{${second}}`
  if (hasCases(name, args.length)) {
    const rows: string[] = []
    for (let i = 0; i < args.length - 1; i += 2)
      rows.push(`${args[i + 1]} & \\text{若}\\; ${args[i]}`)
    return casesLatex(rows, args.at(-1) ?? '')
  }
  return aggregateCall(name, args) ?? functionLatex(name, args)
}

/**
 * 尝试将聚合函数调用格式化为聚合 LaTeX 表达式。
 * @param name 函数名
 * @param args 参数 LaTeX 列表
 */
function aggregateCall(name: string, args: string[]): string | null {
  const match = /^([A-Z_]+)_(ALL|OVER)$/u.exec(name)
  if (!match) return null
  const [, prefix = '', suffix] = match
  const sym = AGGREGATES.get(prefix)
  if (!sym) return null
  const [body = '', windowLabel = ''] = args
  if (suffix === 'ALL' && args.length === 1)
    return aggregateLatex(sym, mathText('全表'), body)
  if (suffix === 'OVER' && args.length === 2)
    return aggregateLatex(sym, windowLabel, body)
  return null
}

/** 表达式片段的展示文本与可选运算符标记。 */
interface Piece {
  latex: string
  operator?: string
}
// 公式词法切分规则
const TOKEN =
  /\s+|\{[^{}]+\}|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|@?[\p{L}_][\p{L}\p{N}_]*|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|\*\*|\/\/|==|!=|>=|<=|./gu
const GROUP_LIMIT = 64 // 最大括号嵌套深度
const SOURCE_LIMIT = 2000 // 支持排版的源码最大字符数

/**
 * 将同层表达式片段拼接为 LaTeX，并将明确的单项分式或幂折叠为上下结构。
 * @param parts 表达式片段列表
 */
function line(parts: Piece[]): string {
  const output: string[] = []
  for (let i = 0; i < parts.length; i++) {
    const item = parts[i]
    if (!item) continue
    const next = parts[i + 1]
    if (canFold(parts, i)) {
      const right = parts[i + 2]?.latex
      output.push(
        next?.operator === '/'
          ? `\\frac{${item.latex}}{${right}}`
          : `{${item.latex}}^{${right}}`,
      )
      i += 2
    } else output.push(item.latex)
  }
  return output.join(' ')
}

/**
 * 读取指定位置片段的运算符标记。
 * @param parts 表达式片段列表
 * @param index 目标索引
 */
function operatorAt(parts: Piece[], index: number): string {
  return parts[index]?.operator ?? ''
}

/**
 * 判断指定位置的相邻项是否适合折叠为分式或上标。
 * @param parts 表达式片段列表
 * @param i 左侧项索引
 */
function canFold(parts: Piece[], i: number): boolean {
  const mark = operatorAt(parts, i + 1)
  if (mark !== '/' && mark !== '**') return false
  if (operatorAt(parts, i) || !parts[i + 2] || operatorAt(parts, i + 2))
    return false
  if (operatorAt(parts, i + 3) === '**') return false
  const left = operatorAt(parts, i - 1)
  return mark === '/'
    ? !['*', '/', '%', '//', '**'].includes(left)
    : left !== '**'
}

/** 将变量展示标签与唯一键转换为 LaTeX 片段的函数类型。 */
export type VariablePrinter = (label: string, key: string) => string

/**
 * 格式化列名展示文本，对含运算符或纯数字的名称添加边界标记。
 * @param name 列名文本
 */
export function columnText(name: string): string {
  return mathText(
    /^[0-9.]+$|[+*/=<>−-]/u.test(name) ? '【' + name + '】' : name,
  )
}

/** 词法遍历游标状态。 */
interface Cursor {
  variable: VariablePrinter
  tokens: string[]
  index: number
}

/**
 * 读取并转换当前游标处的单个表达式片段。
 * @param cursor 词法遍历游标
 * @param depth 当前嵌套深度
 */
function piece(cursor: Cursor, depth: number): Piece {
  const token = cursor.tokens[cursor.index++] ?? ''
  if (OPERATORS.has(token))
    return { operator: token, latex: mathOperator(token) }
  if (token === '(')
    return { latex: `\\left(${group(cursor, depth + 1).join(', ')}\\right)` }
  if (cursor.tokens[cursor.index] === '(' && /^@?[\p{L}_]/u.test(token)) {
    cursor.index++
    return { latex: groupedCall(token, group(cursor, depth + 1)) }
  }
  if (token.startsWith('{') && token.endsWith('}'))
    return { latex: cursor.variable(token.slice(1, -1), token) }
  if (/^[\d.]/u.test(token)) return { latex: numberLatex(token) }
  if (['"', "'", '{', '}'].includes(token))
    throw new Error('未闭合的文字或引用')
  return { latex: mathText(token) }
}

/**
 * 收尾当前分组的参数列表。
 * @param parts 当前参数的片段列表
 * @param args 已收集的参数列表
 */
function finishGroup(parts: Piece[], args: string[]): string[] {
  if (parts.length) args.push(line(parts))
  else if (args.length) throw new Error('缺少参数')
  return args
}

/**
 * 解析当前括号层级内的参数列表。
 * @param cursor 词法遍历游标
 * @param depth 当前嵌套深度
 */
function group(cursor: Cursor, depth: number): string[] {
  if (depth > GROUP_LIMIT) throw new Error('嵌套过深')
  const args: string[] = []
  let parts: Piece[] = []
  while (cursor.index < cursor.tokens.length) {
    const token = cursor.tokens[cursor.index]
    if (token === ')') {
      if (!depth) throw new Error('多余的右括号')
      cursor.index++
      return finishGroup(parts, args)
    }
    if (token === ',') {
      if (!parts.length || !depth) throw new Error('参数未完成')
      args.push(line(parts))
      parts = []
      cursor.index++
    } else parts.push(piece(cursor, depth))
  }
  if (depth) throw new Error('尚未闭合的调用')
  return [line(parts)]
}

/**
 * 将公式源码转换为展示用 LaTeX，无法完整解析时返回空值。
 * @param source 公式源码文本
 * @param variable 变量展示格式化函数
 */
export function sourceLatex(
  source: string,
  variable: VariablePrinter = columnText,
): string | null {
  if (!source.trim() || source.length > SOURCE_LIMIT) return null
  const tokens = source.match(TOKEN)?.filter((t) => t.trim()) ?? []
  try {
    return group({ tokens, variable, index: 0 }, 0)[0] ?? null
  } catch {
    return null
  }
}
