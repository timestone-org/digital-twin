/** @fileoverview DtPagination 分页计算函数的边界契约测试。 */
import { describe, expect, it } from 'vitest'

import {
  buildPageItems,
  clampPage,
  itemRange,
  pageCount,
} from '../../../src/components/DtPagination/pages'

/**
 * 将页码窗口序列格式化为单行字符串。
 * @param current 当前页码
 * @param count 总页数
 */
function shape(current: number, count: number): string {
  return buildPageItems(current, count)
    .map((item) => (item.kind === 'gap' ? '…' : String(item.page)))
    .join(' ')
}

/** 验证总页数计算行为。 */
describe('pageCount', () => {
  /** 验证不同总数与每页条数下的页数结果。 */
  it.each([
    [0, 10, 1],
    [1, 10, 1],
    [10, 10, 1],
    [11, 10, 2],
    [95, 10, 10],
    [100, 20, 5],
  ])('总 %i 条、每页 %i 条 → %i 页', (total, size, expected) => {
    expect(pageCount(total, size)).toBe(expected)
  })

  /** 验证总条数为 0 时至少返回 1 页。 */
  it('一条都没有也算一页——页码条整个消失时用户以为控件坏了', () => {
    expect(pageCount(0, 20)).toBe(1)
  })

  /** 验证非正每页条数时回退为 1 页。 */
  it('每页条数非法时退回一页，而不是除出 Infinity', () => {
    expect(pageCount(50, 0)).toBe(1)
    expect(pageCount(50, -10)).toBe(1)
  })
})

/** 验证页码范围夹取行为。 */
describe('clampPage', () => {
  /** 验证页码被夹取到合法页码区间。 */
  it.each([
    [0, 10, 1],
    [-3, 10, 1],
    [1, 10, 1],
    [7, 10, 7],
    [10, 10, 10],
    [11, 10, 10],
    [999, 10, 10],
  ])('页码 %i（共 %i 页）收回成 %i', (page, count, expected) => {
    expect(clampPage(page, count)).toBe(expected)
  })

  /** 验证非有限页码回退到第 1 页。 */
  it('NaN 与 Infinity 落回第一页而不是渗进渲染', () => {
    expect(clampPage(Number.NaN, 10)).toBe(1)
    expect(clampPage(Number.POSITIVE_INFINITY, 10)).toBe(1)
  })

  /** 验证小数页码会被截断为整数。 */
  it('小数页码截断取整', () => {
    expect(clampPage(3.9, 10)).toBe(3)
  })
})

/** 验证当前页条目区间计算行为。 */
describe('itemRange', () => {
  /** 验证首页条目区间从第 1 条开始。 */
  it('首页从第 1 条起', () => {
    expect(itemRange(1, 10, 95)).toEqual({ from: 1, to: 10 })
  })

  /** 验证中间页按每页条数计算起止区间。 */
  it('中间页按整页推进', () => {
    expect(itemRange(4, 10, 95)).toEqual({ from: 31, to: 40 })
  })

  /** 验证末页区间上界不超过总条数。 */
  it('末页只算到实际条数，不报出不存在的第 100 条', () => {
    expect(itemRange(10, 10, 95)).toEqual({ from: 91, to: 95 })
  })

  /** 验证总条数为 0 时起止两端均为 0。 */
  it('一条都没有时两端都是 0', () => {
    expect(itemRange(1, 10, 0)).toEqual({ from: 0, to: 0 })
  })

  /** 验证总条数不足一页时上界等于总条数。 */
  it('总数不足一页时上界就是总数', () => {
    expect(itemRange(1, 20, 3)).toEqual({ from: 1, to: 3 })
  })
})

/** 验证页码窗口序列与省略号生成规则。 */
describe('buildPageItems', () => {
  /** 验证单页场景仍返回第一页项。 */
  it('只有一页时也给出这一页，页码条不空着', () => {
    expect(shape(1, 1)).toBe('1')
  })

  /** 验证七页及以内全部直接展示。 */
  it('七页以内全部直出，不省略', () => {
    expect(shape(4, 7)).toBe('1 2 3 4 5 6 7')
  })

  /** 验证页码位于前段时仅在右侧展示省略号。 */
  it('八页起且停在前段时，只在右侧折省略号', () => {
    expect(shape(1, 8)).toBe('1 2 3 4 … 8')
    expect(shape(3, 8)).toBe('1 2 3 4 … 8')
  })

  /** 验证页码位于中段时左右两侧均展示省略号。 */
  it('停在中段时两侧各折一次', () => {
    expect(shape(5, 9)).toBe('1 … 4 5 6 … 9')
  })

  /** 验证页码位于后段时仅在左侧展示省略号。 */
  it('停在后段时只在左侧折省略号', () => {
    expect(shape(20, 20)).toBe('1 … 17 18 19 20')
    expect(shape(18, 20)).toBe('1 … 17 18 19 20')
  })

  /** 验证首尾页始终保留在窗口序列两端。 */
  it('首尾两页常驻——它们是跳到头尾唯一的一步入口', () => {
    const items = buildPageItems(50, 100)
    expect(items[0]).toEqual({ kind: 'page', page: 1, key: 'p1' })
    expect(items[items.length - 1]).toEqual({
      kind: 'page',
      page: 100,
      key: 'p100',
    })
  })

  /** 验证省略号不会替代紧邻首尾的单个页码。 */
  it('省略号紧邻首尾时不出现——那会把一个页码换成一个点不出去的点', () => {
    expect(shape(4, 9)).toBe('1 … 3 4 5 … 9')
    expect(shape(2, 9)).toBe('1 2 3 4 … 9')
  })

  /** 验证返回的每一项具有唯一 key。 */
  it('每一项的 key 互不相同，v-for 才不会拿下标凑合', () => {
    const keys = buildPageItems(5, 20).map((item) => item.key)
    expect(new Set(keys).size).toBe(keys.length)
  })
})
