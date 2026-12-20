/**
 * @fileoverview 分段条件公式卡片视图转换逻辑的测试套件，验证卡片数量、字段标识、兜底结构与无障碍标签。
 */
import { describe, expect, it } from 'vitest'

import { toCards } from '@/pages/Dataset/TableDetail/scripts/branchCards'

// 分段公式草稿测试夹具
const DRAFT = {
  arms: [
    { cond: '{a} > 8', value: '2' },
    { cond: '{a} > 6', value: '1' },
  ],
  otherwise: '0',
  form: 'IFS' as const,
}

/** 验证分段公式草稿转换为编辑卡片的规则。 */
describe('摊成卡片', () => {
  /** 验证每个条件分支与兜底分支各自生成一张卡片。 */
  it('每一档一张卡，末尾再加一张「否则」', () => {
    const cards = toCards(DRAFT)
    expect(cards).toHaveLength(3)
    expect(cards.map((one) => one.isElse)).toEqual([false, false, true])
  })

  /** 验证卡片字段标识与编辑插入约定一致。 */
  it('字段标识就是「插进哪一格」的约定', () => {
    const cards = toCards(DRAFT)
    expect(cards[0]?.fields.map((one) => one.id)).toEqual(['0.cond', '0.value'])
    expect(cards[1]?.fields.map((one) => one.id)).toEqual(['1.cond', '1.value'])
    expect(cards[2]?.fields.map((one) => one.id)).toEqual(['else'])
  })

  /** 验证兜底卡片仅包含取值字段而不包含条件字段。 */
  it('⚠ 兜底只有取值一格：它没有条件', () => {
    const cards = toCards(DRAFT)
    expect(cards[2]?.fields).toHaveLength(1)
    expect(cards[2]?.fields[0]?.tag).toBe('取')
  })

  /** 验证各卡片字段保留草稿原始文本。 */
  it('各格铺的是草稿里的原文', () => {
    const cards = toCards(DRAFT)
    expect(cards[0]?.fields.map((one) => one.text)).toEqual(['{a} > 8', '2'])
    expect(cards[2]?.fields[0]?.text).toBe('0')
  })

  /** 验证无条件分支时仍保留兜底卡片。 */
  it('一档都没有时也留着兜底那一张', () => {
    const cards = toCards({ arms: [], otherwise: '{a} + {b}', form: 'IF' })
    expect(cards).toHaveLength(1)
    expect(cards[0]?.isElse).toBe(true)
  })

  /** 验证所有卡片字段均具备非空无障碍标签。 */
  it('每一格都有读屏名：分段面里没有可见 label', () => {
    for (const card of toCards(DRAFT)) {
      for (const field of card.fields) expect(field.label).not.toBe('')
    }
  })
})
