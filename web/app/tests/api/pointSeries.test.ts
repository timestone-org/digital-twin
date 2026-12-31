/**
 * @fileoverview 点位序列批量取数的合并、分段、降档、截断透传与错误处理测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CollectHistoryAggregate } from '@dt/contracts'

import * as histories from '@/api/pointHistories'
import { isBucketOutOfReach, readPointSeries } from '@/api/pointSeries'
import type { PointSeriesRequest } from '@/api/pointSeries'
import { TREND_BUCKET_AUTO } from '@/features/trend/trendBucket'

const NOW = Date.parse('2026-08-14T12:00:00Z') // 测试基准时间戳
const DAY = 86_400_000 // 单日毫秒数

let aggregateMock: ReturnType<
  typeof vi.fn<typeof histories.fetchPointAggregate>
>

/**
 * 构造模拟聚合响应对象。
 * @param items 聚合数据项列表
 * @param isTruncated 是否发生截断
 */
function aggregate(
  items: { node_key: string; at: number; value: number | null }[] = [],
  isTruncated = false,
): CollectHistoryAggregate {
  return {
    items: items.map((one) => ({
      node_key: one.node_key,
      bucket_start: new Date(one.at).toISOString(),
      value: one.value,
      sample_count: 1,
    })),
    interval: '30s',
    aggregate: 'avg',
    timezone: 'UTC',
    is_truncated: isTruncated,
  }
}

/**
 * 构造单条点位序列查询请求。
 * @param fieldKey 绑定字段键
 * @param nodeKey 点位唯一键
 * @param detail 可选查询详情覆盖项
 */
function request(
  fieldKey: string,
  nodeKey: string,
  detail: Partial<PointSeriesRequest['detail']> = {},
): PointSeriesRequest {
  return {
    fieldKey,
    detail: { nodeKey, range: { lastWindow: '1h' }, ...detail },
  }
}

/**
 * 获取指定序号的聚合调用参数对象。
 * @param index 调用序号
 */
function callAt(index: number): Record<string, unknown> {
  const args = aggregateMock.mock.calls[index]
  return (args?.[0] ?? {}) as Record<string, unknown>
}

/** 构造跨一年且按日分桶的查询请求。 */
function calendarYear(): PointSeriesRequest {
  return request('a', 'src:p1', {
    range: { lastWindow: '365d' },
    interval: '1d',
  })
}

/**
 * 提取指定时间戳在本地时区的时分秒毫秒分量。
 * @param at 目标时间戳
 */
function localParts(at: unknown): number[] {
  const one = new Date(at as number)
  return [
    one.getHours(),
    one.getMinutes(),
    one.getSeconds(),
    one.getMilliseconds(),
  ]
}

beforeEach(() => {
  aggregateMock = vi
    .fn<typeof histories.fetchPointAggregate>()
    .mockResolvedValue(aggregate())
  vi.spyOn(histories, 'fetchPointAggregate').mockImplementation(aggregateMock)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 批量请求合并测试。 */
describe('批量合并', () => {
  /** 验证相同窗口与桶宽的多个点位合并为一次请求。 */
  it('同窗同档的 8 个点位并成一次请求', async () => {
    const wanted = Array.from({ length: 8 }, (_, index) =>
      request(`s${index}`, `src:p${index}`),
    )

    const found = await readPointSeries(wanted, undefined, NOW)

    expect(aggregateMock).toHaveBeenCalledTimes(1)
    expect(callAt(0).nodeKeys).toEqual([
      'src:p0',
      'src:p1',
      'src:p2',
      'src:p3',
      'src:p4',
      'src:p5',
      'src:p6',
      'src:p7',
    ])
    expect(found.size).toBe(8)
  })

  /** 验证多个槽绑定同一节点时去重查询并共享结果。 */
  it('同一个点位被两个槽绑着只问一次，两个槽拿到同一条序列', async () => {
    aggregateMock.mockResolvedValue(
      aggregate([
        {
          node_key: 'src:p1',
          at: Date.parse('2026-08-14T11:30:00Z'),
          value: 7,
        },
      ]),
    )

    const found = await readPointSeries(
      [request('a', 'src:p1'), request('b', 'src:p1')],
      undefined,
      NOW,
    )

    expect(callAt(0).nodeKeys).toEqual(['src:p1'])
    const point = { t: Date.parse('2026-08-14T11:30:00Z'), v: 7 }
    expect(found.get('a')).toMatchObject({ state: 'ok', points: [point] })
    expect(found.get('b')).toMatchObject({ state: 'ok', points: [point] })
  })

  /** 验证窗口不同的查询拆分为各自独立的请求。 */
  it('窗口不同的两条各问各的', async () => {
    await readPointSeries(
      [
        request('a', 'src:p1'),
        request('b', 'src:p2', { range: { lastWindow: '2h' } }),
      ],
      undefined,
      NOW,
    )

    expect(aggregateMock).toHaveBeenCalledTimes(2)
    expect(callAt(0).fromMs).toBe(NOW - 3_600_000)
    expect(callAt(1).fromMs).toBe(NOW - 7_200_000)
  })

  /** 验证点位数量超出单批上限时拆分为多次请求。 */
  it('超过 50 个点位切成两次请求', async () => {
    const wanted = Array.from({ length: 60 }, (_, index) =>
      request(`s${index}`, `src:p${index}`),
    )

    await readPointSeries(wanted, undefined, NOW)

    expect(aggregateMock).toHaveBeenCalledTimes(2)
    expect((callAt(0).nodeKeys as string[]).length).toBe(50)
    expect((callAt(1).nodeKeys as string[]).length).toBe(10)
  })

  /** 验证取消信号透传至每一次底层请求。 */
  it('取消信号原样递到每一次请求上', async () => {
    const controller = new AbortController()

    await readPointSeries([request('a', 'src:p1')], controller.signal, NOW)

    expect(aggregateMock.mock.calls[0]?.[1]).toBe(controller.signal)
  })
})

/** 桶宽选择与长窗切段测试。 */
describe('桶宽与切段', () => {
  /** 验证未指定桶宽时按窗口长度自动选择档位。 */
  it('没配桶宽时按窗口长度自动选一档', async () => {
    await readPointSeries([request('a', 'src:p1')], undefined, NOW)

    expect(callAt(0).interval).toBe('30s')
  })

  /** 验证无法识别的桶宽配置回落为自动档位。 */
  it('认不出的桶宽写法回落自动档，不硬喂给接口换一个 422', async () => {
    await readPointSeries(
      [
        request('a', 'src:p1', {
          range: { lastWindow: '2h' },
          interval: '7分钟',
        }),
      ],
      undefined,
      NOW,
    )

    expect(callAt(0).interval).toBe('1m')
  })

  /** 验证明确指定的桶宽在长窗口下通过切段保留原档位。 */
  it('⚠ 明确选的档不因窗口太长被降档：一年日历切成两段各问一次', async () => {
    const earliest = NOW - 300 * DAY
    const latest = NOW - DAY
    aggregateMock
      .mockResolvedValueOnce(
        aggregate([{ node_key: 'src:p1', at: earliest, value: 1 }]),
      )
      .mockResolvedValueOnce(
        aggregate([{ node_key: 'src:p1', at: latest, value: 3 }]),
      )

    const found = await readPointSeries([calendarYear()], undefined, NOW)

    expect(aggregateMock).toHaveBeenCalledTimes(2)
    expect(callAt(0).interval).toBe('1d')
    expect(callAt(1).fromMs).toBe(callAt(0).toMs)
    expect(callAt(1).toMs).toBe(NOW)
    expect(found.get('a')).toMatchObject({
      state: 'ok',
      points: [
        { t: earliest, v: 1 },
        { t: latest, v: 3 },
      ],
    })
  })

  /** 验证日桶分段起点对齐至当地零点边界。 */
  it('⚠ 段起点吸附到桶网格：日桶按当地零点切，不从窗口左端那个任意毫秒切', async () => {
    await readPointSeries([calendarYear()], undefined, NOW)

    expect(localParts(callAt(0).fromMs)).toEqual([0, 0, 0, 0])
    expect(callAt(0).toMs).toBe((callAt(0).fromMs as number) + 190 * DAY)
    expect(callAt(0).fromMs).toBeLessThanOrEqual(NOW - 365 * DAY)
  })

  /** 验证秒级桶宽的分段起点对齐至整秒网格。 */
  it('⚠ 秒档同样吸附：窗口左端是「此刻减相对窗」，几乎不落在格子上', async () => {
    const odd = NOW + 1234

    await readPointSeries(
      [
        request('a', 'src:p1', {
          range: { lastWindow: '10m' },
          interval: '1s',
        }),
      ],
      undefined,
      odd,
    )

    expect((callAt(0).fromMs as number) % 1000).toBe(0)
    expect(callAt(0).toMs).toBe((callAt(0).fromMs as number) + 190_000)
    expect(callAt(1).fromMs).toBe(callAt(0).toMs)
  })

  /** 验证切分出的多段请求并发发出。 */
  it('⚠ 切出来的几段一起发，不是一段等一段', async () => {
    const pending = readPointSeries([calendarYear()], undefined, NOW)

    expect(aggregateMock).toHaveBeenCalledTimes(2)

    await pending
  })

  /** 验证分段数超出上限时整窗降档并报告目标档位。 */
  it('⚠ 段数超上限时整窗降档，并如实标出降到了哪一档', async () => {
    const found = await readPointSeries(
      [
        request('a', 'src:p1', {
          range: { lastWindow: '365d' },
          interval: '1s',
        }),
      ],
      undefined,
      NOW,
    )

    expect(aggregateMock).toHaveBeenCalledTimes(1)
    expect(callAt(0).interval).toBe('2d')
    expect(found.get('a')).toMatchObject({
      state: 'ok',
      coarsenedTo: '2d',
      isTruncated: true,
    })
    expect(found.get('a')).not.toHaveProperty('truncatedSide')
  })

  /** 验证多段返回同一时间格时合并去重。 */
  it('段与段回了同一格时只留一份', async () => {
    const shared = NOW - 200 * DAY
    aggregateMock.mockResolvedValue(
      aggregate([{ node_key: 'src:p1', at: shared, value: 2 }]),
    )

    const found = await readPointSeries([calendarYear()], undefined, NOW)

    expect(found.get('a')).toMatchObject({
      state: 'ok',
      points: [{ t: shared, v: 2 }],
    })
  })

  /** 验证起止时刻相同时仍发起一次查询。 */
  it('窗口塌成一个瞬间时也问一次，不是零次', async () => {
    await readPointSeries(
      [request('a', 'src:p1', { range: { fromMs: NOW, toMs: NOW } })],
      undefined,
      NOW,
    )

    expect(aggregateMock).toHaveBeenCalledTimes(1)
    expect(callAt(0).fromMs).toBe(NOW)
  })
})

/** 桶宽可达性判断测试。 */
describe('档位够不够得着', () => {
  /** 验证自动档位始终可用。 */
  it('自动档永远够得着：它本来就是按整窗挑的', () => {
    expect(isBucketOutOfReach(365 * DAY, TREND_BUCKET_AUTO)).toBe(false)
  })

  /** 验证一年窗口下的日桶和十二小时桶均在分段上限内。 */
  it('⚠ 一年窗的日桶够得着：判据是切几段，不是一次问得下几个桶', () => {
    expect(isBucketOutOfReach(365 * DAY, '1d')).toBe(false)
    expect(isBucketOutOfReach(365 * DAY, '12h')).toBe(false)
  })

  /** 验证超出分段上限的细粒度桶宽被判为不可达。 */
  it('细到切爆上限的那几档够不着', () => {
    expect(isBucketOutOfReach(365 * DAY, '1s')).toBe(true)
    expect(isBucketOutOfReach(365 * DAY, '1h')).toBe(true)
  })

  /** 验证未知桶宽写法按自动档处理为可达。 */
  it('认不出的写法按自动档算，不会被判成够不着', () => {
    expect(isBucketOutOfReach(365 * DAY, '7分钟')).toBe(false)
  })
})

/** 序列结果归并与状态标识测试。 */
describe('结论', () => {
  /** 验证未配置聚合方式时使用默认值而配置后按指定值发送。 */
  it('没配聚合档位时跟服务端缺省走，配了就照配的发', async () => {
    await readPointSeries(
      [request('a', 'src:p1'), request('b', 'src:p2', { aggregate: 'max' })],
      undefined,
      NOW,
    )

    expect(callAt(0).aggregate).toBe('avg')
    expect(callAt(1).aggregate).toBe('max')
  })

  /** 验证窗口内无数据点时返回正常空序列状态。 */
  it('窗内 0 点是 ok 加空序列，不是取不到', async () => {
    const found = await readPointSeries(
      [request('a', 'src:p1')],
      undefined,
      NOW,
    )

    expect(found.get('a')).toEqual({
      state: 'ok',
      points: [],
      isTruncated: false,
      isStale: false,
    })
  })

  /** 验证发生截断时透传截断方向标识。 */
  it('触顶方向原样透传：聚合砍掉的是更晚那一段', async () => {
    aggregateMock.mockResolvedValue(aggregate([], true))

    const found = await readPointSeries(
      [request('a', 'src:p1')],
      undefined,
      NOW,
    )

    expect(found.get('a')).toMatchObject({
      isTruncated: true,
      truncatedSide: 'late',
    })
  })

  /** 验证未截断时不输出截断方向字段。 */
  it('没触顶就不写方向，免得文案照着一个不存在的方向说', async () => {
    const found = await readPointSeries(
      [request('a', 'src:p1')],
      undefined,
      NOW,
    )

    expect(found.get('a')).not.toHaveProperty('truncatedSide')
  })

  /** 验证响应中包含未请求点位时不会串入其他槽位。 */
  it('回参里冒出没问过的点位也不会串到别的槽上', async () => {
    aggregateMock.mockResolvedValue(
      aggregate([
        {
          node_key: 'src:other',
          at: Date.parse('2026-08-14T11:30:00Z'),
          value: 9,
        },
      ]),
    )

    const found = await readPointSeries(
      [request('a', 'src:p1')],
      undefined,
      NOW,
    )

    expect(found.get('a')).toMatchObject({ state: 'ok', points: [] })
  })
})

/** 查询失败隔离与错误消息测试。 */
describe('失败', () => {
  /** 验证无法识别的相对窗直接返回错误而不发起请求。 */
  it('⚠ 认不出的相对窗落 invalid-query，不是静默回落一小时', async () => {
    const found = await readPointSeries(
      [request('a', 'src:p1', { range: { lastWindow: '1w' } })],
      undefined,
      NOW,
    )

    expect(aggregateMock).not.toHaveBeenCalled()
    expect(found.get('a')).toEqual({
      state: 'error',
      message: expect.stringContaining('1w'),
    })
  })

  /** 验证单组查询失败不会影响其他分组的结果。 */
  it('一组取不到不拖垮另一组', async () => {
    aggregateMock
      .mockRejectedValueOnce(new Error('后端挂了'))
      .mockResolvedValueOnce(aggregate())

    const found = await readPointSeries(
      [
        request('a', 'src:p1'),
        request('b', 'src:p2', { range: { lastWindow: '2h' } }),
      ],
      undefined,
      NOW,
    )

    expect(found.get('a')).toEqual({ state: 'error', message: '后端挂了' })
    expect(found.get('b')).toMatchObject({ state: 'ok' })
  })

  /** 验证非标准异常对象仍能提取为字符串错误消息。 */
  it('不是 Error 的东西也说得出一句话', async () => {
    aggregateMock.mockRejectedValue('说不清')

    const found = await readPointSeries(
      [request('a', 'src:p1')],
      undefined,
      NOW,
    )

    expect(found.get('a')).toEqual({ state: 'error', message: '说不清' })
  })
})

/** 验证绑定时区透传至聚合请求。 */
it('把绑定时区传到聚合接口', async () => {
  await readPointSeries(
    [request('a', 'src:p1', { timezone: 'Asia/Shanghai' })],
    undefined,
    NOW,
  )
  expect(callAt(0).timezone).toBe('Asia/Shanghai')
})

/** 验证分段边界按绑定时区的当地零点对齐。 */
it('分段边界按绑定时区而不是浏览器时区对齐', async () => {
  await readPointSeries(
    [
      request('a', 'src:p1', {
        range: { lastWindow: '365d' },
        interval: '1d',
        timezone: 'Asia/Tokyo',
      }),
    ],
    undefined,
    NOW,
  )
  expect(aggregateMock.mock.calls.length).toBeGreaterThan(1)
  for (let i = 0; i < aggregateMock.mock.calls.length; i += 1) {
    const from = callAt(i).fromMs
    expect(typeof from).toBe('number')
    expect(
      new Intl.DateTimeFormat('en', {
        timeZone: 'Asia/Tokyo',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(new Date(Number(from))),
    ).toBe('00:00')
  }
})
