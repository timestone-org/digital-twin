/** @fileoverview 台账公式的展示记号。只折叠明确分组，计算顺序和合法性由平台判定。 */
import { mathText } from '@/utils/mathText'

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

export function mathOperator(token: string): string {
  return OPERATORS.get(token) ?? mathText(token || '?')
}

export function numberLatex(value: string): string {
  const number = /^([+-]?(?:\d+\.?\d*|\.\d+))(?:[eE]([+-]?\d+))?$/u.exec(value)
  if (!number) return mathText(value || '?')
  return number[2] ? `${number[1]} \\times 10^{${number[2]}}` : value
}

export function casesLatex(rows: string[], otherwise: string): string {
  return `\\begin{cases}${[...rows, otherwise + ' & \\text{否则}'].join(' \\\\ ')}\\end{cases}`
}

export function functionLatex(name: string, args: string[]): string {
  const body = args.join(', \\allowbreak ')
  return `\\operatorname{${mathText(name)}}(${body})`
}

export function aggregateLatex(
  symbol: string,
  label: string,
  body: string,
): string {
  const sign = symbol === 'Σ' ? '\\sum' : `\\mathop{${mathText(symbol)}}`
  return `${sign}\\limits_{${label}}(${body})`
}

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

function hasCases(name: string, count: number): boolean {
  return (
    (name === 'IF' && count === 3) ||
    (name === 'IFS' && count >= 3 && count % 2 === 1)
  )
}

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

interface Piece {
  latex: string
  operator?: string
}
const TOKEN =
  /\s+|\{[^{}]+\}|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|@?[\p{L}_][\p{L}\p{N}_]*|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|\*\*|\/\/|==|!=|>=|<=|./gu
const GROUP_LIMIT = 64
const SOURCE_LIMIT = 2000

/** 只把相邻的完整项合成分式或上标。混合连乘、连除与连幂保留中缀写法。 */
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

function operatorAt(parts: Piece[], index: number): string {
  return parts[index]?.operator ?? ''
}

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

export type VariablePrinter = (label: string, key: string) => string

/** 有运算符或纯数字的列名保留边界，避免被读成算式或常数。 */
export function columnText(name: string): string {
  return mathText(
    /^[0-9.]+$|[+*/=<>−-]/u.test(name) ? '【' + name + '】' : name,
  )
}

interface Cursor {
  variable: VariablePrinter
  tokens: string[]
  index: number
}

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

function finishGroup(parts: Piece[], args: string[]): string[] {
  if (parts.length) args.push(line(parts))
  else if (args.length) throw new Error('缺少参数')
  return args
}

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

/** 无记号树的列表和草稿只排版现有内容，未闭合时显示完整原文。 */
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
