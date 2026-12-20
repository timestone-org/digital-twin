/** @fileoverview 知识库引用的按文档分组与页码区间合并工具。 */
import type { KnowledgeCitation } from '@dt/contracts'

/** 连续页码区间。 */
export interface PageSpan {
  from: number
  to: number
}

/** 同一文档下聚合的引用分组。 */
export interface CitationGroup {
  documentId: string
  documentTitle: string
  baseName: string
  pages: readonly PageSpan[]
  items: readonly KnowledgeCitation[]
}

/**
 * 将页码区间格式化为简短文本。
 * @param spans 已合并的页码区间列表
 */
export function pagesLabel(spans: readonly PageSpan[]): string {
  return spans
    .map((one) =>
      one.from === one.to ? `${one.from}` : `${one.from}–${one.to}`,
    )
    .join('、')
}

/**
 * 将重叠或相邻的页码区间合并为有序的不重叠区间。
 * @param spans 原始页码区间列表
 */
export function mergedSpans(spans: readonly PageSpan[]): PageSpan[] {
  const sorted = [...spans].sort((a, b) => a.from - b.from || a.to - b.to)
  const made: PageSpan[] = []
  for (const one of sorted) {
    const last = made[made.length - 1]
    if (last !== undefined && one.from <= last.to + 1) {
      last.to = Math.max(last.to, one.to)
      continue
    }
    made.push({ ...one })
  }
  return made
}

/**
 * 提取单条引用对应的页码区间，无页码时返回空值。
 * @param one 知识库引用记录
 */
function spanOf(one: KnowledgeCitation): PageSpan | null {
  if (one.page === null) return null
  return { from: one.page, to: one.page_end ?? one.page }
}

/** 分组聚合时的中间累加结构。 */
interface Building extends CitationGroup {
  spans: PageSpan[]
}

/**
 * 按文档首次出现顺序将引用聚合为文档分组。
 * @param items 回答实际引用的记录列表
 */
export function groupedCitations(
  items: readonly KnowledgeCitation[],
): CitationGroup[] {
  const made = new Map<string, Building>()
  for (const one of items) {
    const found: Building = made.get(one.document_id) ?? {
      documentId: one.document_id,
      documentTitle: one.document_title,
      baseName: one.base_name,
      pages: [],
      items: [],
      spans: [],
    }
    found.items = [...found.items, one]
    const span = spanOf(one)
    if (span !== null) found.spans.push(span)
    made.set(one.document_id, found)
  }
  return [...made.values()].map((one) => ({
    documentId: one.documentId,
    documentTitle: one.documentTitle,
    baseName: one.baseName,
    pages: mergedSpans(one.spans),
    items: one.items,
  }))
}
