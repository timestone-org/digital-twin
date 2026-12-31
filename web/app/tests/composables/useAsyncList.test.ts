/** @fileoverview 验证异步列表取数的三态处理、错误文案格式化、分页切换与并发竞态丢弃行为。 */
import { describe, expect, it, vi } from 'vitest'
import { effectScope, watch } from 'vue'
import type { Page } from '@dt/contracts'

import { ERROR_CODES } from '@dt/contracts'

import { BizError, TransportError } from '@/api/client'
import {
  describeError,
  resolveFallbackPage,
  useAsyncList,
  type AsyncListPage,
} from '@/composables/useAsyncList'

/**
 * 构造测试分页结果。
 * @param items 当前页条目
 * @param total 总条目数
 */
function page<T>(items: T[], total = items.length): Page<T> {
  return { items, page: 1, size: 20, total }
}

/** 创建可手动完成的延迟 Promise。 */
function deferred<T>() {
  /** 占位完成函数。 */
  let settle: (value: T) => void = () => undefined
  const promise = new Promise<T>((done) => {
    settle = done
  })
  return { promise, settle }
}

/** 验证异步列表的加载成功与失败状态。 */
describe('useAsyncList 取数三态', () => {
  /** 验证取数成功时更新条目并清空错误。 */
  it('成功后填数据并清掉错误', async () => {
    const list = useAsyncList(() => Promise.resolve(page(['a'], 7)))
    await list.reload()
    expect(list.items.value).toEqual(['a'])
    expect(list.total.value).toBe(7)
    expect(list.error.value).toBeNull()
    expect(list.loading.value).toBe(false)
  })

  /** 验证取数失败时设置错误原因并清空数据。 */
  it('失败时给可读原因，并把上一批数据清掉', async () => {
    const list = useAsyncList(() => Promise.resolve(page(['a'])))
    await list.reload()
    const failing = useAsyncList(() =>
      Promise.reject(new TransportError(0, '无法连接服务器')),
    )
    await failing.reload()
    expect(failing.error.value).toBe('无法连接服务器')
    expect(failing.items.value).toEqual([])
    expect(failing.total.value).toBe(0)
  })

  /** 验证未知异常会被转换为默认错误文案。 */
  it('未知异常也归一成一句人话，而不是抛出去', async () => {
    const list = useAsyncList(() => Promise.reject(new Error('boom')))
    await list.reload()
    expect(list.error.value).toBe('请求失败，请重试')
  })
})

/** 验证错误文案格式化行为。 */
describe('describeError 字段级说明', () => {
  /** 验证参数校验错误会拼接字段级原因。 */
  it('参数校验失败时把 details 里逐字段的原因带出来', () => {
    const caught = new BizError(
      ERROR_CODES.validationFailed,
      '参数校验失败',
      400,
      't',
      [{ field: 'code', code: 'pattern', message: '只能是字母数字下划线' }],
    )
    expect(describeError(caught)).toBe(
      '参数校验失败：code：只能是字母数字下划线',
    )
  })

  /** 验证字段过多时截断展示并说明剩余项数。 */
  it('字段太多时只列前三条并报剩余条数', () => {
    const details = ['a', 'b', 'c', 'd', 'e'].map((field) => ({
      field,
      code: 'x',
      message: '不合法',
    }))
    const caught = new BizError(
      ERROR_CODES.validationFailed,
      '参数校验失败',
      400,
      't',
      details,
    )
    expect(describeError(caught)).toBe(
      '参数校验失败：a：不合法；b：不合法；c：不合法；另有 2 项',
    )
  })

  /** 验证非参数校验错误不拼接详情列表。 */
  it('其他业务码的 details 有各自的用途，不往文案里拼', () => {
    const caught = new BizError(41206, '还被 2 列引用', 409, 't', [
      { field: 'columns[x]', code: 'in_use', message: 'x' },
    ])
    expect(describeError(caught)).toBe('还被 2 列引用')
  })
})

/** 验证并发请求的取消与乱序丢弃行为。 */
describe('useAsyncList 竞态', () => {
  /** 验证发起新查询时会中止前一次请求的信号。 */
  it('新查询中止前一次请求的取消信号', async () => {
    const pending = deferred<Page<string>>()
    const signals: AbortSignal[] = []
    const list = useAsyncList((_query, signal) => {
      signals.push(signal)
      return pending.promise
    })
    const first = list.reload()
    const second = list.reload()
    expect(signals[0]?.aborted).toBe(true)
    expect(signals[1]?.aborted).toBe(false)
    pending.settle(page([]))
    await Promise.all([first, second])
  })

  /** 验证作用域销毁时中止请求并忽略晚到结果。 */
  it('作用域销毁中止请求并丢弃之后返回的结果', async () => {
    const pending = deferred<Page<string>>()
    const scope = effectScope()
    let signal: AbortSignal | undefined
    const fetcher = vi.fn((_query: AsyncListPage, current: AbortSignal) => {
      signal = current
      return pending.promise
    })
    const list = scope.run(() => useAsyncList(fetcher))
    if (list === undefined) throw new Error('未建立列表作用域')
    const task = list.reload()
    scope.stop()
    expect(signal?.aborted).toBe(true)
    pending.settle(page(['已卸载结果']))
    await task
    expect(list.items.value).toEqual([])
    expect(list.total.value).toBe(0)
  })

  /** 验证先发后回的过期结果会被丢弃。 */
  it('慢的那次先发、后返回时，结果被丢弃', async () => {
    const slow = deferred<Page<string>>()
    const fast = deferred<Page<string>>()
    const queue = [slow, fast]
    let index = 0
    const list = useAsyncList(() => {
      const current = queue[index]
      index += 1
      return current?.promise ?? Promise.resolve(page([]))
    })

    const first = list.reload()
    const second = list.reload()
    fast.settle(page(['新']))
    await second
    slow.settle(page(['旧']))
    await first

    expect(list.items.value).toEqual(['新'])
  })

  /** 验证被丢弃请求的失败不会覆盖成功状态。 */
  it('被丢弃的那次失败不会覆盖已经成功的结果', async () => {
    const slow = deferred<Page<string>>()
    const fast = deferred<Page<string>>()
    const queue = [slow, fast]
    let index = 0
    const list = useAsyncList(() => {
      const current = queue[index]
      index += 1
      return current?.promise ?? Promise.resolve(page([]))
    })

    const first = list.reload()
    const second = list.reload()
    fast.settle(page(['新']))
    await second
    slow.settle(Promise.reject(new TransportError(0, '超时')) as never)
    await first.catch(() => undefined)

    expect(list.items.value).toEqual(['新'])
    expect(list.error.value).toBeNull()
  })

  /** 验证被丢弃请求的完成不会提前关闭加载态。 */
  it('被丢弃的那次不会把 loading 关掉', async () => {
    const slow = deferred<Page<string>>()
    const pending = deferred<Page<string>>()
    const queue = [slow, pending]
    let index = 0
    const list = useAsyncList(() => {
      const current = queue[index]
      index += 1
      return current?.promise ?? Promise.resolve(page([]))
    })

    const first = list.reload()
    void list.reload()
    slow.settle(page(['旧']))
    await first
    expect(list.loading.value).toBe(true)
    pending.settle(page(['新']))
  })
})

/** 验证异步列表的分页参数与翻页行为。 */
describe('useAsyncList 分页', () => {
  /** 验证取数时传入当前页码与页大小。 */
  it('把当前页码与页大小喂给取数函数', async () => {
    const fetcher = vi.fn(() => Promise.resolve(page<string>([], 0)))
    const list = useAsyncList(fetcher, 50)
    await list.reload()
    expect(fetcher).toHaveBeenLastCalledWith(
      { page: 1, size: 50 },
      expect.any(AbortSignal),
    )
  })

  /** 验证翻页时使用新页码取数。 */
  it('翻页后按新页码取数', async () => {
    const fetcher = vi.fn(() => Promise.resolve(page<string>([], 0)))
    const list = useAsyncList(fetcher)
    await list.goToPage(3)
    expect(fetcher).toHaveBeenLastCalledWith(
      { page: 3, size: 20 },
      expect.any(AbortSignal),
    )
  })

  /** 验证跳转到当前页不会重复请求。 */
  it('翻到当前页不重复取数', async () => {
    const fetcher = vi.fn(() => Promise.resolve(page<string>([], 0)))
    const list = useAsyncList(fetcher)
    await list.reload()
    await list.goToPage(1)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  /** 验证修改每页条数会回到第一页。 */
  it('改每页条数时回到第一页——不回就直接落到空页', async () => {
    const fetcher = vi.fn(() => Promise.resolve(page<string>([], 0)))
    const list = useAsyncList(fetcher, 10)
    await list.goToPage(9)
    await list.setSize(100)
    expect(fetcher).toHaveBeenLastCalledWith(
      { page: 1, size: 100 },
      expect.any(AbortSignal),
    )
  })

  /** 验证翻页失败时保留原有总数和目标页码。 */
  it('翻页失败时保留总数，分页器不会把页码夹回第一页', async () => {
    let fail = false
    const list = useAsyncList(() =>
      fail
        ? Promise.reject(new TransportError(0, '无法连接服务器'))
        : Promise.resolve(page(['a'], 50)),
    )
    await list.reload()
    fail = true
    await list.goToPage(3)
    expect(list.error.value).toBe('无法连接服务器')
    expect(list.total.value).toBe(50)
    expect(list.pager.value.page).toBe(3)
  })

  /** 验证从首页刷新会重置页码为第一页。 */
  it('改筛选条件也回第一页', async () => {
    const fetcher = vi.fn(() => Promise.resolve(page<string>([], 0)))
    const list = useAsyncList(fetcher)
    await list.goToPage(4)
    await list.reloadFromFirstPage()
    expect(fetcher).toHaveBeenLastCalledWith(
      { page: 1, size: 20 },
      expect.any(AbortSignal),
    )
  })

  /** 验证分页器对象结构包含页码、页大小和总数。 */
  it('pager 直接可以喂给 DtDataView', async () => {
    const list = useAsyncList(() => Promise.resolve(page(['a'], 42)), 20)
    await list.reload()
    expect(list.pager.value).toEqual({ page: 1, size: 20, total: 42 })
  })

  /** 验证末页返回空列表且总数大于零时一步回退至有效末页并重拉。 */
  it('末页返回空列表且总数大于零时自动回退至有效末页并重新拉取', async () => {
    const fetcher = vi
      .fn(() => Promise.resolve(page<string>([], 0)))
      .mockResolvedValueOnce(page<string>(['p4'], 61))
      .mockResolvedValueOnce(page<string>([], 25))
      .mockResolvedValueOnce(page<string>(['p2-a', 'p2-b'], 25))
    const list = useAsyncList(fetcher, 20)
    await list.goToPage(4)
    await list.reload()

    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      { page: 4, size: 20 },
      expect.any(AbortSignal),
    )
    expect(fetcher).toHaveBeenNthCalledWith(
      3,
      { page: 2, size: 20 },
      expect.any(AbortSignal),
    )
    expect(list.pager.value).toEqual({ page: 2, size: 20, total: 25 })
    expect(list.items.value).toEqual(['p2-a', 'p2-b'])
    expect(list.loading.value).toBe(false)
  })

  /** 验证首末边界、总数为零及页数未收缩时不触发额外回退请求。 */
  it('首末边界、总数为零或末页未收缩时不触发额外回退请求', async () => {
    expect(resolveFallbackPage(1, 0, 10, 20)).toBeNull()
    expect(resolveFallbackPage(2, 0, 0, 20)).toBeNull()
    expect(resolveFallbackPage(2, 0, 40, 20)).toBeNull()
    expect(resolveFallbackPage(2, 1, 21, 20)).toBeNull()
    expect(resolveFallbackPage(2, 0, 10, 0)).toBeNull()
    expect(resolveFallbackPage(3, 0, 25, 20)).toBe(2)

    const fetcher = vi
      .fn(() => Promise.resolve(page<string>([], 0)))
      .mockResolvedValueOnce(page<string>([], 40))
    const list = useAsyncList(fetcher, 20)
    await list.goToPage(2)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(list.pager.value).toEqual({ page: 2, size: 20, total: 40 })
  })

  /** 验证空末页回退期间 pager 不会短暂暴露 page 大于总页数的错位态。 */
  it('空末页回退同步更新页码与总数，避免分页器触发重复重拉', async () => {
    const fetcher = vi
      .fn(() => Promise.resolve(page<string>([], 0)))
      .mockResolvedValueOnce(page<string>(['p2'], 21))
      .mockResolvedValueOnce(page<string>([], 20))
      .mockResolvedValueOnce(page<string>(['p1'], 20))
    const observed: { page: number; total: number }[] = []
    const scope = effectScope()
    const list = scope.run(() => {
      const state = useAsyncList(fetcher, 20)
      watch(
        state.pager,
        (next) => {
          observed.push({ page: next.page, total: next.total })
        },
        { flush: 'sync' },
      )
      return state
    })
    if (list === undefined) throw new Error('未建立列表作用域')
    await list.goToPage(2)
    observed.length = 0
    await list.reload()
    scope.stop()

    expect(
      observed.some(
        (snapshot) =>
          snapshot.total > 0 && snapshot.page > Math.ceil(snapshot.total / 20),
      ),
    ).toBe(false)
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(list.pager.value).toEqual({ page: 1, size: 20, total: 20 })
  })
})
