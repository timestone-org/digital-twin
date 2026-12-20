/**
 * @fileoverview 知识库原件后缀识别与预览方式映射测试。
 */
import { describe, expect, it } from 'vitest'

import {
  previewKindOf,
  suffixOf,
} from '@/pages/Knowledge/scripts/documentPreview'

// 系统支持接收的文件后缀集合
const ACCEPTED = [
  '.md',
  '.markdown',
  '.txt',
  '.text',
  '.log',
  '.html',
  '.htm',
  '.json',
  '.docx',
  '.xlsx',
  '.xlsm',
  '.pptx',
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
] as const

// 支持接收但不提供在线预览的后缀集合
const NO_PREVIEW = ['.pptx'] as const

/** 原件预览方式映射相关测试。 */
describe('原件的画法', () => {
  /** 验证除明确不预览的格式外，所有可接收后缀均有对应预览方式。 */
  it('收得进来的后缀，除了明确不画的那几种，都有画法', () => {
    const missing = ACCEPTED.filter(
      (one) => previewKindOf(`手册${one}`) === 'none',
    )
    expect(missing).toEqual([...NO_PREVIEW])
  })

  /** 验证未知后缀或无后缀文件名均返回不预览。 */
  it('认不出的后缀退到「不画」，不猜一个画法', () => {
    expect(previewKindOf('归档.zip')).toBe('none')
    expect(previewKindOf('没有后缀的文件')).toBe('none')
  })

  /** 验证后缀识别与预览方式映射忽略大小写。 */
  it('后缀不分大小写', () => {
    expect(previewKindOf('图纸.PDF')).toBe('pdf')
    expect(suffixOf('图纸.PDF')).toBe('.pdf')
  })

  /** 验证多点文件名仅依据最后一个后缀判定预览方式。 */
  it('只认最后一个点之后那一段', () => {
    expect(suffixOf('2026.09.报表.xlsx')).toBe('.xlsx')
    expect(previewKindOf('2026.09.报表.xlsx')).toBe('sheet')
  })

  /** 验证各类文本格式分别映射到对应的预览方式。 */
  it('文本族各自走各自的画法', () => {
    expect(previewKindOf('说明.md')).toBe('markdown')
    expect(previewKindOf('运行.log')).toBe('text')
    expect(previewKindOf('配置.json')).toBe('json')
    expect(previewKindOf('说明.txt')).toBe('text')
    expect(previewKindOf('页面.html')).toBe('html')
  })
})
