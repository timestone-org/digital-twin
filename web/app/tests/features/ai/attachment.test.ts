/** @fileoverview 附件转换、正文合并、图片提取与文件类型过滤的契约测试。 */
import { describe, expect, it } from 'vitest'
import type { AssistantParsedAttachment } from '@dt/contracts'

import {
  FALLBACK_ACCEPT,
  acceptOf,
  imagesOf,
  isImage,
  looksLikeImage,
  toPending,
  toPendingImage,
  withAttachments,
} from '@/features/ai/attachment'

/**
 * 构造服务端附件解析结果样例。
 * @param part 待覆盖的解析结果字段
 */
function parsed(
  part: Partial<AssistantParsedAttachment>,
): AssistantParsedAttachment {
  return { is_truncated: false, text: '', summary: '', ...part }
}

/**
 * 构造文本类待发送附件样例。
 * @param name 附件文件名
 * @param text 附件文本内容
 */
function textOne(name: string, text: string) {
  return { name, text, meta: '', dataUri: '' }
}

/** 文本附件待发条目转换测试。 */
describe('toPending', () => {
  /** 验证保留服务端提供的附件概况。 */
  it('概况直接用服务端算好的那一句，不在界面上另算一遍', () => {
    const one = toPending('点表.csv', parsed({ summary: '2 列 × 40 行' }))
    expect(one.meta).toBe('2 列 × 40 行')
  })

  /** 验证原样保留附件正文且不标记为图片。 */
  it('正文原样带过来，用户发出去前能核对助手将要看到什么', () => {
    const one = toPending('巡检.txt', parsed({ text: '一切正常' }))
    expect(one.text).toBe('一切正常')
    expect(isImage(one)).toBe(false)
  })
})

/** 图片附件待发条目转换测试。 */
describe('toPendingImage', () => {
  /** 验证生成带文件 MIME 类型的 data URI 并标记为图片。 */
  it('包成 data URI，并按文件自报的类型标注', () => {
    const file = new File([''], '现场.png', { type: 'image/png' })
    const one = toPendingImage(file, 'AAAA')
    expect(one.dataUri).toBe('data:image/png;base64,AAAA')
    expect(isImage(one)).toBe(true)
  })

  /** 验证图片概况标明仅本轮可见。 */
  it('概况里说清只这一轮看得见', () => {
    const file = new File([''], '现场.png', { type: 'image/png' })
    expect(toPendingImage(file, 'AAAA').meta).toContain('仅本轮')
  })
})

/** 附件合并进发送正文的格式测试。 */
describe('withAttachments', () => {
  /** 验证正文与文本附件按标题分隔合并。 */
  it('正文在前、附件在后，各自隔一个空行', () => {
    const text = withAttachments('照这张表绑', [textOne('点表.csv', 'a | b')])
    expect(text).toBe('照这张表绑\n\n参考文件 点表.csv：\na | b')
  })

  /** 验证仅有附件时不添加前置空行。 */
  it('没有正文时只发附件，不带空头', () => {
    const text = withAttachments('  ', [textOne('巡检.txt', '一切正常')])
    expect(text).toBe('参考文件 巡检.txt：\n一切正常')
  })

  /** 验证图片附件不并入正文文本。 */
  it('图不并进正文——它要进视觉档的图片块，摊成文字就没了', () => {
    const file = new File([''], '现场.png', { type: 'image/png' })
    const text = withAttachments('照着这张摆', [toPendingImage(file, 'AAAA')])
    expect(text).toBe('照着这张摆')
  })
})

/** 图片附件列表提取测试。 */
describe('imagesOf', () => {
  /** 验证仅返回图片类附件的 data URI。 */
  it('只挑图片类，文本类不掺进来', () => {
    const file = new File([''], '现场.png', { type: 'image/png' })
    const got = imagesOf([textOne('点表.csv', 'a'), toPendingImage(file, 'A')])
    expect(got).toEqual(['data:image/png;base64,A'])
  })
})

/** 文件选择器 accept 字符串生成测试。 */
describe('accept 名单', () => {
  /** 验证优先使用服务端提供的扩展名列表。 */
  it('用服务端下发的那一份', () => {
    expect(acceptOf(['.csv', '.png'])).toBe('.csv,.png')
  })

  /** 验证空扩展名列表时使用兜底 accept 值。 */
  it('服务端还没答上来时退到兜底，而不是给一个空 accept', () => {
    expect(acceptOf([])).toBe(FALLBACK_ACCEPT)
  })
})

/** 图片扩展名识别测试。 */
describe('looksLikeImage', () => {
  /** 验证忽略扩展名大小写区分图片文件。 */
  it('按后缀分路，大小写都认', () => {
    expect(looksLikeImage('现场.PNG')).toBe(true)
    expect(looksLikeImage('点表.csv')).toBe(false)
  })
})
