/** @fileoverview 列表空态在有无筛选条件时的文案区分契约测试。 */
import { describe, expect, it } from 'vitest'

import { listEmptyState } from '@/utils/listEmpty'

const BLANK = { title: '尚未导入点位', hint: '在左侧浏览树中勾选并导入。' } // 无筛选时的默认空态文案

/** 验证无筛选条件时原样返回页面默认空态。 */
describe('没有筛选条件时', () => {
  /** 验证未筛选时直接返回调用方提供的默认空态。 */
  it('原样给各页自己写的引导：只有它们知道下一步该去哪', () => {
    const state = listEmptyState({
      isFiltered: false,
      subject: '点位',
      keyword: '',
      blank: BLANK,
    })

    expect(state).toEqual(BLANK)
  })

  /** 验证纯空白关键词仍视为无筛选并保持默认空态。 */
  it('关键词只有空白也算没筛：空格不该把引导换掉', () => {
    const state = listEmptyState({
      isFiltered: false,
      subject: '点位',
      keyword: '   ',
      blank: BLANK,
    })

    expect(state).toEqual(BLANK)
  })
})

/** 验证有筛选条件但无结果时的空态文案。 */
describe('筛出来是空的时候', () => {
  /** 验证搜索无结果时提示未匹配并包含关键词。 */
  it('说的是没匹配上，而不是一个都没有', () => {
    const state = listEmptyState({
      isFiltered: true,
      subject: '点位',
      keyword: 'temp',
      blank: BLANK,
    })

    expect(state.title).toBe('没有匹配的点位')
    expect(state.hint).toContain('temp')
  })

  /** 验证筛选空态不包含导入或新建引导。 */
  it('绝不留下「去导入 / 去新建」这类引导', () => {
    const state = listEmptyState({
      isFiltered: true,
      subject: '点位',
      keyword: 'temp',
      blank: BLANK,
    })

    expect(state.hint).not.toContain('导入')
    expect(state.title).not.toBe(BLANK.title)
  })

  /** 验证仅条件筛选时提示调整筛选条件且不提及关键词。 */
  it('只按下拉筛选时不提「名字含」：那时候根本没输过词', () => {
    const state = listEmptyState({
      isFiltered: true,
      subject: '空调',
      keyword: '',
      blank: { title: '暂无空调' },
    })

    expect(state.title).toBe('没有匹配的空调')
    expect(state.hint).toContain('调整筛选条件')
    expect(state.hint).not.toContain('名字含')
  })

  /** 验证筛选关键词在文案中去除首尾空白。 */
  it('关键词两头的空白不带进文案里', () => {
    const state = listEmptyState({
      isFiltered: true,
      subject: '点位',
      keyword: '  temp  ',
      blank: BLANK,
    })

    expect(state.hint).toContain('「temp」')
  })
})
