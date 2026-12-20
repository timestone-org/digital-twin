/** @fileoverview 将算子公式记法与公式树转换为 LaTeX 表达与行内片段。 */
import { mathText } from '@/utils/mathText'
import {
  formulaText,
  run,
  termItems,
  type FormulaNode,
  type FormulaTerm,
} from './formula'

// 数学符号到 LaTeX 命令映射
const SYMBOLS = new Map(
  Object.entries({
    ŷ: '\\hat{y}',
    x̂: '\\hat{x}',
    ȳ: '\\bar{y}',
    ē: '\\bar{e}',
    x̄: '\\bar{x}',
    Σ: '\\sum',
    'Σ⁻¹': '\\Sigma^{-1}',
    '·': '\\cdot',
    '×': '\\times',
    '−': '-',
    '…': '\\ldots',
    '∅': '\\varnothing',
    '⋄': '\\diamond',
    '⌊': '\\lfloor',
    '⌋': '\\rfloor',
    '\\': '\\setminus',
    '||': '\\Vert',
    ᵀ: '^{\\mathsf{T}}',
    ᴸ: '^{L}',
    ᴿ: '^{R}',
    '⁻¹': '^{-1}',
    '²': '^{2}',
    '′': '^{\\prime}',
    sum: '\\sum',
    product: '\\prod',
    argmin: '\\operatorname*{arg\\,min}',
    argmax: '\\operatorname*{arg\\,max}',
    in: '\\in',
    mod: '\\bmod',
    Normal: '\\mathcal{N}',
    PR: 'PR',
    kw: 'kw',
    floor: '\\operatorname{floor}',
    'x_floor(h)': 'x_{\\lfloor h \\rfloor}',
    'x_ceil(h)': 'x_{\\lceil h \\rceil}',
    'x@lagL_i': 'x^{\\mathrm{lag}\\, L}_{i}',
  }),
)

// 下标字符到普通字符映射
const SUBSCRIPTS = new Map(
  Object.entries({
    '₀': '0',
    '₁': '1',
    '₂': '2',
    '₃': '3',
    ᵢ: 'i',
    ⱼ: 'j',
    ₖ: 'k',
    ₘ: 'm',
    ₙ: 'n',
  }),
)

// 数学记法分词规则
const TOKEN =
  /x_(?:floor|ceil)\(h\)|x@lagL_i|Σ⁻¹|x[\u0302\u0304]|\|\||⁻¹|[₀₁₂₃ᵢⱼₖₘₙ]+|_[{(][a-zA-Z0-9,−+∈]+[})]|(?:_[a-zA-Z0-9]+)+(?:,[ck]\b)?|\^[πβLR]|[a-zA-Z]+|[\p{Script=Han}，。：；（）]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?|[^\s]/gu

/**
 * 将下标词项转换为 LaTeX 下标文本。
 * @param token 待转换的下标词项
 */
function subscript(token: string): string {
  if (SUBSCRIPTS.has(token.charAt(0)))
    return [...token].map((char) => SUBSCRIPTS.get(char)).join('')
  if (/^_[{(]/u.test(token)) return mathSymbol(token.slice(2, -1))
  const value = token.slice(1).replaceAll('_', '\\_')
  return value.length > 1 && !/^(ij|kj|aa|bb|ab|cj|.,.)$/u.test(value)
    ? `\\mathrm{${value}}`
    : value
}

/**
 * 将单个分词转换为 LaTeX 片段。
 * @param token 当前分词
 * @param offset 分词在源文本中的偏移位置
 * @param source 完整源文本
 */
function tokenLatex(token: string, offset: number, source: string): string {
  if (token === 'Σ' && /^Σ(?:_[a-z]|[)])/u.test(source.slice(offset)))
    return '\\Sigma'
  const symbol = SYMBOLS.get(token)
  if (symbol) return symbol
  if (token.startsWith('_') || SUBSCRIPTS.has(token.charAt(0)))
    return `_{${subscript(token)}}`
  if (token.startsWith('^') && token.length > 1) return `^{${token.slice(1)}}`
  return plainToken(token)
}

/**
 * 将普通标识符、数字或符号转换为 LaTeX 文本。
 * @param token 待转换的普通分词
 */
function plainToken(token: string): string {
  if (/^[a-zA-Z]{2,}$/u.test(token)) return `\\mathrm{${token}}`
  if (/^\d/u.test(token))
    return token.replace(/e([+-]?\d+)$/u, ' \\times 10^{$1}')
  if (/^[{}%$&#]$/u.test(token)) return '\\' + token
  if (/^[a-zA-Z+\-*/=,.:;()[\]|<>αβγδΔθρμνηπστΩ∈∧∨≥≤≠≈⇔⟺⋈∝→]$/u.test(token))
    return token
  return mathText(token)
}

/**
 * 将目录数学记法转换为 LaTeX 字符串。
 * @param source 数学记法源文本
 */
export function mathSymbol(source: string): string {
  return source
    .normalize('NFC')
    .replace(
      TOKEN,
      (token, offset: number, text: string) =>
        tokenLatex(token, offset, text) + ' ',
    )
    .trim()
}

/**
 * 生成 LaTeX 分式表达。
 * @param top 分子表达
 * @param bottom 分母表达
 */
function fraction(top: string, bottom: string): string {
  return `\\frac{${top}}{${bottom}}`
}

/**
 * 查找最外层除号位置，不存在时返回负数。
 * @param source 表达式文本
 */
function quotientAt(source: string): number {
  let depth = 0
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '(') depth++
    if (source[i] === ')') depth--
    if (depth === 0 && source[i] === '/') return i
  }
  return -1
}

// 复合表达式到 LaTeX 模板映射
const COMPOUND = new Map(
  Object.entries({
    't / 60000 +': '\\frac{t}{60000} +',
    '⌊N / K⌋': '\\left\\lfloor\\frac{N}{K}\\right\\rfloor',
    '⌊(t + Δ) / w⌋': '\\left\\lfloor\\frac{t+Δ}{w}\\right\\rfloor',
    '(x_i / x_(i−p) − 1) × 100':
      '\\left(\\frac{x_i}{x_{i-p}}-1\\right)\\times 100',
    'argmin(||y−Xβ||²/(2n) + α||β||₁)':
      '\\operatorname*{arg\\,min}\\left(\\frac{\\lVert y-Xβ\\rVert^2}{2n}+α\\lVert β\\rVert_1\\right)',
    'α·ρ||β||₁ + α·(1−ρ)||β||²/2':
      'α ρ\\lVert β\\rVert_1 + \\frac{α (1-ρ)}{2}\\lVert β\\rVert^2',
    'exp(clip((raw − τ) / scale, −30, 30))':
      '\\exp\\left(\\operatorname{clip}\\left(\\frac{\\mathrm{raw}-τ}{\\mathrm{scale}}, -30, 30\\right)\\right)',
    'mean(邻居局部密度 / 自身局部密度)':
      '\\operatorname{mean}\\left(\\frac{\\text{邻居局部密度}}{\\text{自身局部密度}}\\right)',
  }),
)

/**
 * 将算式表达式转换为 LaTeX 字符串。
 * @param source 表达式源文本
 */
function expression(source: string): string {
  const text = source.trim()
  const exact = COMPOUND.get(text)
  if (exact) return exact
  const root = /^(?:sqrt|√)\((.*)\)$/u.exec(text)
  if (root?.[1]) return `\\sqrt{${expression(root[1])}}`
  if (text.includes('; ') && text.includes(' = '))
    return text.split('; ').map(expression).join(' \\qquad ')
  if (text.includes(' = ')) return text.split(' = ').map(expression).join(' = ')
  if (text === '1.0 / 0.0' || text.includes(' / ratio / '))
    return mathSymbol(text)
  return quotient(text)
}

/**
 * 将除法表达式转换为 LaTeX 分式字符串。
 * @param text 除法表达式文本
 */
function quotient(text: string): string {
  const slash = quotientAt(text)
  if (slash < 0) return mathSymbol(text)
  const top = text.slice(0, slash).trim()
  const bottom = text.slice(slash + 1).trim()
  if (bottom.includes(' × ')) {
    const split = bottom.indexOf(' × ')
    const denominator = bottom.slice(0, split)
    const factor = bottom.slice(split + 3)
    return (
      fraction(mathSymbol(top), mathSymbol(denominator)) +
      ' \\times ' +
      mathSymbol(factor)
    )
  }
  return fraction(mathSymbol(top), expression(bottom))
}

/**
 * 将单个公式词项转换为 LaTeX 文本。
 * @param term 公式词项对象
 */
function termLatex(term: FormulaTerm): string {
  if (term.label) {
    const { before, value, after } = term.label
    return [mathSymbol(before), mathText(value), mathSymbol(after)]
      .join(' ')
      .trim()
  }
  if (term.kind === 'name') return mathText(term.text)
  if (term.kind === 'warn') return `\\boxed{${mathText(term.text)}}`
  return expression(term.text)
}

/**
 * 将同行词项序列转换为 LaTeX 文本。
 * @param terms 词项列表
 */
function runLatex(terms: readonly FormulaTerm[]): string {
  if (
    terms.some((term) => term.label) &&
    terms.some((term) => term.text === '·')
  ) {
    const [first = [], second = [], ...rest] = termItems(terms)
    const groups = [[...first, ...second], ...rest]
    return groups
      .map((group) => `{{} ${group.map(termLatex).join(' ')}}`)
      .join(' \\allowbreak \\; ')
  }
  return terms.map(termLatex).join(' ')
}

/**
 * 将单个公式节点转换为 LaTeX 文本。
 * @param node 公式节点
 */
function nodeLatex(node: FormulaNode): string {
  if (node.node === 'run') return runLatex(node.terms)
  if (node.node === 'frac')
    return fraction(formulaLatex(node.over), formulaLatex(node.under))
  if (node.node === 'sqrt') return `\\sqrt{${formulaLatex(node.of)}}`
  if (node.node === 'sum')
    return `\\sum_{${mathSymbol(node.from)}}^{${mathSymbol(node.to)}} ${formulaLatex(node.of)}`
  const rows = node.rows.map(
    (row) => `${formulaLatex(row.then)} & ${mathSymbol(row.when)}`,
  )
  return `\\begin{cases}${rows.join(' \\\\ ')}\\end{cases}`
}

/**
 * 将公式节点序列转换为 LaTeX 文本。
 * @param nodes 公式节点列表
 */
function formulaLatex(nodes: readonly FormulaNode[]): string {
  return nodes.map(nodeLatex).join(' ')
}

/**
 * 判断节点是否开启一条新的等式行。
 * @param node 公式节点
 */
function startsEquation(node: FormulaNode): boolean {
  if (node.node !== 'run') return false
  if (node.startsLine) return true
  if (node.terms[0]?.kind === 'op') return false
  return node.terms.some(
    (term) => term.kind === 'op' && (term.text === '=' || term.text === '⟺'),
  )
}

/**
 * 将公式节点序列按行拆分为 LaTeX 展示行与纯文本回退。
 * @param nodes 公式节点列表
 */
export function formulaLines(nodes: readonly FormulaNode[]) {
  const lines: FormulaNode[][] = []
  let current: FormulaNode[] = []
  for (const node of nodes) {
    const terms = node.node === 'run' ? node.terms : []
    const first = terms[0]
    const comma = first?.kind === 'op' && first.text === ','
    if (current.length && (comma || startsEquation(node))) {
      lines.push(current)
      current = []
    }
    current.push(comma ? run(...terms.slice(1)) : node)
  }
  if (current.length) lines.push(current)
  return lines.map((line) => ({
    latex: '\\displaystyle ' + formulaLatex(line),
    fallback: formulaText(line),
  }))
}

// 行内数学片段匹配规则
const INLINE =
  /yᵢ − β₀ − Σ βⱼ·xᵢⱼ|t = q\(n−1\)|h = \(n−1\)q|exp\(βⱼ\)|floor\(i × N \/ n\)|σ \/ \|均值\||\|β\||(?:[νσMbix]|I_j|R²)\s*[=≥≤<>]\s*(?:−?\d+(?:\.\d+)?|x)|n − 1|\bm_i\b|R²/gu

/**
 * 将说明文本拆分为普通文案与行内 LaTeX 片段。
 * @param text 原始说明文案
 */
export function inlineParts(text: string) {
  const parts: { offset: number; text: string; latex?: string }[] = []
  let offset = 0
  for (const match of text.matchAll(INLINE)) {
    if (match.index > offset)
      parts.push({ offset, text: text.slice(offset, match.index) })
    const value = match[0]
    parts.push({ offset: match.index, text: value, latex: mathSymbol(value) })
    offset = match.index + value.length
  }
  if (offset < text.length) parts.push({ offset, text: text.slice(offset) })
  return parts
}
