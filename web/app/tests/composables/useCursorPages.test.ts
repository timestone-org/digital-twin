/** @fileoverview 验证单页游标翻页的后台刷新、前进后退、游标重置、失败清空与作用域销毁行为。 */
import { describe, expect, it, vi, type Mock } from 'vitest'
import type { CursorPage } from '@dt/contracts'
import { effectScope } from 'vue'

import { describeError } from '@/composables/useAsyncList'
import { useCursorPages } from '@/composables/useCursorPages'

/** 游标分页取数函数签名。 */
type Fetcher = (after: string | null) => Promise<CursorPage<string>>

/**
 * 构造测试游标分页响应。
 * @param items 当前页条目
 * @param next 下一页游标
 */
function page(items: string[], next: string | null = null): CursorPage<string> {
  return { items, next, has_more: next !== null }
}

/**
 * 构造按顺序返回指定分页结果的模拟取数函数。
 * @param pages 依次返回的测试页
 */
function fetcherOf(...pages: CursorPage<string>[]): Mock<Fetcher> {
  const mock = vi.fn<Fetcher>()
  for (const one of pages) mock.mockResolvedValueOnce(one)
  return mock.mockReturnValue(new Promise(() => undefined))
}

/** 创建可手动完成的游标分页 Promise。 */
function deferredPage() {
  /** 占位完成函数。 */
  let resolve: (value: CursorPage<string>) => void = () => undefined
  const promise = new Promise<CursorPage<string>>((finish) => {
    resolve = finish
  })
  return { promise, resolve }
}

/** 验证单页游标翻页的刷新与导航行为。 */
describe('useCursorPages', () => {
  /** 验证后台刷新不开启整页加载态且可中止并拒收迟到结果。 */
  it('后台刷新不进入整页加载态，并可中止且拒收迟到的结果', async () => {
    const pending = deferredPage()
    const fetcher = vi
      .fn<
        (
          after: string | null,
          signal: AbortSignal,
        ) => Promise<CursorPage<string>>
      >()
      .mockResolvedValueOnce(page(['旧值']))
      .mockReturnValueOnce(pending.promise)
    const pages = useCursorPages(fetcher, describeError)
    await pages.reload()
    const refresh = pages.refresh({ background: true })
    expect(pages.loading.value).toBe(false)
    expect(pages.isFetching.value).toBe(true)
    expect(pages.items.value).toEqual(['旧值'])
    pages.cancel()
    expect(fetcher.mock.calls[1]?.[1].aborted).toBe(true)
    pending.resolve(page(['迟到值']))
    await refresh
    expect(pages.items.value).toEqual(['旧值'])
    expect(pages.isFetching.value).toBe(false)
  })

  /** 验证后台旧响应不会覆盖主动翻页后的新页。 */
  it('后台旧响应晚于主动翻页返回时，不覆盖新页', async () => {
    const pending = deferredPage()
    const fetcher = vi
      .fn<Fetcher>()
      .mockResolvedValueOnce(page(['首页'], 'C1'))
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(page(['第二页']))
    const pages = useCursorPages(fetcher, describeError)
    await pages.reload()
    const refresh = pages.refresh({ background: true })
    await pages.next()
    pending.resolve(page(['过期首页'], 'C1'))
    await refresh
    expect(pages.items.value).toEqual(['第二页'])
    expect(pages.pageNumber.value).toBe(2)
  })

  /** 验证首屏不带游标且页序从 1 开始。 */
  it('首屏取第一页：不带 after，页序是 1，没有上一页', async () => {
    const fetcher = fetcherOf(page(['a'], 'C1'))
    const pages = useCursorPages(fetcher, describeError)
    await pages.reload()
    expect(fetcher.mock.calls[0]?.[0]).toBeNull()
    expect(pages.items.value).toEqual(['a'])
    expect(pages.pageNumber.value).toBe(1)
    expect(pages.hasPrev.value).toBe(false)
    expect(pages.hasNext.value).toBe(true)
  })

  /** 验证翻至下一页时会替换当前页内容。 */
  it('下一页是替换不是追加——同时只留一页', async () => {
    const fetcher = fetcherOf(page(['a'], 'C1'), page(['b']))
    const pages = useCursorPages(fetcher, describeError)
    await pages.reload()
    await pages.next()
    expect(pages.items.value).toEqual(['b'])
    expect(pages.pageNumber.value).toBe(2)
    expect(pages.hasNext.value).toBe(false)
    expect(pages.hasPrev.value).toBe(true)
  })

  /** 验证下一页游标会原样传递。 */
  it('游标原样带回去当 after，一个字符都不动', async () => {
    const fetcher = fetcherOf(page(['a'], 'eyJ0cyI6ICIyMDI2In0='), page(['b']))
    const pages = useCursorPages(fetcher, describeError)
    await pages.reload()
    await pages.next()
    expect(fetcher.mock.calls[1]?.[0]).toBe('eyJ0cyI6ICIyMDI2In0=')
  })

  /** 验证从第二页返回第一页时不带游标。 */
  it('翻过去再翻回来，拿到的是第一页那几条', async () => {
    const fetcher = fetcherOf(page(['a'], 'C1'), page(['b'], 'C2'), page(['a']))
    const pages = useCursorPages(fetcher, describeError)
    await pages.reload()
    await pages.next()
    await pages.prev()
    expect(fetcher.mock.calls[2]?.[0]).toBeNull()
    expect(pages.items.value).toEqual(['a'])
    expect(pages.pageNumber.value).toBe(1)
    expect(pages.hasPrev.value).toBe(false)
  })

  /** 验证从第三页回退时使用第二页对应的游标。 */
  it('第三页往回退用的是第二页那个游标，不是第一页的', async () => {
    const fetcher = fetcherOf(
      page(['a'], 'C1'),
      page(['b'], 'C2'),
      page(['c'], 'C3'),
      page(['b'], 'C2'),
    )
    const pages = useCursorPages(fetcher, describeError)
    await pages.reload()
    await pages.next()
    await pages.next()
    await pages.prev()
    expect(fetcher.mock.calls[3]?.[0]).toBe('C1')
    expect(pages.pageNumber.value).toBe(2)
  })

  /** 验证位于首页时上一页操作不会发出请求。 */
  it('第一页上点不出「上一页」的请求', async () => {
    const fetcher = fetcherOf(page(['a'], 'C1'))
    const pages = useCursorPages(fetcher, describeError)
    await pages.reload()
    await pages.prev()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  /** 验证没有下一页时不会发出翻页请求。 */
  it('没有下一页时点不出请求', async () => {
    const fetcher = fetcherOf(page(['a']))
    const pages = useCursorPages(fetcher, describeError)
    await pages.reload()
    await pages.next()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  /** 验证翻页请求未完成时不重复发起。 */
  it('上一次翻页还没回来时不重复发起——连点两下只该取一页', async () => {
    const fetcher = vi
      .fn<Fetcher>()
      .mockResolvedValueOnce(page(['a'], 'C1'))
      .mockReturnValueOnce(new Promise(() => undefined))
    const pages = useCursorPages(fetcher, describeError)
    await pages.reload()
    void pages.next()
    await pages.next()
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  /** 验证重新加载会清空游标历史并回到首页。 */
  it('reload 把游标栈清空，回到第一页——换筛选后不许翻进上一串结果', async () => {
    const fetcher = fetcherOf(page(['a'], 'C1'), page(['b'], 'C2'), page(['x']))
    const pages = useCursorPages(fetcher, describeError)
    await pages.reload()
    await pages.next()
    await pages.reload()
    expect(fetcher.mock.calls[2]?.[0]).toBeNull()
    expect(pages.pageNumber.value).toBe(1)
    expect(pages.hasPrev.value).toBe(false)
  })

  /** 验证并发重新加载不会被在途请求阻塞且以后者为准。 */
  it('reload 不被「取数中」挡掉——换房间紧接着换筛选，赢的必须是后一次', async () => {
    const slow = Promise.resolve(page(['旧']))
    const fetcher = vi
      .fn<Fetcher>()
      .mockReturnValueOnce(slow)
      .mockResolvedValueOnce(page(['新']))
    const pages = useCursorPages(fetcher, describeError)
    void pages.reload()
    await pages.reload()
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(pages.items.value).toEqual(['新'])
  })

  /** 验证刷新操作会原地重取当前页。 */
  it('refresh 原地重取当前页——写操作之后不把人甩回第一页', async () => {
    const fetcher = fetcherOf(
      page(['a'], 'C1'),
      page(['b'], 'C2'),
      page(['b*'], 'C2'),
    )
    const pages = useCursorPages(fetcher, describeError)
    await pages.reload()
    await pages.next()
    await pages.refresh()
    expect(fetcher.mock.calls[2]?.[0]).toBe('C1')
    expect(pages.items.value).toEqual(['b*'])
    expect(pages.pageNumber.value).toBe(2)
  })

  /** 验证翻页失败时清空当前页并保留回退能力。 */
  it('失败时清空这一页并记下原因，页序仍指着刚才要去的那一页', async () => {
    const fetcher = vi
      .fn<Fetcher>()
      .mockResolvedValueOnce(page(['a'], 'C1'))
      .mockRejectedValueOnce(new Error('boom'))
    const pages = useCursorPages(fetcher, describeError)
    await pages.reload()
    await pages.next()
    expect(pages.items.value).toEqual([])
    expect(pages.problem.value).toBe('请求失败，请重试')
    expect(pages.pageNumber.value).toBe(2)
    expect(pages.hasPrev.value).toBe(true)
  })
})

/** 验证作用域销毁时的请求中止与状态保护。 */
describe('useCursorPages 的卸载', () => {
  /** 验证作用域销毁时中止在途请求并忽略迟到结果。 */
  it('作用域销毁即中止在途请求，迟到的那一页不再写状态', async () => {
    /** 占位结算函数。 */
    let settle: (value: CursorPage<string>) => void = () => undefined
    let seen: AbortSignal | null = null
    const scope = effectScope()
    const pages = scope.run(() =>
      useCursorPages(
        (_after, signal) =>
          new Promise<CursorPage<string>>((resolve) => {
            seen = signal
            settle = resolve
          }),
        describeError,
      ),
    )
    if (pages === undefined) throw new Error('没挂上')
    const pending = pages.reload()
    scope.stop()
    settle(page(['late']))
    await pending
    expect(pages.items.value).toEqual([])
    expect(pages.loading.value).toBe(false)
    expect((seen as AbortSignal | null)?.aborted).toBe(true)
  })
})
