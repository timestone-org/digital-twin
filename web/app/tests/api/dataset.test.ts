/** @fileoverview 台账管理、记录读写、人工修正与序列查询接口契约测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as client from '@/api/client'
import * as dataset from '@/api/dataset'
import { PLATFORM_BASE_URL } from '@/config/app'

let requestMock: ReturnType<typeof vi.fn<typeof client.request>>

beforeEach(() => {
  requestMock = vi
    .fn<typeof client.request>()
    .mockResolvedValue({ items: [], page: 1, size: 200, total: 0 })
  vi.spyOn(client, 'request').mockImplementation(requestMock)
  vi.spyOn(client, 'requestData').mockImplementation(requestMock)
})

afterEach(() => {
  vi.restoreAllMocks()
})

// 示例台账数据行定位信息
const ROW = {
  tableId: 't1',
  rowId: 'r9',
  ts: '2026-02-02T03:04:00.000Z',
}

/** 获取最近一次请求的路径与配置。 */
function call(): [string, Record<string, unknown>] {
  const args = requestMock.mock.calls.at(-1)
  return [args?.[0] as string, (args?.[1] ?? {}) as Record<string, unknown>]
}

/** 验证全部台账接口均使用平台服务前缀。 */
describe('每一条都打 platform 前缀', () => {
  /** 验证指定台账接口请求包含平台服务前缀。 */
  it.each([
    ['listDatasetTables', () => dataset.listDatasetTables()],
    [
      'createDatasetTable',
      () => dataset.createDatasetTable({ code: 'energy', name: '能耗台账' }),
    ],
    [
      'updateDatasetTable',
      () => dataset.updateDatasetTable('t1', { name: '改' }),
    ],
    ['deleteDatasetTable', () => dataset.deleteDatasetTable('t1')],
    ['listDatasetRecords', () => dataset.listDatasetRecords('t1')],
    [
      'createDatasetRecord',
      () => dataset.createDatasetRecord('t1', { values: {} }),
    ],
    ['deleteDatasetRecord', () => dataset.deleteDatasetRecord(ROW)],
    [
      'clearDatasetRecordOverrides',
      () => dataset.clearDatasetRecordOverrides(ROW, ['kwh']),
    ],
    [
      'clearDatasetOverridesInRange',
      () =>
        dataset.clearDatasetOverridesInRange('t1', { column_keys: ['kwh'] }),
    ],
    ['startDatasetRecompute', () => dataset.startDatasetRecompute('t1')],
    ['getDatasetRecompute', () => dataset.getDatasetRecompute('t1')],
    ['getDatasetSeries', () => dataset.getDatasetSeries('t1', ['kwh'])],
  ])('%s', async (_name, run) => {
    await run()
    const [, options] = call()
    expect(options.baseUrl).toBe(PLATFORM_BASE_URL)
  })
})

/** 验证台账表的增删改查接口契约。 */
describe('台账的读写', () => {
  /** 验证台账列表路径与分页查询参数。 */
  it('列表带翻页参数，路径是资源复数', async () => {
    await dataset.listDatasetTables({ page: 1, size: 200 })
    const [path, options] = call()
    expect(path).toBe('/dataset-tables')
    expect(options.query).toEqual({ page: 1, size: 200 })
  })

  /** 验证新建台账提交编码并携带幂等键。 */
  it('建表把编码一起提交，且带幂等键', async () => {
    await dataset.createDatasetTable(
      { code: 'energy', name: '能耗台账', collect_mode: 'aggregate' },
      'key-1',
    )
    const [path, options] = call()
    expect(path).toBe('/dataset-tables')
    expect(options.method).toBe('POST')
    expect(options.body).toEqual({
      code: 'energy',
      name: '能耗台账',
      collect_mode: 'aggregate',
    })
    expect(options.headers).toEqual({ 'Idempotency-Key': 'key-1' })
  })

  /** 验证更新台账使用 PATCH 且不包含不可变编码字段。 */
  it('改表走 PATCH，且**不带** code——它建后不可改', async () => {
    await dataset.updateDatasetTable('t1', { name: '新名', is_enabled: false })
    const [path, options] = call()
    expect(path).toBe('/dataset-tables/t1')
    expect(options.method).toBe('PATCH')
    expect(options.body).not.toHaveProperty('code')
  })

  /** 验证默认删除台账不启用强制删除选项。 */
  it('删除默认不 force：台账下还有行时后端该拦住这一次', async () => {
    await dataset.deleteDatasetTable('t1')
    const [path, options] = call()
    expect(path).toBe('/dataset-tables/t1')
    expect(options.method).toBe('DELETE')
    expect(options.query).toEqual({ force: false })
  })

  /** 验证确认强删时查询参数携带强制标记。 */
  it('确认后连历史一起删才带 force', async () => {
    await dataset.deleteDatasetTable('t1', true)
    expect(call()[1].query).toEqual({ force: true })
  })

  /** 验证普通删除与强制删除分别使用独立幂等键。 */
  it('⚠ 两段式删除的两次调用各用各的幂等键', async () => {
    await dataset.deleteDatasetTable('t1')
    const first = call()[1].headers
    await dataset.deleteDatasetTable('t1', true)
    expect(call()[1].headers).not.toEqual(first)
  })

  /** 验证删除台账调用无响应体请求入口。 */
  it('删除走 request 而不是 requestData：这条是 204，没有 data', async () => {
    await dataset.deleteDatasetTable('t1')
    expect(client.request).toHaveBeenCalled()
  })
})

/** 验证台账与列清单查询支持取消信号透传。 */
describe('台账与列清单可取消', () => {
  /** 验证台账清单请求透传取消信号。 */
  it('台账清单把取消信号传给 HTTP 客户端', async () => {
    const controller = new AbortController()
    await dataset.listDatasetTables({}, controller.signal)
    expect(call()[1].signal).toBe(controller.signal)
  })

  /** 验证列清单请求透传取消信号。 */
  it('列清单把取消信号传给 HTTP 客户端', async () => {
    const controller = new AbortController()
    await dataset.listDatasetColumns('t1', controller.signal)
    expect(call()[1].signal).toBe(controller.signal)
  })
})

/** 验证台账数据行的增删改查接口契约。 */
describe('数据行的读写', () => {
  /** 验证数据行列表请求透传取消信号。 */
  it('记录读取把取消信号传给 HTTP 客户端', async () => {
    const controller = new AbortController()
    await dataset.listDatasetRecords('t1', {}, controller.signal)
    expect(call()[1].signal).toBe(controller.signal)
  })

  /** 验证数据行列表使用游标分页参数而非页码。 */
  it('⚠ 列表走游标而不是页码：时序集合按页码翻会静默重复与漏行', async () => {
    await dataset.listDatasetRecords('t1', { limit: 50, after: 'cursor-1' })
    const [path, options] = call()
    expect(path).toBe('/dataset-tables/t1/records')
    expect(options.query).toEqual({ limit: 50, after: 'cursor-1' })
    expect(options.query).not.toHaveProperty('page')
  })

  /** 验证录入数据行使用 POST 并携带幂等键。 */
  it('录入走 POST，带幂等键——网络抖动引发的重试不该多出一行', async () => {
    await dataset.createDatasetRecord(
      't1',
      { ts: '2026-02-02T03:04:00.000Z', values: { inflow: 12 } },
      'key-1',
    )
    const [path, options] = call()
    expect(path).toBe('/dataset-tables/t1/records')
    expect(options.method).toBe('POST')
    expect(options.headers).toEqual({ 'Idempotency-Key': 'key-1' })
  })

  /** 验证编辑数据行时查询参数携带原时间戳定位。 */
  it('⚠ 编辑带 `?ts=` 分区键，且它是**改之前**那一刻', async () => {
    await dataset.updateDatasetRecord(ROW, {
      ts: '2026-03-03T03:04:00.000Z',
      values: {},
    })
    const [path, options] = call()
    expect(path).toBe('/dataset-tables/t1/records/r9')
    expect(options.method).toBe('PATCH')
    expect(options.query).toEqual({ ts: '2026-02-02T03:04:00.000Z' })
  })

  /** 验证删除数据行使用带响应数据的请求入口。 */
  it('⚠ 删行走 requestData：这条不是 204，回执里带着下游过期这件事', async () => {
    await dataset.deleteDatasetRecord(ROW)
    const [path, options] = call()
    expect(path).toBe('/dataset-tables/t1/records/r9')
    expect(options.method).toBe('DELETE')
    expect(options.query).toEqual({ ts: '2026-02-02T03:04:00.000Z' })
    expect(client.requestData).toHaveBeenCalled()
  })

  /** 验证提供精确时间戳时使用精确定位参数。 */
  it.each([
    (row: dataset.DatasetRowRef) =>
      dataset.updateDatasetRecord(row, { values: {} }),
    (row: dataset.DatasetRowRef) => dataset.deleteDatasetRecord(row),
    (row: dataset.DatasetRowRef) => dataset.clearDatasetRecordOverrides(row),
  ])('存在精确时刻时用 locator_ts 定位', async (send) => {
    const locatorTs = '2026-02-02T03:04:00.000456Z'
    await send({ ...ROW, locatorTs })
    expect(call()[1].query).toEqual({ locator_ts: locatorTs })
  })
})

/** 验证人工修正撤销与重算接口契约。 */
describe('人工修正', () => {
  /** 验证撤销单列修正携带列标识与分区时间戳。 */
  it('撤销单格点名列标识，并带上分区键', async () => {
    await dataset.clearDatasetRecordOverrides(ROW, ['kwh'])
    const [path, options] = call()
    expect(path).toBe('/dataset-tables/t1/records/r9/overrides')
    expect(options.method).toBe('DELETE')
    expect(options.body).toEqual({ keys: ['kwh'] })
    expect(options.query).toEqual({ ts: '2026-02-02T03:04:00.000Z' })
  })

  /** 验证未指定列标识时提交整行撤销请求。 */
  it('不点名就是整行全撤', async () => {
    await dataset.clearDatasetRecordOverrides(ROW)
    expect(call()[1].body).toEqual({ keys: null })
  })

  /** 验证按时间范围批量撤销使用 POST 动作端点。 */
  it('批量撤销是动作端点，故只能是 POST', async () => {
    await dataset.clearDatasetOverridesInRange('t1', {
      column_keys: ['kwh'],
      since: '2026-03-01T00:00:00.000Z',
    })
    const [path, options] = call()
    expect(path).toBe('/dataset-tables/t1/overrides:clear')
    expect(options.method).toBe('POST')
    expect(options.body).toEqual({
      column_keys: ['kwh'],
      since: '2026-03-01T00:00:00.000Z',
      until: undefined,
    })
  })

  /** 验证发起重算调用动作端点并携带幂等键。 */
  it('起重算是动作端点，缺省即整表，且带幂等键', async () => {
    await dataset.startDatasetRecompute('t1')
    const [path, options] = call()
    expect(path).toBe('/dataset-tables/t1:recompute')
    expect(options.method).toBe('POST')
    expect(options.body).toEqual({})
    expect(options.headers).toHaveProperty('Idempotency-Key')
  })

  /** 验证查询重算进度使用子资源 GET 请求并透传取消信号。 */
  it('查重算进度是子资源 GET，不是动作端点', async () => {
    const controller = new AbortController()
    await dataset.getDatasetRecompute('t1', controller.signal)
    const [path, options] = call()
    expect(path).toBe('/dataset-tables/t1/recompute')
    expect(options.method).toBeUndefined()
    expect(options.signal).toBe(controller.signal)
  })
})

/** 验证台账序列查询接口契约。 */
describe('取序列', () => {
  /** 验证多列查询参数以重复键名传递而非逗号拼接。 */
  it('⚠ 多个列是**重复**查询参数，不是逗号拼成一个', async () => {
    await dataset.getDatasetSeries('t1', ['kwh', 'water'])
    const [path] = call()
    expect(path).toBe('/dataset-tables/t1/series?keys=kwh&keys=water')
    expect(path).not.toContain(',')
  })

  /** 验证序列查询对起止时间参数进行编码传递。 */
  it('时间范围两端都进查询串', async () => {
    await dataset.getDatasetSeries('t1', ['kwh'], {
      since: '2026-08-01T00:00:00.000Z',
      until: '2026-08-02T00:00:00.000Z',
    })
    const [path] = call()
    expect(path).toContain('since=2026-08-01T00%3A00%3A00.000Z')
    expect(path).toContain('until=2026-08-02T00%3A00%3A00.000Z')
  })

  /** 验证未指定时间范围时省略起止查询参数。 */
  it('不给范围时不塞空的 since / until', async () => {
    await dataset.getDatasetSeries('t1', ['kwh'])
    expect(call()[0]).not.toContain('since')
  })

  /** 验证序列查询使用默认 GET 方法。 */
  it('取序列是**子资源**不是动作端点，故是 GET', async () => {
    await dataset.getDatasetSeries('t1', ['kwh'])
    expect(call()[1].method).toBeUndefined()
  })
})
