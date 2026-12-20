/** @fileoverview 验证追加式游标列表的首屏加载、追加翻页、游标透传、失败恢复与作用域销毁行为。 */
import { describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import type { CursorPage } from '@dt/contracts'

import { BizError } from '@/api/client'
import { describeAcDataError } from '@/pages/Hvac/AcData/scripts/acDataError'
import { useCursorList } from '@/composables/useCursorList'

/**
 * 构造测试游标分页响应。
 * @param items 当前页条目
 * @param next 下一页游标
 */
function page(items: string[], next: string | null = null): CursorPage<string> {
  return { items, next, has_more: next !== null }
}

/** 验证追加式游标列表的基本翻页行为。 */
describe('useCursorList', () => {
  /** 验证首屏加载会替换列表并更新下一页标志。 */
  it('首屏替换整份列表，并记下有没有下一页', async () => {
    const list = useCursorList(
      () => Promise.resolve(page(['a'], 'C1')),
      describeAcDataError,
    )
    await list.reload()
    expect(list.items.value).toEqual(['a'])
    expect(list.hasMore.value).toBe(true)
  })

  /** 验证加载更多会将结果追加到现有列表末尾。 */
  it('加载更多是追加，不是替换', async () => {
    const fetcher = vi
      .fn<(after: string | null) => Promise<CursorPage<string>>>()
      .mockResolvedValueOnce(page(['a'], 'C1'))
      .mockResolvedValueOnce(page(['b']))
    const list = useCursorList(fetcher, describeAcDataError)
    await list.reload()
    await list.loadMore()
    expect(list.items.value).toEqual(['a', 'b'])
    expect(list.hasMore.value).toBe(false)
  })

  /** 验证下一页游标会原样透传给取数函数。 */
  it('游标原样带回去当 after，一个字符都不动', async () => {
    const fetcher = vi
      .fn<(after: string | null) => Promise<CursorPage<string>>>()
      .mockResolvedValueOnce(page(['a'], 'eyJ0cyI6ICIyMDI2In0='))
      .mockResolvedValueOnce(page(['b']))
    const list = useCursorList(fetcher, describeAcDataError)
    await list.reload()
    await list.loadMore()
    expect(fetcher.mock.calls[0]?.[0]).toBeNull()
    expect(fetcher.mock.calls[1]?.[0]).toBe('eyJ0cyI6ICIyMDI2In0=')
  })

  /** 验证没有下一页时不再发起加载更多请求。 */
  it('没有下一页时点不出请求', async () => {
    const fetcher = vi
      .fn<(after: string | null) => Promise<CursorPage<string>>>()
      .mockResolvedValue(page(['a']))
    const list = useCursorList(fetcher, describeAcDataError)
    await list.reload()
    await list.loadMore()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  /** 验证加载更多进行中不会重复发起请求。 */
  it('上一次追加还没回来时不重复发起——连点两下只该取一页', async () => {
    const fetcher = vi
      .fn<(after: string | null) => Promise<CursorPage<string>>>()
      .mockResolvedValueOnce(page(['a'], 'C1'))
      .mockReturnValueOnce(new Promise(() => undefined))
    const list = useCursorList(fetcher, describeAcDataError)
    await list.reload()
    void list.loadMore()
    await list.loadMore()
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  /** 验证刷新失败时清空列表并记录错误原因。 */
  it('失败时清空列表并记下原因，不留着上一段的行冒充新数据', async () => {
    const fetcher = vi
      .fn<(after: string | null) => Promise<CursorPage<string>>>()
      .mockResolvedValueOnce(page(['a'], 'C1'))
      .mockRejectedValueOnce(new BizError(51601, '外部数据源不可用', 503, 't'))
    const list = useCursorList(fetcher, describeAcDataError)
    await list.reload()
    await list.reload()
    expect(list.items.value).toEqual([])
    expect(list.hasMore.value).toBe(false)
    expect(list.problem.value?.kind).toBe('unavailable')
  })
})

/** 验证追加失败保留数据与作用域销毁忽略晚到结果。 */
describe('useCursorList 的失败与卸载', () => {
  /** 验证加载更多失败时保留已有条目和游标以便重试。 */
  it('加载更多失败只报错，已经摊开的行与游标都留着，能接着重试', async () => {
    const fetcher = vi
      .fn<(after: string | null) => Promise<CursorPage<string>>>()
      .mockResolvedValueOnce(page(['a'], 'C1'))
      .mockRejectedValueOnce(new BizError(50000, '炸了', 500, 't'))
      .mockResolvedValueOnce(page(['b']))
    const list = useCursorList(fetcher, describeAcDataError)
    await list.reload()
    await list.loadMore()
    expect(list.items.value).toEqual(['a'])
    expect(list.hasMore.value).toBe(true)
    expect(list.problem.value).not.toBeNull()
    await list.loadMore()
    expect(fetcher.mock.calls[2]?.[0]).toBe('C1')
    expect(list.items.value).toEqual(['a', 'b'])
  })

  /** 验证作用域销毁后迟到结果不会写入列表状态。 */
  it('作用域销毁后迟到的那一页不再写状态', async () => {
    /** 占位结算函数。 */
    let settle: (value: CursorPage<string>) => void = () => undefined
    const scope = effectScope()
    const list = scope.run(() =>
      useCursorList(
        () =>
          new Promise<CursorPage<string>>((resolve) => {
            settle = resolve
          }),
        describeAcDataError,
      ),
    )
    if (list === undefined) throw new Error('没挂上')
    const pending = list.reload()
    scope.stop()
    settle(page(['late']))
    await pending
    expect(list.items.value).toEqual([])
  })
})
