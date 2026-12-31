/** @fileoverview 验证引用按文档分组与页码区间合并行为。 */
import { describe, expect, it } from 'vitest'
import type { KnowledgeCitation } from '@dt/contracts'

import {
  groupedCitations,
  mergedSpans,
  pagesLabel,
} from '@/features/knowledgeChat/citationGroups'

/**
 * 构造测试用的知识库引用条目。
 * @param marker 引用角标
 * @param documentId 所属文档标识
 * @param page 起始页码，无页码时为 null
 * @param pageEnd 结束页码
 */
function cite(
  marker: string,
  documentId: string,
  page: number | null,
  pageEnd: number | null = null,
): KnowledgeCitation {
  return {
    marker,
    chunk_id: `c-${marker}`,
    document_id: documentId,
    document_title: documentId === 'd1' ? '现场手册' : '维护规程',
    base_name: '手册库',
    heading_path: '二、运行参数',
    where: page === null ? '二、运行参数' : `第 ${page} 页`,
    page,
    page_end: pageEnd,
    text: '正文',
    figures: [],
  }
}

/** 验证页码区间合并与格式化行为。 */
describe('页码区间合并', () => {
  /** 验证重叠与相邻页码区间合并为连续区间。 */
  it('重叠与相邻都合成一段', () => {
    expect(
      mergedSpans([
        { from: 4, to: 6 },
        { from: 7, to: 7 },
      ]),
    ).toEqual([{ from: 4, to: 7 }])
    expect(
      mergedSpans([
        { from: 4, to: 6 },
        { from: 5, to: 9 },
      ]),
    ).toEqual([{ from: 4, to: 9 }])
  })

  /** 验证不连续页码区间保持独立并按页码排序。 */
  it('隔开的保持两段，且按页排序', () => {
    expect(
      mergedSpans([
        { from: 9, to: 9 },
        { from: 4, to: 6 },
      ]),
    ).toEqual([
      { from: 4, to: 6 },
      { from: 9, to: 9 },
    ])
  })

  /** 验证页码区间列表格式化为可读文本。 */
  it('摊成一句给人看', () => {
    expect(
      pagesLabel([
        { from: 4, to: 6 },
        { from: 9, to: 9 },
      ]),
    ).toBe('4–6、9')
    expect(pagesLabel([])).toBe('')
  })
})

/** 验证引用按文档分组并保留首次引用顺序。 */
describe('按文档收拢', () => {
  /** 验证同文档引用合并为一组并汇总页码。 */
  it('同一份文档的几段并成一行，页码合并', () => {
    const made = groupedCitations([
      cite('①', 'd1', 4, 6),
      cite('②', 'd1', 9),
      cite('③', 'd2', 12),
    ])
    expect(made).toHaveLength(2)
    const [first, second] = made
    expect(first).toBeDefined()
    expect(second).toBeDefined()
    expect(pagesLabel(first?.pages ?? [])).toBe('4–6、9')
    expect(first?.items.map((one) => one.marker)).toEqual(['①', '②'])
    expect(pagesLabel(second?.pages ?? [])).toBe('12')
  })

  /** 验证文档分组顺序遵循首次被引用的先后。 */
  it('顺序是「第一次被引到」的先后，不是文件名', () => {
    const made = groupedCitations([cite('①', 'd2', 12), cite('②', 'd1', 4)])
    expect(made.map((one) => one.documentId)).toEqual(['d2', 'd1'])
  })

  /** 验证无页码引用返回空页码区间与空文本。 */
  it('没有页码的格式给空区间，不硬凑一个页码', () => {
    const [only] = groupedCitations([cite('①', 'd1', null)])
    expect(only?.pages).toEqual([])
    expect(pagesLabel(only?.pages ?? [])).toBe('')
  })

  /** 验证空引用列表返回空数组。 */
  it('一条都没有时给空数组', () => {
    expect(groupedCitations([])).toEqual([])
  })
})
