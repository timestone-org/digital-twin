/**
 * @fileoverview 历史序列数据源 provider 的单元测试。
 */
import type { HistoryQuery, HistoryResult } from '@dt/contracts'
import { describe, expect, it, vi } from 'vitest'

import { DataSourceError } from '../../src/errors'
import { createHistoryProvider } from '../../src/history/provider'

// 测试用默认历史查询结果
const RESULT: HistoryResult = {
  points: [
    { t: 1_764_000_000_000, v: 21.5 },
    { t: 1_764_000_060_000, v: 21.7 },
  ],
  isTruncated: true,
  isStale: false,
}

/**
 * 构造历史查询参数。
 * @param range 时间范围条件
 */
function query(range: HistoryQuery['range'] = {}): HistoryQuery {
  return { nodeKey: 'src-1:temp', range }
}

/** 验证历史序列 provider 的查询转发、参数校验、错误透传与订阅拒绝行为。 */
describe('历史序列 provider', () => {
  /** 验证 provider 类型为 archive。 */
  it('认 archive 这一种来源', () => {
    const provider = createHistoryProvider({
      fetchHistory: () => Promise.resolve(RESULT),
    })

    expect(provider.kind).toBe('archive')
  })

  /** 验证查询条件原样转发并返回结果。 */
  it('把取数条件原样交给注入的函数并带回结果', async () => {
    const fetchHistory = vi.fn(() => Promise.resolve(RESULT))
    const provider = createHistoryProvider({ fetchHistory })
    const asked = query({ fromMs: 1, toMs: 2, limit: 10 })

    await expect(provider.readHistory(asked)).resolves.toEqual(RESULT)
    expect(fetchHistory).toHaveBeenCalledWith(asked)
  })

  /** 验证普通异常被包装为 fetch-failed 错误并保留 cause。 */
  it('注入的函数失败时拒绝并挂上原始错误', async () => {
    const cause = new Error('502 Bad Gateway')
    const provider = createHistoryProvider({
      fetchHistory: () => Promise.reject(cause),
    })

    await expect(provider.readHistory(query())).rejects.toMatchObject({
      code: 'fetch-failed',
      cause,
    })
  })

  /** 验证 DataSourceError 原样抛出不二次包装。 */
  it('注入的函数抛取数错误时原样传出，不再包一层', async () => {
    const error = new DataSourceError('invalid-query', '点位已删除')
    const provider = createHistoryProvider({
      fetchHistory: () => Promise.reject(error),
    })

    await expect(provider.readHistory(query())).rejects.toBe(error)
  })

  /** 验证空白点位键直接被拒绝且不调用取数函数。 */
  it('缺点位身份时当场拒绝，不去问后端', async () => {
    const fetchHistory = vi.fn(() => Promise.resolve(RESULT))
    const provider = createHistoryProvider({ fetchHistory })

    await expect(
      provider.readHistory({ nodeKey: '  ', range: {} }),
    ).rejects.toMatchObject({ code: 'invalid-query' })
    expect(fetchHistory).not.toHaveBeenCalled()
  })

  /** 验证起始时间大于结束时间时被拒绝。 */
  it('时间窗左右颠倒时当场拒绝', async () => {
    const fetchHistory = vi.fn(() => Promise.resolve(RESULT))
    const provider = createHistoryProvider({ fetchHistory })

    await expect(
      provider.readHistory(query({ fromMs: 2_000, toMs: 1_000 })),
    ).rejects.toMatchObject({ code: 'invalid-query' })
    expect(fetchHistory).not.toHaveBeenCalled()
  })

  /** 验证非正整数 limit 被拒绝。 */
  it('limit 不是正整数时当场拒绝', async () => {
    const provider = createHistoryProvider({
      fetchHistory: () => Promise.resolve(RESULT),
    })

    await expect(
      provider.readHistory(query({ limit: 0 })),
    ).rejects.toMatchObject({ code: 'invalid-query' })
    await expect(
      provider.readHistory(query({ limit: 1.5 })),
    ).rejects.toMatchObject({ code: 'invalid-query' })
  })

  /** 验证仅传左边界或上限的查询可正常执行。 */
  it('只给左边界或只给上限都是合法窗', async () => {
    const provider = createHistoryProvider({
      fetchHistory: () => Promise.resolve(RESULT),
    })

    await expect(provider.readHistory(query({ fromMs: 1 }))).resolves.toEqual(
      RESULT,
    )
    await expect(provider.readHistory(query({ limit: 5 }))).resolves.toEqual(
      RESULT,
    )
  })

  /** 验证传入非空点位订阅时抛出错误。 */
  it('拿点位来订阅时说破这条绑定接错了来源', () => {
    const provider = createHistoryProvider({
      fetchHistory: () => Promise.resolve(RESULT),
    })

    expect(() =>
      provider.subscribe(['src-1:temp'], () => undefined),
    ).toThrowError(/没有可订阅的点位/)
  })
})
