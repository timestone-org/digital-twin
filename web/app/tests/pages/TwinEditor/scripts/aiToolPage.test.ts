/** @fileoverview 验证工具分页对无效参数拒绝及空页、末页终止和大小写不敏感过滤契约。 */
import { describe, expect, it } from 'vitest'
import { pageItems } from '@/pages/TwinEditor/scripts/aiToolPage'

/**
 * 构造分页工具调用对象。
 * @param args 工具调用参数
 */
function call(args: Record<string, unknown>) {
  return { call_id: 'paging', name: 'twin.list_entities', arguments: args }
}

/** 验证孪生工具分页的边界条件与过滤行为。 */
describe('孪生工具分页边界', () => {
  /** 验证分页工具拒绝无效窗口参数或关键词类型。 */
  it.each([
    { page: 0 },
    { page: null },
    { limit: null },
    { page: -1 },
    { page: 1.5 },
    { page: true },
    { page: '2' },
    { limit: 0 },
    { limit: 21 },
    { limit: false },
    { keyword: 1 },
  ])('拒绝无效窗口或关键词 %j', (args) => {
    expect(() => pageItems([], call(args))).toThrow()
  })
  /** 验证空页和越界页码不返回下一页游标。 */
  it('空页和超过末页都不给下一页', () => {
    expect(pageItems([], call({})).metadata.next_page).toBeNull()
    expect(
      pageItems([{ id: 'one', name: '设备' }], call({ page: 2 })),
    ).toMatchObject({
      items: [],
      metadata: { total: 1, has_more: false, next_page: null },
    })
  })
  /** 验证关键词按名称与标识忽略大小写并去除首尾空白进行过滤。 */
  it('按名称与id忽略大小写过滤', () => {
    expect(
      pageItems(
        [
          { id: 'PUMP', name: '泵' },
          { id: 'valve', name: '阀' },
        ],
        call({ keyword: ' pump ' }),
      ).items,
    ).toEqual([{ id: 'PUMP', name: '泵' }])
  })
})
