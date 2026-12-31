/** @fileoverview Markdown 块级解析器，将原文解析为标题、段落、代码块、列表、引用、表格与分隔线等块结构。 */
import { parseInline, type MdSpan } from './inline'
import { atSource } from './renderKeys'

/** Markdown 块结构联合类型。 */
export type MdBlock =
  | { kind: 'heading'; level: number; spans: MdSpan[] }
  | { kind: 'paragraph'; spans: MdSpan[] }
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'list'; ordered: boolean; start: number; items: MdBlock[][] }
  | { kind: 'quote'; blocks: MdBlock[] }
  | { kind: 'table'; head: MdSpan[][]; rows: MdSpan[][][] }
  | { kind: 'rule' }

/** 单次块解析结果及下一行位置。 */
interface Taken {
  block: MdBlock
  next: number
}

/** 尝试从指定行解析单个块的函数签名。 */
type Taker = (
  lines: readonly string[],
  at: number,
  depth: number,
) => Taken | null

const FENCE = /^\s*(?:```|~~~)\s*(\S*)\s*$/ // 代码围栏起始行匹配规则
const FENCE_END = /^\s*(?:```|~~~)\s*$/ // 代码围栏结束行匹配规则
const HEADING = /^(#{1,6})\s+(.*)$/ // 标题行匹配规则
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/ // 分隔线匹配规则
const QUOTE = /^\s*>\s?(.*)$/ // 引用行匹配规则
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/ // 列表项匹配规则
const TABLE_RULE_CHARS = /^[\s:|-]+$/ // 表格分隔行允许的字符集合
const MAX_BLOCK_DEPTH = 32 // 块级嵌套最大深度

/**
 * 判断指定行是否为表格分隔行。
 * @param line 待检查的文本行
 */
function isTableRule(line: string): boolean {
  return line.includes('-') && TABLE_RULE_CHARS.test(line)
}

/**
 * 将 Markdown 原文解析为块列表。
 * @param source 原文内容
 */
export function parseMarkdown(source: string): MdBlock[] {
  return parseBlocks(source.replace(/\r\n?/g, '\n').split('\n'), 0)
}

/**
 * 解析文本行数组为块列表。
 * @param lines 文本行数组
 * @param depth 当前嵌套深度
 */
function parseBlocks(lines: readonly string[], depth: number): MdBlock[] {
  const blocks: MdBlock[] = []
  let cursor = 0
  while (cursor < lines.length) {
    if ((lines[cursor] ?? '').trim() === '') {
      cursor += 1
      continue
    }
    const taken = takeBlock(lines, cursor, depth)
    blocks.push(atSource(taken.block, cursor))
    cursor = taken.next
  }
  return blocks
}

// 按优先级依次尝试解析各类块结构
const TAKERS: readonly Taker[] = [
  takeFence,
  takeHeading,
  takeRule,
  takeQuote,
  takeTable,
  takeList,
]

/**
 * 从指定位置解析单个块，未匹配专用块时按段落处理。
 * @param lines 文本行数组
 * @param at 起始行索引
 * @param depth 当前嵌套深度
 */
function takeBlock(lines: readonly string[], at: number, depth: number): Taken {
  for (const take of TAKERS) {
    const taken = take(lines, at, depth)
    if (taken !== null) return taken
  }
  return takeParagraph(lines, at, depth)
}

/**
 * 判断指定行是否开启一个新的块结构。
 * @param lines 文本行数组
 * @param at 行索引
 * @param depth 当前嵌套深度
 */
function startsBlock(
  lines: readonly string[],
  at: number,
  depth: number,
): boolean {
  const line = lines[at] ?? ''
  if (FENCE.test(line) || HEADING.test(line) || RULE.test(line)) {
    return true
  }
  if (depth < MAX_BLOCK_DEPTH && (QUOTE.test(line) || ITEM.test(line))) {
    return true
  }
  return line.includes('|') && isTableRule(lines[at + 1] ?? '')
}

/**
 * 尝试解析围栏代码块，未闭合时包含至文本末尾。
 * @param lines 文本行数组
 * @param at 起始行索引
 */
function takeFence(lines: readonly string[], at: number): Taken | null {
  const opened = FENCE.exec(lines[at] ?? '')
  if (opened === null) return null
  const body: string[] = []
  let cursor = at + 1
  while (cursor < lines.length && !FENCE_END.test(lines[cursor] ?? '')) {
    body.push(lines[cursor] ?? '')
    cursor += 1
  }
  const lang = opened[1] ?? ''
  return {
    block: { kind: 'code', lang, text: body.join('\n') },
    next: cursor + 1,
  }
}

/**
 * 尝试解析标题块。
 * @param lines 文本行数组
 * @param at 起始行索引
 */
function takeHeading(lines: readonly string[], at: number): Taken | null {
  const matched = HEADING.exec(lines[at] ?? '')
  if (matched === null) return null
  return {
    block: {
      kind: 'heading',
      level: (matched[1] ?? '#').length,
      spans: parseInline(matched[2] ?? ''),
    },
    next: at + 1,
  }
}

/**
 * 尝试解析分隔线块。
 * @param lines 文本行数组
 * @param at 起始行索引
 */
function takeRule(lines: readonly string[], at: number): Taken | null {
  if (!RULE.test(lines[at] ?? '')) return null
  return { block: { kind: 'rule' }, next: at + 1 }
}

/**
 * 尝试解析引用块。
 * @param lines 文本行数组
 * @param at 起始行索引
 * @param depth 当前嵌套深度
 */
function takeQuote(
  lines: readonly string[],
  at: number,
  depth: number,
): Taken | null {
  if (depth >= MAX_BLOCK_DEPTH || !QUOTE.test(lines[at] ?? '')) return null
  const body: string[] = []
  let cursor = at
  while (cursor < lines.length) {
    const matched = QUOTE.exec(lines[cursor] ?? '')
    if (matched === null) break
    body.push(matched[1] ?? '')
    cursor += 1
  }
  return {
    block: { kind: 'quote', blocks: parseBlocks(body, depth + 1) },
    next: cursor,
  }
}

/**
 * 尝试解析表格块。
 * @param lines 文本行数组
 * @param at 起始行索引
 */
function takeTable(lines: readonly string[], at: number): Taken | null {
  const head = lines[at] ?? ''
  if (!head.includes('|')) return null
  if (!isTableRule(lines[at + 1] ?? '')) return null
  const rows: MdSpan[][][] = []
  let cursor = at + 2
  while (cursor < lines.length && (lines[cursor] ?? '').includes('|')) {
    rows.push(atSource(cellsOf(lines[cursor] ?? ''), cursor))
    cursor += 1
  }
  return { block: { kind: 'table', head: cellsOf(head), rows }, next: cursor }
}

/**
 * 将表格行拆分为已解析的行内单元格列表。
 * @param line 表格行文本
 */
function cellsOf(line: string): MdSpan[][] {
  let offset = 0
  return line
    .replace(/^\s*\|/, '')
    .replace(/\|\s*$/, '')
    .split('|')
    .map((cell) => {
      const spans = atSource(parseInline(cell.trim()), offset)
      offset += cell.length + 1
      return spans
    })
}

/** 列表项首行的解析信息。 */
interface ItemHead {
  indent: number
  ordered: boolean
  start: number
  text: string
}

/**
 * 解析列表项首行的缩进、有序标记、起始序号与正文。
 * @param line 文本行
 */
function matchItem(line: string): ItemHead | null {
  const matched = ITEM.exec(line)
  if (matched === null) return null
  const marker = matched[2] ?? '-'
  const ordered = /\d/.test(marker)
  return {
    indent: (matched[1] ?? '').length,
    ordered,
    start: ordered ? Number.parseInt(marker, 10) : 1,
    text: matched[3] ?? '',
  }
}

/**
 * 尝试解析有序或无序列表块。
 * @param lines 文本行数组
 * @param at 起始行索引
 * @param depth 当前嵌套深度
 */
function takeList(
  lines: readonly string[],
  at: number,
  depth: number,
): Taken | null {
  if (depth >= MAX_BLOCK_DEPTH) return null
  const first = matchItem(lines[at] ?? '')
  if (first === null) return null
  const items: MdBlock[][] = []
  let cursor = at
  for (;;) {
    const head = matchItem(lines[cursor] ?? '')
    if (head === null || head.ordered !== first.ordered) break
    const body = takeItemBody(lines, cursor + 1, head.indent)
    items.push(
      atSource(parseBlocks([head.text, ...body.lines], depth + 1), cursor),
    )
    cursor = skipLooseBlank(lines, body.next, first.ordered)
  }
  const block: MdBlock = {
    kind: 'list',
    ordered: first.ordered,
    start: first.start,
    items,
  }
  return { block, next: cursor }
}

/**
 * 收集列表项缩进更深的续行并剥离外层缩进。
 * @param lines 文本行数组
 * @param at 续行起始索引
 * @param indent 当前列表项缩进列数
 */
function takeItemBody(
  lines: readonly string[],
  at: number,
  indent: number,
): { lines: string[]; next: number } {
  const kept: string[] = []
  let cursor = at
  while (cursor < lines.length) {
    const line = lines[cursor] ?? ''
    const leading = leadingSpaces(line)
    if (line.trim() === '' || leading <= indent) break
    kept.push(line.slice(Math.min(leading, indent + 2)))
    cursor += 1
  }
  return { lines: kept, next: cursor }
}

/**
 * 跳过同类列表项之间的空行以保持列表连续。
 * @param lines 文本行数组
 * @param at 起始行索引
 * @param ordered 当前列表是否有序
 */
function skipLooseBlank(
  lines: readonly string[],
  at: number,
  ordered: boolean,
): number {
  let cursor = at
  while ((lines[cursor] ?? '').trim() === '' && cursor < lines.length) {
    cursor += 1
  }
  const next = matchItem(lines[cursor] ?? '')
  return next !== null && next.ordered === ordered ? cursor : at
}

/**
 * 解析段落块并保留内部换行。
 * @param lines 文本行数组
 * @param at 起始行索引
 * @param depth 当前嵌套深度
 */
function takeParagraph(
  lines: readonly string[],
  at: number,
  depth: number,
): Taken {
  const kept: string[] = []
  let cursor = at
  while (cursor < lines.length) {
    const line = lines[cursor] ?? ''
    if (line.trim() === '') break
    if (cursor > at && startsBlock(lines, cursor, depth)) break
    kept.push(line.trim())
    cursor += 1
  }
  const spans = parseInline(kept.join('\n'))
  return { block: { kind: 'paragraph', spans }, next: cursor }
}

/**
 * 计算文本行开头的空白字符数量。
 * @param line 文本行
 */
function leadingSpaces(line: string): number {
  return line.length - line.trimStart().length
}
