/** @fileoverview 点位趋势项转换、批量聚合读取、心跳结转与同名区分测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CollectHistoryAggregate, CollectPoint } from '@dt/contracts'

import * as histories from '@/api/pointHistories'
import {
  distinctPointLabels,
  readPointReadings,
  toTrendItem,
} from '@/pages/Trend/scripts/pointTrendData'

/**
 * 构造测试用采集点位对象。
 * @param over 需要覆盖的点位字段
 */
function point(over: Partial<CollectPoint> = {}): CollectPoint {
  return {
    id: 'p1',
    source_id: 's1',
    node_key: 's1:p1',
    code: 'p1',
    name: '车间温度',
    address: 'ns=2;s=T1',
    data_type: 'float',
    unit: '℃',
    sampling_interval_ms: 1000,
    deadband: 0,
    archive_enabled: true,
    archive_max_interval_ms: 60_000,
    archive_retention_days: null,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...over,
  }
}

const FROM = Date.parse('2026-08-24T00:00:00.000Z') // 查询起始时间戳
const TO = Date.parse('2026-08-24T06:00:00.000Z') // 查询结束时间戳

/**
 * 构造测试用历史聚合响应对象。
 * @param over 需要覆盖的聚合响应字段
 */
function aggregate(
  over: Partial<CollectHistoryAggregate> = {},
): CollectHistoryAggregate {
  return {
    items: [],
    interval: '2m',
    aggregate: 'avg',
    timezone: 'Asia/Shanghai',
    is_truncated: false,
    ...over,
  }
}

/**
 * 构造单个时间桶样本数据。
 * @param nodeKey 点位稳定键
 * @param minute 相对起始时间的分钟偏移
 * @param value 桶内聚合值
 */
function bucket(nodeKey: string, minute: number, value: number | null) {
  return {
    node_key: nodeKey,
    bucket_start: new Date(FROM + minute * 60_000).toISOString(),
    value,
    sample_count: 1,
  }
}

/**
 * 构造点位读数查询入参。
 * @param over 需要覆盖的查询参数字段
 */
function query(over: Partial<Parameters<typeof readPointReadings>[0]> = {}) {
  return {
    wanted: [toTrendItem(point())],
    fromMs: FROM,
    toMs: TO,
    aggregate: 'avg',
    interval: 'auto',
    ...over,
  }
}

beforeEach(() => {
  vi.spyOn(histories, 'fetchPointAggregate').mockResolvedValue(aggregate())
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证采集点位转换为趋势勾选项的规则。 */
describe('摊成勾选项', () => {
  /** 验证单位进入展示名称并作为分组键。 */
  it('量纲进名字，也当 Y 轴分组键', () => {
    const item = toTrendItem(point())
    expect(item.label).toBe('车间温度（℃）')
    expect(item.unit).toBe('℃')
    expect(item.key).toBe('s1:p1')
    expect(item.isDrawable).toBe(true)
  })

  /** 验证停用归档的点位标记为未记录历史且不可绘制。 */
  it('在清单中标明当前停止归档的点位', () => {
    const item = toTrendItem(point({ archive_enabled: false }))
    expect(item.label).toContain('未记录历史')
    expect(item.isDrawable).toBe(false)
  })

  /** 验证无单位点位不附加空括号。 */
  it('没有量纲时不硬编一个空括号', () => {
    expect(toTrendItem(point({ unit: null })).label).toBe('车间温度')
  })

  /** 验证结转时长上限取点位自身的归档心跳间隔。 */
  it('⚠ 结转上限取这个点位自己的归档心跳，不是一个全局常数', () => {
    expect(toTrendItem(point({ archive_max_interval_ms: 5_000 })).holdMs).toBe(
      5_000,
    )
  })
})

/** 验证批量点位分桶读数请求、回落与结转行为。 */
describe('取一批点位的分桶读数', () => {
  /** 验证多个点位通过单次批量请求获取。 */
  it('⚠ 一次请求问完全部点位，不是一个点位一次', async () => {
    await readPointReadings(
      query({
        wanted: [
          toTrendItem(point()),
          toTrendItem(point({ node_key: 's1:p2' })),
        ],
      }),
    )
    const spy = vi.mocked(histories.fetchPointAggregate)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy.mock.calls[0]?.[0].nodeKeys).toEqual(['s1:p1', 's1:p2'])
  })

  /** 验证自动间隔档位随时间窗口选择并透传聚合方式。 */
  it('自动档按窗口选间隔，档位与折算一起下去', async () => {
    const result = await readPointReadings(query({ aggregate: 'max' }))
    const sent = vi.mocked(histories.fetchPointAggregate).mock.calls[0]?.[0]
    expect(sent?.interval).toBe('2m')
    expect(sent?.aggregate).toBe('max')
    expect(result.bucket.ms).toBe(120_000)
  })

  /** 验证合理的手选聚合间隔按原值请求。 */
  it('手选的间隔原样下去，不被自动档盖掉', async () => {
    const result = await readPointReadings(query({ interval: '30m' }))
    const sent = vi.mocked(histories.fetchPointAggregate).mock.calls[0]?.[0]
    expect(sent?.interval).toBe('30m')
    expect(result.bucket.ms).toBe(1_800_000)
  })

  /** 验证过细的手选间隔回落到自动档位。 */
  it('⚠ 手选的间隔细到会问超上限时回落自动档，而不是换回半截曲线', async () => {
    const result = await readPointReadings(query({ interval: '1s' }))
    expect(
      vi.mocked(histories.fetchPointAggregate).mock.calls[0]?.[0].interval,
    ).toBe('2m')
    expect(result.bucket.value).toBe('2m')
  })

  /** 验证响应按点位归位且无数据点位返回空序列。 */
  it('按点位归位；一格都没有的点位回一条空序列而不是不出现', async () => {
    vi.mocked(histories.fetchPointAggregate).mockResolvedValue(
      aggregate({ items: [bucket('s1:p1', 0, 21)] }),
    )
    const result = await readPointReadings(
      query({
        wanted: [
          toTrendItem(point()),
          toTrendItem(point({ node_key: 's1:p2' })),
        ],
      }),
    )
    expect(result.readings.map((one) => one.key)).toEqual(['s1:p1', 's1:p2'])
    expect(result.readings[1]?.points).toEqual([])
  })

  /** 验证心跳时长内缺失分桶延续上一读数并在超时后断档。 */
  it('⚠ 空掉的格保持上一个读数，别把「值没变」画成一片虚线', async () => {
    vi.mocked(histories.fetchPointAggregate).mockResolvedValue(
      aggregate({ items: [bucket('s1:p1', 0, 21), bucket('s1:p1', 6, 22)] }),
    )
    const result = await readPointReadings(query())
    expect(result.readings[0]?.points.slice(0, 4).map((one) => one.v)).toEqual([
      21,
      21,
      null,
      22,
    ])
  })

  /** 验证心跳足够长时空缺分桶持续延续上一读数。 */
  it('心跳够长时一路结转到下一条读数，中间不出现断档', async () => {
    vi.mocked(histories.fetchPointAggregate).mockResolvedValue(
      aggregate({ items: [bucket('s1:p1', 0, 21), bucket('s1:p1', 6, 22)] }),
    )
    const result = await readPointReadings(
      query({
        wanted: [toTrendItem(point({ archive_max_interval_ms: 3_600_000 }))],
      }),
    )
    expect(result.readings[0]?.points.slice(0, 4).map((one) => one.v)).toEqual([
      21, 21, 21, 22,
    ])
  })

  /** 验证末条读数后仅按点位心跳时长向后结转。 */
  it('⚠ 末尾那一段照同一条规则结转：采集停了之后曲线只再走一个心跳', async () => {
    vi.mocked(histories.fetchPointAggregate).mockResolvedValue(
      aggregate({ items: [bucket('s1:p1', 0, 21)] }),
    )
    const result = await readPointReadings(query())
    const points = result.readings[0]?.points ?? []
    expect(points.map((one) => one.v)).toEqual([21, 21])
    expect(points.at(-1)?.t).toBe(FROM + 120_000)
  })

  /** 验证结果截断标记如实透传。 */
  it('触顶如实带上来', async () => {
    vi.mocked(histories.fetchPointAggregate).mockResolvedValue(
      aggregate({ is_truncated: true }),
    )
    const result = await readPointReadings(query())
    expect(result.isTruncated).toBe(true)
  })

  /** 验证请求失败时整体抛出错误而不返回部分序列。 */
  it('⚠ 取数失败整次就 reject，绝不返回半张图', async () => {
    vi.mocked(histories.fetchPointAggregate).mockRejectedValue(
      new Error('归档库连不上'),
    )
    await expect(readPointReadings(query())).rejects.toThrow('归档库连不上')
  })
})

/** 验证同名来源与点位的展示标签区分及稳定键不变。 */
it('来源也同名时采用短码，短码冲突时仍能区分，绑定键始终不变', () => {
  /**
   * 构造指定来源 ID 的测试趋势项。
   * @param id 数据源标识
   */
  const make = (id: string) =>
    toTrendItem(point({ source_id: id, node_key: id + ':temp' }))
  const distinct = distinctPointLabels(
    [make('a123456'), make('b654321')],
    () => '生产车间',
  )
  expect(distinct.map((item) => item.label)).toEqual([
    '生产车间 / 车间温度（℃） · 123456 · temp',
    '生产车间 / 车间温度（℃） · 654321 · temp',
  ])
  const collision = distinctPointLabels(
    [make('a123456'), make('b123456')],
    () => '',
  )
  expect(collision[0]?.label).not.toBe(collision[1]?.label)
  expect(collision.map((item) => item.key)).toEqual([
    'a123456:temp',
    'b123456:temp',
  ])
})
