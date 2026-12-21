/** @fileoverview 校验历史点位分桶查询工具的缺失值统计、参数校验与回执封装。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CollectHistoryBucket } from '@dt/contracts'
import type * as PointHistoriesApi from '@/api/pointHistories'

const mocks = vi.hoisted(() => ({
  resolveLivePoint: vi.fn(),
  fetchPointAggregate: vi.fn(),
}))

vi.mock('@/features/knowledgeChat/liveTools', () => ({
  resolveLivePoint: mocks.resolveLivePoint,
}))

vi.mock('@/api/pointHistories', async (importOriginal) => {
  const actual = await importOriginal<typeof PointHistoriesApi>()
  return {
    ...actual,
    fetchPointAggregate: mocks.fetchPointAggregate,
  }
})

import {
  QUERY_HISTORY,
  runHistoryTool,
  summarizeBuckets,
} from '@/features/knowledgeChat/historyTools'

const NK1 = '019a3000-0000-7000-8000-000000000001:CH1_POWER_KW' // 测试用 1# 冷机功率点位键
const NK2 = '019a3000-0000-7000-8000-000000000001:CH2_POWER_KW' // 测试用 2# 冷机功率点位键

beforeEach(() => {
  mocks.resolveLivePoint.mockReset()
  mocks.fetchPointAggregate.mockReset()
})

/** 验证分桶统计摘要的缺失值与零值处理。 */
describe('summarizeBuckets', () => {
  /** 验证统计结果正确区分缺失值与零值并计算非零均值。 */
  it('严格区分缺失 null 与停机 0 值，并给出非零运行均值', () => {
    const buckets: CollectHistoryBucket[] = [
      {
        node_key: NK1,
        bucket_start: '2026-12-11T00:00:00Z',
        value: 180,
        sample_count: 60,
      },
      {
        node_key: NK1,
        bucket_start: '2026-12-12T00:00:00Z',
        value: null,
        sample_count: 0,
      },
      {
        node_key: NK1,
        bucket_start: '2026-12-13T00:00:00Z',
        value: 0,
        sample_count: 60,
      },
      {
        node_key: NK1,
        bucket_start: '2026-12-14T00:00:00Z',
        value: 200,
        sample_count: 60,
      },
    ]

    const summary = summarizeBuckets(buckets)
    expect(summary).toEqual({
      valid_count: 3,
      missing_count: 1,
      zero_count: 1,
      sum: 380,
      avg: 126.6667,
      nonzero_avg: 190,
      min: 0,
      min_ts: '2026-12-13T00:00:00Z',
      max: 200,
      max_ts: '2026-12-14T00:00:00Z',
    })
  })

  /** 验证全缺失分桶序列返回空均值与空极值。 */
  it('全缺失序列的均值与极值全部返回 null', () => {
    const summary = summarizeBuckets([
      {
        node_key: NK1,
        bucket_start: '2026-12-11T00:00:00Z',
        value: null,
        sample_count: 0,
      },
    ])
    expect(summary.valid_count).toBe(0)
    expect(summary.missing_count).toBe(1)
    expect(summary.avg).toBeNull()
    expect(summary.nonzero_avg).toBeNull()
  })
})

/** 验证历史点位查询工具的批量聚合与参数校验契约。 */
describe('runHistoryTool', () => {
  /** 验证校验点位后返回含统计摘要的结构化查询回执。 */
  it('校验点位后一次批量聚合，并返回含统计摘要的结构化回执', async () => {
    mocks.resolveLivePoint.mockImplementation((nodeKey: string) =>
      Promise.resolve({
        kind: 'collect.live.v1',
        node_key: nodeKey,
        source_id: '019a3000-0000-7000-8000-000000000001',
        name: nodeKey.endsWith('CH1_POWER_KW') ? '1#冷机功率' : '2#冷机功率',
        source_name: '冷站PLC',
        source_protocol: 'modbus_tcp',
        unit: 'kW',
      }),
    )
    mocks.fetchPointAggregate.mockResolvedValue({
      interval: '1d',
      aggregate: 'avg',
      timezone: 'Asia/Shanghai',
      is_truncated: false,
      items: [
        {
          node_key: NK1,
          bucket_start: '2026-12-11T00:00:00Z',
          value: 210.5,
          sample_count: 24,
        },
        {
          node_key: NK2,
          bucket_start: '2026-12-11T00:00:00Z',
          value: 245,
          sample_count: 24,
        },
      ],
    })

    const raw = await runHistoryTool({
      call_id: 'h1',
      name: QUERY_HISTORY,
      arguments: {
        node_keys: [NK1, NK2],
        range_start: '2026-12-11T00:00:00Z',
        range_end: '2026-12-17T23:59:59Z',
      },
    })
    const parsed = JSON.parse(raw) as {
      kind: string
      interval: string
      series: { node_key: string; summary: { avg: number } }[]
    }

    expect(parsed.kind).toBe('collect.history.v1')
    expect(parsed.interval).toBe('1d')
    expect(parsed.series).toHaveLength(2)
    expect(parsed.series[0]?.summary.avg).toBe(210.5)
    expect(mocks.resolveLivePoint).toHaveBeenCalledWith(NK1, undefined, {
      requireEnabled: false,
    })
    expect(mocks.fetchPointAggregate).toHaveBeenCalledTimes(1)
  })

  /** 验证空点位列表、单边时间边界与非法粒度均被拒绝。 */
  it('拒绝空 node_keys、单边时间参数和非法粒度', async () => {
    await expect(
      runHistoryTool({
        call_id: 'h2',
        name: QUERY_HISTORY,
        arguments: { node_keys: [] },
      }),
    ).rejects.toThrow('node_keys')

    await expect(
      runHistoryTool({
        call_id: 'h3',
        name: QUERY_HISTORY,
        arguments: { node_keys: [NK1], range_start: '2026-12-11T00:00:00Z' },
      }),
    ).rejects.toThrow('成对')

    await expect(
      runHistoryTool({
        call_id: 'h4',
        name: QUERY_HISTORY,
        arguments: { node_keys: [NK1], interval: '99m' },
      }),
    ).rejects.toThrow('不支持的分桶粒度')

    await expect(
      runHistoryTool({
        call_id: 'h5',
        name: QUERY_HISTORY,
        arguments: { node_keys: [NK1], aggregate: 'median' },
      }),
    ).rejects.toThrow('不支持的聚合方式')

    await expect(
      runHistoryTool({
        call_id: 'h6',
        name: 'collect.other',
        arguments: { node_keys: [NK1] },
      }),
    ).rejects.toThrow('不支持')
  })
})
