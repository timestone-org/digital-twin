/** @fileoverview 按检索词将正文切分为命中与未命中片段。 */

/** 文本高亮片段，包含文本内容、是否命中与原文起始偏移。 */
export interface HighlightPart {
  text: string
  isHit: boolean
  start: number
}

/** 正文中的起止字符偏移区间。 */
interface Range {
  start: number
  end: number
}

const SEPARATORS = /[\s\p{P}\p{S}]+/u // 分词分隔字符
const ONLY_SEPARATORS = /^[\s\p{P}\p{S}]+$/u // 纯分隔字符判断

/**
 * 从检索句中提取去重且按长度降序排列的待高亮词项。
 * @param query 检索句
 */
function queryTerms(query: string): string[] {
  const whole = query.trim().toLowerCase()
  if (whole === '') return []
  const seen = new Set<string>()
  for (const one of [whole, ...whole.split(SEPARATORS)]) {
    if (one !== '' && !ONLY_SEPARATORS.test(one)) seen.add(one)
  }
  return [...seen].sort((a, b) => b.length - a.length)
}

/**
 * 查找全部词项在正文中的命中区间，按起始偏移升序排列。
 * @param haystack 待检索正文
 * @param terms 检索词项列表
 */
function hitRanges(haystack: string, terms: readonly string[]): Range[] {
  const found: Range[] = []
  for (const term of terms) {
    let from = haystack.indexOf(term)
    while (from !== -1) {
      found.push({ start: from, end: from + term.length })
      from = haystack.indexOf(term, from + 1)
    }
  }
  return found.sort((a, b) => a.start - b.start)
}

/**
 * 合并重叠或相邻的命中区间。
 * @param ranges 按起点排序的命中区间列表
 */
function mergeRanges(ranges: readonly Range[]): Range[] {
  const merged: Range[] = []
  for (const one of ranges) {
    const last = merged[merged.length - 1]
    if (last !== undefined && one.start <= last.end) {
      last.end = Math.max(last.end, one.end)
    } else {
      merged.push({ ...one })
    }
  }
  return merged
}

/**
 * 按检索词将正文切分为高亮与普通片段；无命中时返回完整原文片段。
 * @param text 待切分的正文
 * @param query 检索句
 */
export function splitByQuery(text: string, query: string): HighlightPart[] {
  if (text === '') return []
  const lowered = text.toLowerCase()
  const haystack = lowered.length === text.length ? lowered : text
  const ranges = mergeRanges(hitRanges(haystack, queryTerms(query)))
  if (ranges.length === 0) return [{ text, isHit: false, start: 0 }]
  const parts: HighlightPart[] = []
  let cursor = 0
  for (const { start, end } of ranges) {
    if (start > cursor) {
      parts.push({
        text: text.slice(cursor, start),
        isHit: false,
        start: cursor,
      })
    }
    parts.push({ text: text.slice(start, end), isHit: true, start })
    cursor = end
  }
  if (cursor < text.length) {
    parts.push({ text: text.slice(cursor), isHit: false, start: cursor })
  }
  return parts
}
