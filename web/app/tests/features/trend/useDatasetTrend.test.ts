/** @fileoverview 验证台账趋势查询的竞态丢弃、卸载防写、无效请求拦截与过期提示。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatasetColumn, DatasetSeries } from '@dt/contracts'

import * as dataset from '@/api/dataset'
import { useDatasetTrend } from '@/features/trend/useDatasetTrend'

/**
 * 构造台账数值列测试夹具。
 * @param key 列标识。
 */
function column(key: string): DatasetColumn {
  return {
    id: `id-${key}`,
    table_id: 't1',
    key,
    name: key,
    unit: 'kW',
    decimals: null,
    data_type: 'number',
    source: 'point',
    agg: 'avg',
    node_key: null,
    formula: null,
    formula_deps: null,
    order_index: 0,
    is_required: false,
    default_value: null,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
  }
}

/**
 * 构造单点位台账序列响应夹具。
 * @param value 采样数值。
 */
function answer(value: number): DatasetSeries {
  return {
    series: { a: [{ ts: '2026-08-24T00:00:00.000Z', value }] },
    is_truncated: false,
    limit: 5000,
  }
}

/** 创建可手动控制兑现时机的延迟 Promise。 */
function deferred(): {
  promise: Promise<DatasetSeries>
  settle: (value: DatasetSeries) => void
} {
  /** 兑现延迟 Promise 的回调函数。 */
  let settle: (value: DatasetSeries) => void = () => undefined
  const promise = new Promise<DatasetSeries>((resolve) => {
    settle = resolve
  })
  return { promise, settle }
}

/** 构造绑定单列的台账趋势组合式实例。 */
function trend() {
  return useDatasetTrend(
    () => 't1',
    () => [column('a')],
  )
}

beforeEach(() => {
  vi.spyOn(dataset, 'getDatasetSeries')
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证并发请求与实例卸载时的状态保护。 */
describe('竞态', () => {
  /** 验证后返回的旧请求结果不会覆盖最新请求结果。 */
  it('⚠ 先发后回的那一次不许覆盖后发先回的结果', async () => {
    const slow = deferred()
    const fast = deferred()
    vi.mocked(dataset.getDatasetSeries)
      .mockReturnValueOnce(slow.promise)
      .mockReturnValueOnce(fast.promise)
    const one = trend()

    const first = one.query()
    const second = one.query()
    fast.settle(answer(2))
    await second
    slow.settle(answer(1))
    await first

    expect(one.series.value[0]?.points).toEqual([
      ['2026-08-24T00:00:00.000Z', 2],
    ])
  })

  /** 验证卸载后才返回的请求不再更新序列或错误状态。 */
  it('⚠ 卸载之后返回的那一次不许再写状态', async () => {
    const late = deferred()
    vi.mocked(dataset.getDatasetSeries).mockReturnValueOnce(late.promise)
    const one = trend()

    const flying = one.query()
    one.dispose()
    late.settle(answer(9))
    await flying

    expect(one.series.value).toEqual([])
    expect(one.failure.value).toBe(null)
  })
})

/** 验证前置条件不满足时不发起网络请求。 */
describe('不该发的请求一律不发', () => {
  /** 验证未选中任何列时不发送查询请求。 */
  it('一条都没勾时不发请求', async () => {
    const one = useDatasetTrend(
      () => 't1',
      () => [],
    )
    await one.query()
    expect(vi.mocked(dataset.getDatasetSeries)).not.toHaveBeenCalled()
  })

  /** 验证自定义时间范围不完整时不发送查询请求。 */
  it('自定义范围填不全时不发请求——本地就看得出的错不该占一次往返', async () => {
    const one = trend()
    one.range.value = { preset: 'custom', from: '', to: '' }
    await one.query()
    expect(vi.mocked(dataset.getDatasetSeries)).not.toHaveBeenCalled()
  })
})

/** 验证查询条件变化后的结果过期标记。 */
describe('图已过期的提示', () => {
  /** 验证修改时间范围会标记过期并在重新查询后清除。 */
  it('⚠ 换了时间范围就提示，再查一次就消掉', async () => {
    vi.mocked(dataset.getDatasetSeries).mockResolvedValue(answer(1))
    const one = trend()
    await one.query()
    expect(one.dirty.value).toBe(false)

    one.range.value = { preset: 'custom', from: '2026-08-01T00:00', to: '' }
    expect(one.dirty.value).toBe(true)
    one.range.value = {
      preset: 'custom',
      from: '2026-08-01T00:00',
      to: '2026-08-02T00:00',
    }
    await one.query()
    expect(one.dirty.value).toBe(false)
  })
})
