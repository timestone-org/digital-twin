/**
 * @fileoverview 台账数据源 provider 的单元测试，验证查询转发、参数校验、订阅拒绝与错误透传。
 */
import type { HistoryQuery, HistoryResult } from '@dt/contracts'
import { describe, expect, it, vi } from 'vitest'

import { DataSourceError } from '../../src/errors'
import { createDatasetProvider } from '../../src/dataset/provider'

// 测试用默认台账历史查询结果
const RESULT: HistoryResult = {
  points: [
    { t: 1_764_000_000_000, v: 12.5 },
    { t: 1_764_003_600_000, v: 13.1 },
  ],
  isTruncated: true,
  isStale: false,
}

const KEY = 'ds:energy_log:进水量' // 测试用台账列点位键

/**
 * 构造台账历史查询参数。
 * @param range 时间范围条件
 */
function query(range: HistoryQuery['range'] = {}): HistoryQuery {
  return { nodeKey: KEY, range }
}

/**
 * 创建注入了指定取数函数的台账 provider。
 * @param fetchSeries 序列取数函数
 */
function provider(
  fetchSeries: (q: HistoryQuery) => Promise<HistoryResult> = () =>
    Promise.resolve(RESULT),
) {
  return createDatasetProvider({ fetchSeries })
}

/** 验证台账序列 provider 的类型标识、结果与参数透传。 */
describe('台账序列 provider', () => {
  /** 验证 provider 类型为 dataset。 */
  it('认 dataset 这一种来源', () => {
    expect(provider().kind).toBe('dataset')
  })

  /** 验证查询结果含状态标记原样返回。 */
  it('取到的结果原样往上给，包括触顶与陈旧两个标记', async () => {
    await expect(provider().readHistory(query())).resolves.toEqual(RESULT)
  })

  /** 验证查询条件原样传递给注入的取数函数。 */
  it('把取数条件原样交给注入的函数', async () => {
    const fetchSeries = vi.fn().mockResolvedValue(RESULT)

    await provider(fetchSeries).readHistory(query({ lastWindow: '24h' }))

    expect(fetchSeries).toHaveBeenCalledWith({
      nodeKey: KEY,
      range: { lastWindow: '24h' },
    })
  })
})

/** 验证台账数据源拒绝点位订阅的契约。 */
describe('台账没有可订阅的现值', () => {
  /** 验证非空点位订阅抛出 DataSourceError。 */
  it('给了点位就是这条绑定接错了来源，当场抛', () => {
    expect(() => provider().subscribe([KEY], () => undefined)).toThrow(
      DataSourceError,
    )
  })

  /** 验证空点位订阅不抛出错误。 */
  it('一个点位都没给时给一个空退订，不抛', () => {
    expect(() => provider().subscribe([], () => undefined)).not.toThrow()
  })
})

/** 验证非法台账查询条件会被拒绝。 */
describe('说不清的取数条件当场说破', () => {
  /** 验证不符合台账列格式的点位键被拒绝。 */
  it.each(['energy_log:进水量', 'ds:energy_log', 'ds:energy_log:a:b', ''])(
    '不是台账列身份的 %s 直接拒绝',
    async (nodeKey) => {
      await expect(
        provider().readHistory({ nodeKey, range: {} }),
      ).rejects.toThrow(DataSourceError)
    },
  )

  /** 验证起始时间大于结束时间时被拒绝。 */
  it('左右颠倒的时间窗直接拒绝，不去换一段空序列回来', async () => {
    await expect(
      provider().readHistory(query({ fromMs: 2, toMs: 1 })),
    ).rejects.toThrow(DataSourceError)
  })

  /** 验证非正整数 limit 被拒绝。 */
  it.each([0, -1, 1.5])('limit 是 %s 时直接拒绝', async (limit) => {
    await expect(provider().readHistory(query({ limit }))).rejects.toThrow(
      DataSourceError,
    )
  })
})

/** 验证取数异常的封装与透传行为。 */
describe('取数失败一律拒绝', () => {
  /** 验证普通异常被包装为带原因的取数错误。 */
  it('注入的函数抛什么，都包成说得出原因的取数错误', async () => {
    const failing = provider(() => Promise.reject(new Error('库挂了')))

    await expect(failing.readHistory(query())).rejects.toThrow(/库挂了/)
  })

  /** 验证 DataSourceError 原样抛出不二次包装。 */
  it('已经是取数错误的原样抛，不再包一层', async () => {
    const inner = new DataSourceError('fetch-failed', '上游说不行')
    const failing = provider(() => Promise.reject(inner))

    await expect(failing.readHistory(query())).rejects.toBe(inner)
  })
})
