/**
 * @fileoverview 公式提议卡组件的功能契约测试，验证新建列与修改现有列使用不同标签语义色。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { DtTag } from '@dt/ui'

import FormulaProposalCard from '@/pages/Dataset/TableDetail/components/FormulaProposalCard.vue'

/**
 * 构造公式提议测试数据。
 * @param isExisting 是否针对现有列进行修改
 */
function proposal(isExisting: boolean) {
  return {
    columnKey: 'ratio',
    formula: '{a}/{b}',
    reading: 'a 除以 b',
    isExisting,
  }
}

/** 校验公式提议卡标签语义色。 */
describe('提议卡的标签色', () => {
  /** 验证新建列使用警示色且修改现有列使用信息色。 */
  it('新建一列用警示色，改现有列用信息色', () => {
    const fresh = mount(FormulaProposalCard, {
      props: { proposal: proposal(false) },
    })
    expect(fresh.getComponent(DtTag).props('intent')).toBe('warning')
    const existing = mount(FormulaProposalCard, {
      props: { proposal: proposal(true) },
    })
    expect(existing.getComponent(DtTag).props('intent')).toBe('info')
  })
})
