/**
 * @fileoverview 召回文本高亮切片的匹配、区间合并与原文还原测试。
 */
import { describe, expect, it } from 'vitest'

import { splitByQuery } from '@/pages/Knowledge/scripts/highlight'

/**
 * 将高亮切片结果重新拼接为完整文本。
 * @param text 原始文本
 * @param query 检索问句
 */
function joined(text: string, query: string): string {
  return splitByQuery(text, query)
    .map((one) => one.text)
    .join('')
}

/**
 * 提取高亮切片结果中所有命中的片段文本。
 * @param text 原始文本
 * @param query 检索问句
 */
function hits(text: string, query: string): string[] {
  return splitByQuery(text, query)
    .filter((one) => one.isHit)
    .map((one) => one.text)
}

/** 召回文本高亮切片相关测试。 */
describe('splitByQuery', () => {
  /** 验证空查询或纯空白查询时整段不予高亮。 */
  it('空句或全是空白时整段一片、不亮', () => {
    expect(splitByQuery('主蒸汽压力 9.8 MPa', '')).toEqual([
      { text: '主蒸汽压力 9.8 MPa', isHit: false, start: 0 },
    ])
    expect(splitByQuery('主蒸汽压力', '   ')).toEqual([
      { text: '主蒸汽压力', isHit: false, start: 0 },
    ])
  })

  /** 验证空原文返回空切片列表。 */
  it('空正文出空数组，模板一片都不渲染', () => {
    expect(splitByQuery('', '压力')).toEqual([])
  })

  /** 验证无空格的中文连续词组可按整句高亮命中。 */
  it('中文没有空格，按整句命中', () => {
    expect(splitByQuery('主蒸汽压力上限 9.8 MPa', '主蒸汽压力')).toEqual([
      { text: '主蒸汽压力', isHit: true, start: 0 },
      { text: '上限 9.8 MPa', isHit: false, start: 5 },
    ])
  })

  /** 验证未命中任何检索词时返回单段非高亮文本。 */
  it('没命中就整段一片', () => {
    expect(splitByQuery('给水温度', '锅炉')).toEqual([
      { text: '给水温度', isHit: false, start: 0 },
    ])
  })

  /** 验证不同检索词的重叠命中区间会合并为同一高亮片段。 */
  it('两个词的命中区间重叠时并成一片，不出两个挨着的 mark', () => {
    expect(hits('主蒸汽压力上限 9.8 MPa', '蒸汽压力 压力上限')).toEqual([
      '蒸汽压力上限',
    ])
  })

  /** 验证同一检索词自身重叠匹配时合并为同一高亮片段。 */
  it('同一个词自身重叠也只亮一片', () => {
    expect(hits('aaa', 'aa')).toEqual(['aaa'])
  })

  /** 验证匹配忽略大小写且高亮保留原文大小写。 */
  it('忽略大小写，亮的是原文的写法', () => {
    expect(hits('额定压力 9.8 MPa，试验 12 mpa', 'mpa')).toEqual(['MPa', 'mpa'])
  })

  /** 验证标点符号仅作分隔符而不参与命中高亮。 */
  it('标点只用来切词，本身不算词', () => {
    expect(hits('压力上限与温度上限', '压力，温度！')).toEqual(['压力', '温度'])
    expect(hits('a. b', '.')).toEqual([])
  })

  /** 验证整句匹配优先于拆词匹配。 */
  it('整句优先于逐词：能整句命中的地方不被切碎', () => {
    expect(splitByQuery('a b a', 'a b')).toEqual([
      { text: 'a b', isHit: true, start: 0 },
      { text: ' ', isHit: false, start: 3 },
      { text: 'a', isHit: true, start: 4 },
    ])
  })

  /** 验证多处命中均可正确高亮且切片位置与原文一致。 */
  it('多处命中逐个亮，片段拼回去就是原文', () => {
    const text = '压力高时先降压力，再看温度；压力回落后复位'
    const parts = splitByQuery(text, '压力 温度')
    expect(parts.filter((one) => one.isHit)).toHaveLength(4)
    expect(joined(text, '压力 温度')).toBe(text)
    expect(parts.map((one) => one.start)).toEqual(
      parts.map((one) => text.indexOf(one.text, one.start)),
    )
  })

  /** 验证包含宽字符与表情符号的文本仍可完整还原。 */
  it('宽字符不丢：emoji 与全角混着也拼得回原文', () => {
    const text = '🔥 锅炉 Ａ 段超温，联锁动作'
    expect(joined(text, '锅炉 超温')).toBe(text)
    expect(hits(text, '锅炉 超温')).toEqual(['锅炉', '超温'])
  })
})
