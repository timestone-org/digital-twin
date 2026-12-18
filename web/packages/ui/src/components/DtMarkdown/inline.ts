/**
 * @fileoverview 一行文字里的行内标记：粗体、斜体、删除线、行内代码、链接。
 * 出来的是**结构**，由组件渲染成真实节点。
 *
 * ⚠ 全程不生成 HTML 字符串，因此也用不着 `v-html`。助手的正文里随时可能出现
 * 用户点位名带来的 `<`、或者模型复读回来的一段 HTML——走 `v-html` 的话那就是
 * 一个直通的 XSS 落点，而这一层的产出只能被渲染成文本节点。
 *
 * ⚠ 链接的协议**白名单放行**：`javascript:` 一类写进 `href` 会在点击时执行，
 * 而它看起来与普通链接一模一样。不在白名单里的一律降级成纯文字。
 */
import { atSource } from './renderKeys'

/** 行内的一段。 */
export type MdSpan =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'link'; href: string; spans: MdSpan[] }
  | { kind: 'strong'; spans: MdSpan[] }
  | { kind: 'em'; spans: MdSpan[] }
  | { kind: 'del'; spans: MdSpan[] }

/** 允许出现在 `href` 里的协议。⚠ 白名单，不是黑名单。 */
const SAFE_HREF = /^(?:https?:\/\/|mailto:|\/|#)/i
const WORD_CHAR = /[\p{L}\p{N}_]/u
const WHITESPACE_CHAR = /\s/
const MAX_INLINE_DEPTH = 16

interface RawMatch {
  index: number
  length: number
  build: (depth: number) => MdSpan
}

type Finder = (text: string, from: number) => RawMatch | null

function isWordAt(text: string, index: number): boolean {
  if (index < 0 || index >= text.length) return false
  return WORD_CHAR.test(text.charAt(index))
}

function indexOfNewline(text: string, from: number): number {
  const nl = text.indexOf('\n', from)
  return nl === -1 ? text.length : nl
}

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

/** 线性查找 `[text](href)`，无 `]` 或未接 `(` 时整段跳过，杜绝二次回溯。 */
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

/** 线性查找词边界单下划线 `_..._`（不跨行、不含内部 `_`），单遍 O(N)。 */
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
 * 线性查找词边界双下划线 `__...__`（允许跨行），单遍扫描杜绝回溯。
 * 若首个合法开定界符之后不存在任何合法闭定界符，后续开定界符同样无解，直接返回 null。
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

/** 线性查找成对定界符（`**...**` 或 `~~...~~`），无回溯。 */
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

/**
 * 查找器按**优先级**排：同一个位置上先命中的赢。
 * ⚠ 代码排第一：反引号里的 `**` 是字面量，不是加粗。
 * ⚠ `**` 排在 `*` 前面同理。
 * ⚠ 下划线要词边界：点位名与字段名里的 `_` 是字面量（同 CommonMark）。
 */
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
 * 把一段文字解成行内片段。
 * @param text 原文
 */
export function parseInline(text: string): MdSpan[] {
  return parseInlineWithDepth(text, 0)
}

function parseInlineWithDepth(text: string, depth: number): MdSpan[] {
  if (text === '') return []
  if (depth >= MAX_INLINE_DEPTH) {
    return [atSource({ kind: 'text', text }, 0)]
  }
  const spans: MdSpan[] = []
  // ⚠ 每个查找器缓存下一次命中位置：单调前进，避免每个 token 重复全尾扫描（O(N)）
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

function wrap(
  kind: 'strong' | 'em' | 'del',
  inner: string,
  depth: number,
): MdSpan {
  return { kind, spans: parseInlineWithDepth(inner, depth) }
}

/** 协议不在白名单里就降级成纯文字——看得见地址，但点不动。 */
function linkOf(text: string, href: string, depth: number): MdSpan {
  if (!SAFE_HREF.test(href)) return { kind: 'text', text: `${text}（${href}）` }
  return { kind: 'link', href, spans: parseInlineWithDepth(text, depth) }
}

/** 取第 n 个捕获组；没捕到就是空串。⚠ 不用 `!`，本仓禁非空断言。 */
function at(matched: RegExpExecArray, index: number): string {
  return matched[index] ?? ''
}
