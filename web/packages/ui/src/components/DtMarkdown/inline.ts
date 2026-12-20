/**
 * @fileoverview 解析 Markdown 行内标记（粗体、斜体、删除线、行内代码与安全链接）为结构化片段。
 */
import { atSource } from './renderKeys'

/** 行内标记片段类型。 */
export type MdSpan =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'link'; href: string; spans: MdSpan[] }
  | { kind: 'strong'; spans: MdSpan[] }
  | { kind: 'em'; spans: MdSpan[] }
  | { kind: 'del'; spans: MdSpan[] }

const SAFE_HREF = /^(?:https?:\/\/|mailto:|\/|#)/i // 允许出现在链接地址中的协议白名单
const WORD_CHAR = /[\p{L}\p{N}_]/u // 词字符匹配正则
const WHITESPACE_CHAR = /\s/ // 空白字符匹配正则
const MAX_INLINE_DEPTH = 16 // 行内嵌套解析深度上限

/** 单个行内标记的匹配结果。 */
interface RawMatch {
  index: number
  length: number
  build: (depth: number) => MdSpan
}

/** 行内标记查找函数类型。 */
type Finder = (text: string, from: number) => RawMatch | null

/**
 * 判断指定位置字符是否为词字符。
 * @param text 待检查文本
 * @param index 字符索引
 */
function isWordAt(text: string, index: number): boolean {
  if (index < 0 || index >= text.length) return false
  return WORD_CHAR.test(text.charAt(index))
}

/**
 * 查找从指定位置起的下一个换行符位置，不存在时返回文本长度。
 * @param text 待检查文本
 * @param from 起始索引
 */
function indexOfNewline(text: string, from: number): number {
  const nl = text.indexOf('\n', from)
  return nl === -1 ? text.length : nl
}

/**
 * 基于正则表达式创建行内标记查找器。
 * @param pattern 匹配正则
 * @param build 匹配结果转片段的构造函数
 */
function findRegex(
  pattern: RegExp,
  build: (matched: RegExpExecArray, depth: number) => MdSpan,
): Finder {
  return (text: string, from: number): RawMatch | null => {
    pattern.lastIndex = from
    const matched = pattern.exec(text)
    if (matched === null) return null
    return {
      index: matched.index,
      length: matched[0].length,
      build: (depth) => build(matched, depth),
    }
  }
}

/**
 * 查找行内链接标记。
 * @param text 待解析文本
 * @param from 起始索引
 */
function findLink(text: string, from: number): RawMatch | null {
  let pos = from
  while (pos < text.length) {
    const open = text.indexOf('[', pos)
    if (open === -1) return null
    const close = text.indexOf(']', open + 1)
    if (close === -1) return null
    const lineEnd = indexOfNewline(text, open + 1)
    if (close >= lineEnd) {
      pos = lineEnd + 1
      continue
    }
    if (text.charAt(close + 1) !== '(') {
      pos = close + 1
      continue
    }
    let end = close + 2
    while (end < text.length) {
      const ch = text.charAt(end)
      if (ch === ')' || WHITESPACE_CHAR.test(ch)) break
      end += 1
    }
    if (end < text.length && text.charAt(end) === ')') {
      const label = text.slice(open + 1, close)
      const href = text.slice(close + 2, end)
      return {
        index: open,
        length: end + 1 - open,
        build: (depth) => linkOf(label, href, depth),
      }
    }
    pos = close + 2
  }
  return null
}

/**
 * 查找词边界单下划线斜体标记。
 * @param text 待解析文本
 * @param from 起始索引
 */
function findSingleUnderscore(text: string, from: number): RawMatch | null {
  let pos = from
  while (pos < text.length) {
    const open = text.indexOf('_', pos)
    if (open === -1) return null
    if (isWordAt(text, open - 1)) {
      pos = open + 1
      continue
    }
    const next = text.indexOf('_', open + 1)
    if (next === -1) return null
    const lineEnd = indexOfNewline(text, open + 1)
    if (next >= lineEnd) {
      pos = lineEnd + 1
      continue
    }
    if (next > open + 1 && !isWordAt(text, next + 1)) {
      const inner = text.slice(open + 1, next)
      return {
        index: open,
        length: next + 1 - open,
        build: (depth) => wrap('em', inner, depth),
      }
    }
    pos = next + 1
  }
  return null
}

/**
 * 查找词边界双下划线粗体标记。
 * @param text 待解析文本
 * @param from 起始索引
 */
function findDoubleUnderscore(text: string, from: number): RawMatch | null {
  let pos = from
  while (pos < text.length) {
    const open = text.indexOf('__', pos)
    if (open === -1) return null
    if (isWordAt(text, open - 1)) {
      pos = open + 1
      continue
    }
    const close = findClosingDoubleUnderscore(text, open + 2)
    if (close === -1) return null
    const inner = text.slice(open + 2, close)
    return {
      index: open,
      length: close + 2 - open,
      build: (depth) => wrap('strong', inner, depth),
    }
  }
  return null
}

/**
 * 查找匹配的闭合双下划线位置。
 * @param text 待解析文本
 * @param start 起始搜索索引
 */
function findClosingDoubleUnderscore(text: string, start: number): number {
  let cursor = start + 1
  while (cursor + 2 <= text.length) {
    const hit = text.indexOf('__', cursor)
    if (hit === -1) return -1
    if (!isWordAt(text, hit + 2)) return hit
    cursor = hit + 1
  }
  return -1
}

/**
 * 创建成对定界符行内标记查找器。
 * @param delim 定界符字符串
 * @param kind 生成的片段类型
 */
function findPairedDelim(delim: '**' | '~~', kind: 'strong' | 'del'): Finder {
  return (text: string, from: number): RawMatch | null => {
    const open = text.indexOf(delim, from)
    if (open === -1) return null
    const close = text.indexOf(delim, open + 3)
    if (close === -1) return null
    const inner = text.slice(open + 2, close)
    return {
      index: open,
      length: close + 2 - open,
      build: (depth) => wrap(kind, inner, depth),
    }
  }
}

// 按优先级排列的行内标记查找器
const FINDERS: readonly Finder[] = [
  findRegex(/`([^`\n]+)`/g, (m) => ({ kind: 'code', text: at(m, 1) })),
  findLink,
  findPairedDelim('**', 'strong'),
  findDoubleUnderscore,
  findPairedDelim('~~', 'del'),
  findRegex(/\*([^*\n]+)\*/g, (m, depth) => wrap('em', at(m, 1), depth)),
  findSingleUnderscore,
]

/**
 * 将一段文本解析为行内片段数组。
 * @param text 原文文本
 */
export function parseInline(text: string): MdSpan[] {
  return parseInlineWithDepth(text, 0)
}

/**
 * 按当前递归深度解析行内片段。
 * @param text 原文文本
 * @param depth 当前嵌套深度
 */
function parseInlineWithDepth(text: string, depth: number): MdSpan[] {
  if (text === '') return []
  if (depth >= MAX_INLINE_DEPTH) {
    return [atSource({ kind: 'text', text }, 0)]
  }
  const spans: MdSpan[] = []
  const cached: Array<RawMatch | null | undefined> = FINDERS.map(
    () => undefined,
  )
  let cursor = 0
  while (cursor < text.length) {
    const hit = nextEarliest(text, cursor, cached)
    if (hit === null) {
      spans.push(atSource({ kind: 'text', text: text.slice(cursor) }, cursor))
      break
    }
    if (hit.index > cursor) {
      spans.push(
        atSource({ kind: 'text', text: text.slice(cursor, hit.index) }, cursor),
      )
    }
    spans.push(atSource(hit.build(depth + 1), hit.index))
    cursor = hit.index + hit.length
  }
  return spans
}

/**
 * 从各查找器中选择最早出现的匹配结果。
 * @param text 待解析文本
 * @param cursor 当前游标位置
 * @param cached 各查找器的命中缓存
 */
function nextEarliest(
  text: string,
  cursor: number,
  cached: Array<RawMatch | null | undefined>,
): RawMatch | null {
  let best: RawMatch | null = null
  for (const [i, finder] of FINDERS.entries()) {
    let found = cached[i]
    if (found === undefined || (found !== null && found.index < cursor)) {
      found = finder(text, cursor)
      cached[i] = found
    }
    if (found === null) continue
    if (best === null || found.index < best.index) {
      best = found
      if (best.index === cursor) break
    }
  }
  return best
}

/**
 * 将内部文本递归解析并包装为指定强调类型片段。
 * @param kind 片段类型
 * @param inner 内部原文文本
 * @param depth 当前嵌套深度
 */
function wrap(
  kind: 'strong' | 'em' | 'del',
  inner: string,
  depth: number,
): MdSpan {
  return { kind, spans: parseInlineWithDepth(inner, depth) }
}

/**
 * 构造链接片段，协议不在白名单内时降级为纯文本。
 * @param text 链接显示文本
 * @param href 链接目标地址
 * @param depth 当前嵌套深度
 */
function linkOf(text: string, href: string, depth: number): MdSpan {
  if (!SAFE_HREF.test(href)) return { kind: 'text', text: `${text}（${href}）` }
  return { kind: 'link', href, spans: parseInlineWithDepth(text, depth) }
}

/**
 * 读取正则匹配结果中的指定捕获组，缺失时返回空串。
 * @param matched 正则匹配数组
 * @param index 捕获组索引
 */
function at(matched: RegExpExecArray, index: number): string {
  return matched[index] ?? ''
}
