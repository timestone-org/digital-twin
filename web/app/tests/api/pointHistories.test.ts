/**
 * @fileoverview 点位历史读侧接口的路径、时间窗口换算、游标翻页与截断标识测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as client from '@/api/client'
import {
  fetchLatestPointArchive,
  fetchPointAggregate,
  fetchPointHistory,
  resolveWindow,
  windowToMs,
} from '@/api/pointHistories'
import { DataSourceError } from '@/runtime/dataSourceError'

const NOW = Date.parse('2026-08-14T12:00:00Z') // 测试基准时间戳

let requestMock: ReturnType<typeof vi.fn<typeof client.requestData>>

/**
 * 构造一页模拟历史记录响应。
 * @param items 当前页的数据点列表
 * @param next 下一页游标
 * @param hasMore 是否仍有后续页
 */
function page(
  items: { ts: string; value: unknown }[],
  next: string | null,
  hasMore: boolean,
): Record<string, unknown> {
  return {
    items: items.map((item) => ({
      node_key: 's1:temp',
      ts: item.ts,
      value: item.value,
      quality: 'good',
    })),
    next,
    has_more: hasMore,
  }
}

beforeEach(() => {
  requestMock = vi.fn<typeof client.requestData>()
  vi.spyOn(client, 'requestData').mockImplementation(requestMock)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 获取最近一次模拟请求的路径与参数对象。 */
function lastCall(): [string, Record<string, unknown>] {
  const args = requestMock.mock.calls.at(-1)
  return [args?.[0] as string, (args?.[1] ?? {}) as Record<string, unknown>]
}

/** 时间窗口换算测试。 */
describe('窗口换算', () => {
  /** 验证今日窗口按指定时区日界解析并覆盖夏令时切换。 */
  it.each([
    ['Asia/Shanghai', '2026-10-23T16:00:00Z', '2026-10-23T16:00:00Z'],
    ['UTC', '2026-10-23T16:00:00Z', '2026-10-23T00:00:00Z'],
    ['America/New_York', '2026-03-08T20:00:00Z', '2026-03-08T05:00:00Z'],
    ['America/New_York', '2026-11-01T20:00:00Z', '2026-11-01T04:00:00Z'],
  ])('today 按 %s 的日界解析，包含夏令时切换', (timezone, now, start) => {
    expect(
      resolveWindow({ lastWindow: 'today' }, Date.parse(now), timezone),
    ).toEqual({
      fromMs: Date.parse(start),
      toMs: Date.parse(now),
    })
  })

  /** 验证相对时间窗单位换算及无效输入时的默认回退。 */
  it('相对窗四种单位；给界面那一面的换算认不出就回落一小时', () => {
    expect(windowToMs('30s')).toBe(30_000)
    expect(windowToMs('5m')).toBe(300_000)
    expect(windowToMs('2h')).toBe(7_200_000)
    expect(windowToMs('7d')).toBe(604_800_000)
    expect(windowToMs('怪写法')).toBe(3_600_000)
    expect(windowToMs(undefined)).toBe(3_600_000)
  })

  /** 验证绝对起始时间优先于相对窗且缺失时默认取最近一小时。 */
  it('fromMs 优先于 lastWindow；只给 limit 时兜底一小时', () => {
    expect(
      resolveWindow({ fromMs: 1000, toMs: 5000, lastWindow: '1d' }, NOW),
    ).toEqual({ fromMs: 1000, toMs: 5000 })
    expect(resolveWindow({ limit: 10 }, NOW)).toEqual({
      fromMs: NOW - 3_600_000,
      toMs: NOW,
    })
    expect(resolveWindow({ lastWindow: '' }, NOW)).toEqual({
      fromMs: NOW - 3_600_000,
      toMs: NOW,
    })
  })

  /** 验证取数解析遇到未知相对窗格式时抛出查询错误。 */
  it('⚠ 取数一侧认不出的相对窗落 invalid-query，不是静默回落一小时', () => {
    for (const written of ['1w', '30min', '1H']) {
      expect(() => resolveWindow({ lastWindow: written }, NOW)).toThrow(
        DataSourceError,
      )
    }
    expect(() => resolveWindow({ lastWindow: '1w' }, NOW)).toThrow(/1w/)
  })

  /** 验证显式提供绝对时间范围时忽略无效相对窗值。 */
  it('写错的相对窗在 fromMs 给了的时候不碍事', () => {
    expect(
      resolveWindow({ fromMs: 1000, toMs: 5000, lastWindow: '1w' }, NOW),
    ).toEqual({ fromMs: 1000, toMs: 5000 })
  })
})

/** 原始历史数据拉取测试。 */
describe('取数', () => {
  /** 验证历史查询使用平台前缀并将窗口序列化为 RFC3339。 */
  it('打在 platform 前缀上，窗口下发成 RFC3339', async () => {
    requestMock.mockResolvedValue(page([], null, false))

    await fetchPointHistory(
      { nodeKey: 's1:temp', range: { lastWindow: '1h' } },
      NOW,
    )

    const [path, options] = lastCall()
    expect(path).toBe('/point-histories')
    expect(options.baseUrl).toBe('/api/v1/platform')
    expect(options.query).toMatchObject({
      node_keys: 's1:temp',
      range_start: '2026-08-14T11:00:00.000Z',
      range_end: '2026-08-14T12:00:00.000Z',
    })
  })

  /** 验证按游标翻页拉齐数据并映射为时间值点阵。 */
  it('跟着游标翻页取齐，按时刻升序映射成 {t, v}', async () => {
    requestMock
      .mockResolvedValueOnce(
        page([{ ts: '2026-08-14T11:10:00Z', value: 1 }], 'c1', true),
      )
      .mockResolvedValueOnce(
        page([{ ts: '2026-08-14T11:20:00Z', value: 2 }], null, false),
      )

    const result = await fetchPointHistory(
      { nodeKey: 's1:temp', range: { lastWindow: '1h' } },
      NOW,
    )

    expect(requestMock).toHaveBeenCalledTimes(2)
    const second = requestMock.mock.calls.at(-1)?.[1] as {
      query: Record<string, unknown>
    }
    expect(second.query.after).toBe('c1')
    expect(result.points).toEqual([
      { t: Date.parse('2026-08-14T11:10:00Z'), v: 1 },
      { t: Date.parse('2026-08-14T11:20:00Z'), v: 2 },
    ])
    expect(result.isTruncated).toBe(false)
    expect(result.isStale).toBe(false)
  })

  /** 验证达到点数上限时停止翻页并标记截断状态。 */
  it('点数触顶时停止翻页并如实标 isTruncated', async () => {
    requestMock.mockResolvedValue(
      page(
        [
          { ts: '2026-08-14T11:10:00Z', value: 1 },
          { ts: '2026-08-14T11:11:00Z', value: 2 },
        ],
        'c-next',
        true,
      ),
    )

    const result = await fetchPointHistory(
      { nodeKey: 's1:temp', range: { lastWindow: '1h', limit: 2 } },
      NOW,
    )

    expect(requestMock).toHaveBeenCalledTimes(1)
    expect(result.points).toHaveLength(2)
    expect(result.isTruncated).toBe(true)
  })

  /** 验证相对窗格式错误时直接拒绝且不发起网络请求。 */
  it('相对窗写错时当场拒绝，不拿一小时的曲线冒充七天', async () => {
    await expect(
      fetchPointHistory(
        { nodeKey: 's1:temp', range: { lastWindow: '1w' } },
        NOW,
      ),
    ).rejects.toMatchObject({ code: 'invalid-query' })
    expect(requestMock).not.toHaveBeenCalled()
  })

  /** 验证后续分页失败时整体拒绝。 */
  it('翻页中途失败整体 reject，不拿半截结果冒充取齐', async () => {
    requestMock
      .mockResolvedValueOnce(
        page([{ ts: '2026-08-14T11:10:00Z', value: 1 }], 'c1', true),
      )
      .mockRejectedValueOnce(new Error('boom'))

    await expect(
      fetchPointHistory(
        { nodeKey: 's1:temp', range: { lastWindow: '1h' } },
        NOW,
      ),
    ).rejects.toThrow('boom')
  })
})

/** 分桶聚合查询测试。 */
describe('分桶聚合', () => {
  /** 验证单次聚合请求携带全部点位及约定字段名。 */
  it('⚠ 一次请求带全部点位：拆成一个点位一次就是 N 条各自会失败的链路', async () => {
    requestMock.mockResolvedValue({
      items: [],
      interval: '5m',
      aggregate: 'avg',
      timezone: 'Asia/Shanghai',
      is_truncated: false,
    })

    await fetchPointAggregate({
      nodeKeys: ['s1:temp', 's1:flow'],
      fromMs: Date.parse('2026-08-14T11:00:00Z'),
      toMs: NOW,
      interval: '5m',
      aggregate: 'max',
      timezone: 'Asia/Shanghai',
    })

    const [path, options] = lastCall()
    expect(path).toBe('/point-histories:aggregate')
    expect(options.method).toBe('POST')
    expect(options.body).toEqual({
      node_keys: ['s1:temp', 's1:flow'],
      range_start: '2026-08-14T11:00:00.000Z',
      range_end: '2026-08-14T12:00:00.000Z',
      interval: '5m',
      aggregate: 'max',
      timezone: 'Asia/Shanghai',
    })
  })

  /** 验证取消信号按需透传至请求选项。 */
  it('取消信号原样递进去，不给它就不带这个键', async () => {
    requestMock.mockResolvedValue({
      items: [],
      interval: '5m',
      aggregate: 'avg',
      timezone: 'UTC',
      is_truncated: false,
    })
    const controller = new AbortController()
    const query = {
      nodeKeys: ['s1:temp'],
      fromMs: Date.parse('2026-08-14T11:00:00Z'),
      toMs: NOW,
      interval: '5m',
      aggregate: 'avg',
    }

    await fetchPointAggregate(query, controller.signal)
    expect(lastCall()[1].signal).toBe(controller.signal)

    await fetchPointAggregate(query)
    expect(lastCall()[1]).not.toHaveProperty('signal')
  })

  /** 验证聚合结果截断标识原样返回。 */
  it('触顶如实带上来，不悄悄当成「就这么多」', async () => {
    requestMock.mockResolvedValue({
      items: [],
      interval: '1s',
      aggregate: 'avg',
      timezone: 'UTC',
      is_truncated: true,
    })
    const result = await fetchPointAggregate({
      nodeKeys: ['s1:temp'],
      fromMs: Date.parse('2026-08-14T11:00:00Z'),
      toMs: NOW,
      interval: '1s',
      aggregate: 'avg',
    })
    expect(result.is_truncated).toBe(true)
  })
})

/** 验证读取点位最新归档记录时保留空结果与采样质量。 */
it('详情按稳定点位身份读取最近保留的归档，保留空结果与采样质量', async () => {
  const entry = {
    node_key: 's1:temp',
    ts: '2025-07-01T01:00:00Z',
    value: '待机',
    quality: 'uncertain',
  }
  const signal = new AbortController().signal
  const read = vi
    .spyOn(client, 'request')
    .mockResolvedValueOnce(entry)
    .mockResolvedValueOnce(null)
  expect(await fetchLatestPointArchive('s1:temp', signal)).toEqual(entry)
  expect(read).toHaveBeenCalledWith(
    '/point-histories/latest',
    expect.objectContaining({
      signal,
      query: { node_key: 's1:temp' },
    }),
  )
  expect(await fetchLatestPointArchive('s1:temp', signal)).toBeNull()
})
