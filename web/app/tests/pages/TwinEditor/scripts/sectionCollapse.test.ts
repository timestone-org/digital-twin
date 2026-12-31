/** @fileoverview 验证检查器分区折叠状态的默认值与跨实体记忆行为。 */
import { afterEach, describe, expect, it } from 'vitest'

import {
  __resetSectionCollapse,
  isSectionOpen,
  setSectionOpen,
} from '@/pages/TwinEditor/scripts/sectionCollapse'

afterEach(__resetSectionCollapse)

/** 验证未操作分区的默认展开状态读取。 */
describe('初值', () => {
  /** 验证未曾切换的分区沿用调用方提供的默认展开状态。 */
  it('没点过时按调用方给的初值', () => {
    expect(isSectionOpen('显隐', true)).toBe(true)
    expect(isSectionOpen('按距离行为', false)).toBe(false)
  })
})

/** 验证用户切换分区后的跨实体记忆与分节隔离行为。 */
describe('记忆', () => {
  /** 验证用户切换过的分区状态优先于后续传入的初值。 */
  it('点过之后按用户的来，初值不再起作用', () => {
    setSectionOpen('按距离行为', true)

    expect(isSectionOpen('按距离行为', false)).toBe(true)
  })

  /** 验证同名分区的折叠状态在不同实体间保持一致。 */
  it('折叠一节之后，另一个实体的同名节也是折叠的', () => {
    setSectionOpen('显隐', false)

    expect(isSectionOpen('显隐', true)).toBe(false)
  })

  /** 验证不同分区之间的折叠状态相互独立。 */
  it('各节互不影响', () => {
    setSectionOpen('外观', false)

    expect(isSectionOpen('外观', true)).toBe(false)
    expect(isSectionOpen('字段', true)).toBe(true)
  })
})
