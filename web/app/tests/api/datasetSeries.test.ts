/**
 * @fileoverview 锁住台账序列批量取数：同表同窗的多列并成一次 `:series`、台账那套
 * 线形逐点转成 `HistoryPoint`、触顶砍的是更早那一头。
 * ⚠ 台账编码解不出表时必须诚实报错：清单装不下一页与「没有这张表」是两回事，
 * 说成后者等于把翻页没翻到栽给用户的配置。
 * ⚠ 缓存住的清单会旧：解不出的编码要先作废重取一次再判，否则同一次会话里新建的
 * 台账在绑点面板里挑得到、在图上却一直报解不出。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatasetSeries, DatasetTableSummary, Page } from '@dt/contracts'

import { BizError } from '@/api/client'
import * as dataset from '@/api/dataset'
import {
  __resetDatasetTables,
  readDatasetSeries,
  type DatasetSeriesRequest,
} from '@/api/datasetSeries'

const NOW = Date.parse('2026-08-14T12:00:00Z')

let seriesMock: ReturnType<typeof vi.fn<typeof dataset.getDatasetSeries>>
let tablesMock: ReturnType<typeof vi.fn<typeof dataset.listDatasetTables>>

function table(code: string, id: string): DatasetTableSummary {
  return {
    id,
    code,
    name: `${code} 台账`,
    description: null,
    collect_mode: 'aggregate',
    collect_interval_ms: 60_000,
    retention_days: null,
    last_collected_ts: null,
    is_enabled: true,
    column_count: 3,
    created_at: '2026-08-01T00:00:00Z',
    updated_at: '2026-08-01T00:00:00Z',
  }
}

function tablePage(
  items: DatasetTableSummary[],
  total = items.length,
): Page<DatasetTableSummary> {
  return { items, page: 1, size: 200, total }
}

function series(
  columns: Record<string, { ts: string; value: unknown }[]>,
  isTruncated = false,
): DatasetSeries {
  return { series: columns, is_truncated: isTruncated, limit: 20_000 }
}

function request(
  fieldKey: string,
  datasetKey: string,
  range: DatasetSeriesRequest['detail']['range'] = { lastWindow: '1h' },
): DatasetSeriesRequest {
  return { fieldKey, detail: { datasetKey, range } }
}

beforeEach(() => {
  __resetDatasetTables()
  tablesMock = vi
    .fn<typeof dataset.listDatasetTables>()
    .mockResolvedValue(tablePage([table('energy', 't-1')]))
  seriesMock = vi
    .fn<typeof dataset.getDatasetSeries>()
    .mockResolvedValue(series({}))
  vi.spyOn(dataset, 'listDatasetTables').mockImplementation(tablesMock)
  vi.spyOn(dataset, 'getDatasetSeries').mockImplementation(seriesMock)
})

afterEach(() => {
  vi.restoreAllMocks()
  __resetDatasetTables()
})

describe('批量合并', () => {
  it('自然日台账按绑定时区把 today 落成服务端可读的 UTC 边界', async () => {
    await readDatasetSeries(
      [
        {
          fieldKey: 'daily',
          detail: {
            datasetKey: 'ds:energy:kwh',
            range: { lastWindow: 'today' },
            timezone: 'Asia/Shanghai',
          },
        },
      ],
      undefined,
      Date.parse('2026-10-23T16:15:00Z'),
    )
    expect(seriesMock).toHaveBeenCalledWith(
      't-1',
      ['kwh'],
      {
        since: '2026-10-23T16:00:00.000Z',
        until: '2026-10-23T16:15:00.000Z',
      },
      undefined,
    )
  })

  it('同一张表同一段窗口的 3 列并成一次请求', async () => {
    const found = await readDatasetSeries(
      [
        request('a', 'ds:energy:kwh'),
        request('b', 'ds:energy:cost'),
        request('c', 'ds:energy:rate'),
      ],
      undefined,
      NOW,
    )

    expect(seriesMock).toHaveBeenCalledTimes(1)
    expect(seriesMock.mock.calls[0]?.[0]).toBe('t-1')
    expect(seriesMock.mock.calls[0]?.[1]).toEqual(['kwh', 'cost', 'rate'])
    expect(found.size).toBe(3)
  })

  it('同一列被两个槽绑着只问一次，两个槽拿到同一条序列', async () => {
    seriesMock.mockResolvedValue(
      series({ kwh: [{ ts: '2026-08-14T11:10:00Z', value: 3 }] }),
    )

    const found = await readDatasetSeries(
      [request('a', 'ds:energy:kwh'), request('b', 'ds:energy:kwh')],
      undefined,
      NOW,
    )

    expect(seriesMock).toHaveBeenCalledTimes(1)
    expect(seriesMock.mock.calls[0]?.[1]).toEqual(['kwh'])
    const point = { t: Date.parse('2026-08-14T11:10:00Z'), v: 3 }
    expect(found.get('a')).toMatchObject({ state: 'ok', points: [point] })
    expect(found.get('b')).toMatchObject({ state: 'ok', points: [point] })
  })

  it('窗口不同的两列各问各的', async () => {
    await readDatasetSeries(
      [
        request('a', 'ds:energy:kwh'),
        request('b', 'ds:energy:cost', { lastWindow: '2h' }),
      ],
      undefined,
      NOW,
    )

    expect(seriesMock).toHaveBeenCalledTimes(2)
  })

  it('超过 50 列切成两次请求', async () => {
    const wanted = Array.from({ length: 60 }, (_, index) =>
      request(`s${index}`, `ds:energy:c${index}`),
    )

    await readDatasetSeries(wanted, undefined, NOW)

    expect(seriesMock).toHaveBeenCalledTimes(2)
    expect((seriesMock.mock.calls[0]?.[1] as string[]).length).toBe(50)
    expect((seriesMock.mock.calls[1]?.[1] as string[]).length).toBe(10)
  })

  it('台账清单只拉一次，之后的取数吃缓存', async () => {
    await readDatasetSeries([request('a', 'ds:energy:kwh')], undefined, NOW)
    await readDatasetSeries([request('b', 'ds:energy:cost')], undefined, NOW)

    expect(tablesMock).toHaveBeenCalledTimes(1)
  })

  it('取消信号原样递到台账目录与序列的每一次请求上', async () => {
    const controller = new AbortController()

    await readDatasetSeries(
      [request('a', 'ds:energy:kwh')],
      controller.signal,
      NOW,
    )

    expect(tablesMock.mock.calls[0]?.[1]).toBe(controller.signal)
    expect(seriesMock.mock.calls[0]?.[3]).toBe(controller.signal)
  })

  it('超过 200 张台账时全分页拉取目录并解析后续页的台账', async () => {
    const page1 = Array.from({ length: 200 }, (_, index) =>
      table(`tbl_${index}`, `id-${index}`),
    )
    const page2 = [table('energy', 'id-201')]
    tablesMock
      .mockResolvedValueOnce({ items: page1, page: 1, size: 200, total: 201 })
      .mockResolvedValueOnce({ items: page2, page: 2, size: 200, total: 201 })
    seriesMock.mockResolvedValue(
      series({ kwh: [{ ts: '2026-08-14T11:10:00Z', value: 9 }] }),
    )

    const found = await readDatasetSeries(
      [request('a', 'ds:energy:kwh')],
      undefined,
      NOW,
    )

    expect(tablesMock).toHaveBeenCalledTimes(2)
    expect(tablesMock).toHaveBeenNthCalledWith(
      1,
      { page: 1, size: 200 },
      undefined,
    )
    expect(tablesMock).toHaveBeenNthCalledWith(
      2,
      { page: 2, size: 200 },
      undefined,
    )
    expect(seriesMock.mock.calls[0]?.[0]).toBe('id-201')
    expect(found.get('a')).toMatchObject({ state: 'ok' })
  })

  it('目录缓存超过 TTL 后失效并重新拉取', async () => {
    await readDatasetSeries([request('a', 'ds:energy:kwh')], undefined, NOW)
    tablesMock.mockResolvedValueOnce(tablePage([table('energy', 't-2')]))

    await readDatasetSeries(
      [request('b', 'ds:energy:kwh')],
      undefined,
      NOW + 60_000,
    )

    expect(tablesMock).toHaveBeenCalledTimes(2)
    expect(seriesMock.mock.calls.at(-1)?.[0]).toBe('t-2')
  })

  it('删表重建改 ID 后查序列遇 404 时失效缓存并按新 ID 重试一次', async () => {
    await readDatasetSeries([request('a', 'ds:energy:kwh')], undefined, NOW)
    seriesMock
      .mockRejectedValueOnce(new BizError(40401, '台账不存在', 404, 'tr-1'))
      .mockResolvedValueOnce(
        series({ kwh: [{ ts: '2026-08-14T11:15:00Z', value: 7 }] }),
      )
    tablesMock.mockResolvedValueOnce(tablePage([table('energy', 't-new')]))

    const found = await readDatasetSeries(
      [request('b', 'ds:energy:kwh')],
      undefined,
      NOW + 1_000,
    )

    expect(tablesMock).toHaveBeenCalledTimes(2)
    expect(seriesMock).toHaveBeenCalledTimes(3)
    expect(seriesMock.mock.calls[1]?.[0]).toBe('t-1')
    expect(seriesMock.mock.calls[2]?.[0]).toBe('t-new')
    expect(found.get('b')).toMatchObject({
      state: 'ok',
      points: [{ t: Date.parse('2026-08-14T11:15:00Z'), v: 7 }],
    })
  })

  it('非法时间戳解析为 NaN 时被过滤，不污染时间序列', async () => {
    seriesMock.mockResolvedValue(
      series({
        kwh: [
          { ts: 'not-a-timestamp', value: 1 },
          { ts: '2026-08-14T11:10:00Z', value: 2 },
          { ts: '', value: 3 },
        ],
      }),
    )

    const found = await readDatasetSeries(
      [request('a', 'ds:energy:kwh')],
      undefined,
      NOW,
    )

    expect(found.get('a')).toMatchObject({
      state: 'ok',
      points: [{ t: Date.parse('2026-08-14T11:10:00Z'), v: 2 }],
    })
  })

  it('一条都拆不动时连台账清单都不拉', async () => {
    const found = await readDatasetSeries(
      [request('a', '乱写')],
      undefined,
      NOW,
    )

    expect(tablesMock).not.toHaveBeenCalled()
    expect(found.get('a')).toMatchObject({ state: 'error' })
  })
})

describe('线形转换', () => {
  it('ts 转成 UTC 毫秒、value 转成 v，窗口下发成两个 ISO 串', async () => {
    seriesMock.mockResolvedValue(
      series({
        kwh: [
          { ts: '2026-08-14T11:10:00Z', value: 1.5 },
          { ts: '2026-08-14T11:20:00Z', value: 2.5 },
        ],
      }),
    )

    const found = await readDatasetSeries(
      [request('a', 'ds:energy:kwh')],
      undefined,
      NOW,
    )

    expect(seriesMock.mock.calls[0]?.[2]).toEqual({
      since: '2026-08-14T11:00:00.000Z',
      until: '2026-08-14T12:00:00.000Z',
    })
    expect(found.get('a')).toMatchObject({
      state: 'ok',
      points: [
        { t: Date.parse('2026-08-14T11:10:00Z'), v: 1.5 },
        { t: Date.parse('2026-08-14T11:20:00Z'), v: 2.5 },
      ],
      isStale: false,
    })
  })

  it('⚠ limit 在这一支无处可放，显式丢掉而不是拼进查询', async () => {
    await readDatasetSeries(
      [request('a', 'ds:energy:kwh', { lastWindow: '1h', limit: 10 })],
      undefined,
      NOW,
    )

    expect(seriesMock.mock.calls[0]?.[2]).toEqual({
      since: '2026-08-14T11:00:00.000Z',
      until: '2026-08-14T12:00:00.000Z',
    })
  })

  it('触顶砍掉的是更早那一段', async () => {
    seriesMock.mockResolvedValue(series({ kwh: [] }, true))

    const found = await readDatasetSeries(
      [request('a', 'ds:energy:kwh')],
      undefined,
      NOW,
    )

    expect(found.get('a')).toMatchObject({
      isTruncated: true,
      truncatedSide: 'early',
    })
  })

  it('窗内 0 行是 ok 加空序列；回参里缺了这一列也一样', async () => {
    seriesMock.mockResolvedValue(series({ kwh: [] }))

    const found = await readDatasetSeries(
      [request('a', 'ds:energy:kwh'), request('b', 'ds:energy:cost')],
      undefined,
      NOW,
    )

    expect(found.get('a')).toEqual({
      state: 'ok',
      points: [],
      isTruncated: false,
      isStale: false,
    })
    expect(found.get('b')).toMatchObject({ state: 'ok', points: [] })
  })
})

describe('解不出表', () => {
  it('身份串不是 ds:编码:列 的写法时当场说破', async () => {
    const found = await readDatasetSeries(
      [request('a', 'energy:kwh')],
      undefined,
      NOW,
    )

    expect(found.get('a')).toEqual({
      state: 'error',
      message: expect.stringContaining('ds:台账编码:列标识'),
    })
  })

  it('⚠ 台账目录分页提前返回空页且条数不足 total 时报「台账列表未加载完整」', async () => {
    tablesMock
      .mockResolvedValueOnce({
        items: [table('other', 't-9')],
        page: 1,
        size: 100,
        total: 240,
      })
      .mockResolvedValueOnce({ items: [], page: 2, size: 100, total: 240 })

    const found = await readDatasetSeries(
      [request('a', 'ds:energy:kwh')],
      undefined,
      NOW,
    )

    expect(seriesMock).not.toHaveBeenCalled()
    expect(found.get('a')).toEqual({
      state: 'error',
      message: expect.stringContaining('台账列表未加载完整'),
    })
  })

  it('分页拉取台账目录期间外部信号中止时立即停止翻页并向上抛出取消', async () => {
    const controller = new AbortController()
    tablesMock.mockImplementationOnce(() => {
      controller.abort(new DOMException('已取消', 'AbortError'))
      return Promise.resolve({
        items: [table('other', 't-1')],
        page: 1,
        size: 1,
        total: 2,
      })
    })

    const caught = await readDatasetSeries(
      [request('a', 'ds:energy:kwh')],
      controller.signal,
      NOW,
    ).catch((error: unknown) => error)

    expect(caught).toBe(controller.signal.reason)
    expect(tablesMock).toHaveBeenCalledTimes(1)
    expect(seriesMock).not.toHaveBeenCalled()
  })

  it('删表后未重建时查序列遇 404 失效缓存并回报未找到该台账', async () => {
    await readDatasetSeries([request('a', 'ds:energy:kwh')], undefined, NOW)
    seriesMock.mockRejectedValueOnce(
      new BizError(40401, '台账不存在', 404, 'tr-1'),
    )
    tablesMock.mockResolvedValueOnce(tablePage([]))

    const found = await readDatasetSeries(
      [request('b', 'ds:energy:kwh')],
      undefined,
      NOW + 1_000,
    )

    expect(tablesMock).toHaveBeenCalledTimes(2)
    expect(seriesMock).toHaveBeenCalledTimes(2)
    expect(found.get('b')).toEqual({
      state: 'error',
      message: '未找到编码为 energy 的台账，无法解析绑定。',
    })
  })

  it('404 重查目录后 ID 未变化或重试再次失败时不再循环重试', async () => {
    await readDatasetSeries([request('a', 'ds:energy:kwh')], undefined, NOW)
    seriesMock.mockRejectedValueOnce(
      new BizError(40401, '序列接口 404', 404, 'tr-1'),
    )
    tablesMock.mockResolvedValueOnce(tablePage([table('energy', 't-1')]))

    const sameId = await readDatasetSeries(
      [request('b', 'ds:energy:kwh')],
      undefined,
      NOW + 1_000,
    )
    expect(seriesMock).toHaveBeenCalledTimes(2)
    expect(sameId.get('b')).toEqual({ state: 'error', message: '序列接口 404' })

    seriesMock
      .mockRejectedValueOnce(new BizError(40401, '旧 ID 404', 404, 'tr-2'))
      .mockRejectedValueOnce(new BizError(40401, '新 ID 仍 404', 404, 'tr-3'))
    tablesMock.mockResolvedValueOnce(tablePage([table('energy', 't-2')]))

    const retryFailed = await readDatasetSeries(
      [request('c', 'ds:energy:kwh')],
      undefined,
      NOW + 2_000,
    )
    expect(seriesMock).toHaveBeenCalledTimes(4)
    expect(retryFailed.get('c')).toEqual({
      state: 'error',
      message: '新 ID 仍 404',
    })
  })

  it('非 404 错误（如 500）不失效目录缓存也不重试', async () => {
    await readDatasetSeries([request('a', 'ds:energy:kwh')], undefined, NOW)
    seriesMock.mockRejectedValueOnce(
      new BizError(50001, '服务繁忙', 500, 'tr-500'),
    )

    const found = await readDatasetSeries(
      [request('b', 'ds:energy:kwh')],
      undefined,
      NOW + 1_000,
    )

    expect(tablesMock).toHaveBeenCalledTimes(1)
    expect(seriesMock).toHaveBeenCalledTimes(2)
    expect(found.get('b')).toEqual({ state: 'error', message: '服务繁忙' })
  })

  it('⚠ 清单里没有这个编码时不预设原因：可能编码写错、可能没权限，不是必然被删了', async () => {
    const found = await readDatasetSeries(
      [request('a', 'ds:missing:kwh'), request('b', 'ds:energy:kwh')],
      undefined,
      NOW,
    )

    // 这一拍的清单本来就是刚拉的，不必再重取一次
    expect(tablesMock).toHaveBeenCalledTimes(1)
    expect(found.get('a')).toEqual({
      state: 'error',
      message: '未找到编码为 missing 的台账，无法解析绑定。',
    })
    expect(found.get('b')).toMatchObject({ state: 'ok' })
  })

  it('⚠ 解不出的编码先作废缓存重取一次：同一次会话里新建的台账当场解得出', async () => {
    await readDatasetSeries([request('a', 'ds:energy:kwh')], undefined, NOW)
    tablesMock.mockResolvedValue(
      tablePage([table('energy', 't-1'), table('fresh', 't-2')]),
    )

    const found = await readDatasetSeries(
      [request('b', 'ds:fresh:kwh')],
      undefined,
      NOW,
    )

    expect(tablesMock).toHaveBeenCalledTimes(2)
    expect(seriesMock.mock.calls.at(-1)?.[0]).toBe('t-2')
    expect(found.get('b')).toMatchObject({ state: 'ok' })
  })

  it('重取过还是没有才报解不出，且只重取一次', async () => {
    await readDatasetSeries([request('a', 'ds:energy:kwh')], undefined, NOW)

    const found = await readDatasetSeries(
      [request('b', 'ds:missing:kwh')],
      undefined,
      NOW,
    )

    expect(tablesMock).toHaveBeenCalledTimes(2)
    expect(found.get('b')).toMatchObject({ state: 'error' })
  })

  it('重取失败不改判：解得出的那几条照常出数', async () => {
    await readDatasetSeries([request('a', 'ds:energy:kwh')], undefined, NOW)
    tablesMock.mockRejectedValue(new Error('清单挂了'))

    const found = await readDatasetSeries(
      [request('b', 'ds:missing:kwh'), request('c', 'ds:energy:kwh')],
      undefined,
      NOW,
    )

    expect(found.get('b')).toMatchObject({ state: 'error' })
    expect(found.get('c')).toMatchObject({ state: 'ok' })
  })

  it('清单取不到不缓存：抖一次之后下一拍还能解出来', async () => {
    tablesMock.mockRejectedValueOnce(new Error('清单挂了'))

    const first = await readDatasetSeries(
      [request('a', 'ds:energy:kwh')],
      undefined,
      NOW,
    )
    const second = await readDatasetSeries(
      [request('b', 'ds:energy:kwh')],
      undefined,
      NOW,
    )

    expect(first.get('a')).toEqual({ state: 'error', message: '清单挂了' })
    expect(second.get('b')).toMatchObject({ state: 'ok' })
    expect(tablesMock).toHaveBeenCalledTimes(2)
  })

  it('认不出的相对窗落 invalid-query，不是静默回落一小时', async () => {
    const found = await readDatasetSeries(
      [request('a', 'ds:energy:kwh', { lastWindow: '30min' })],
      undefined,
      NOW,
    )

    expect(seriesMock).not.toHaveBeenCalled()
    expect(found.get('a')).toEqual({
      state: 'error',
      message: expect.stringContaining('30min'),
    })
  })
})

describe('取数失败', () => {
  it('一组取不到不拖垮另一组', async () => {
    seriesMock
      .mockRejectedValueOnce(new Error('后端挂了'))
      .mockResolvedValueOnce(series({ cost: [] }))

    const found = await readDatasetSeries(
      [
        request('a', 'ds:energy:kwh'),
        request('b', 'ds:energy:cost', { lastWindow: '2h' }),
      ],
      undefined,
      NOW,
    )

    expect(found.get('a')).toEqual({ state: 'error', message: '后端挂了' })
    expect(found.get('b')).toMatchObject({ state: 'ok' })
  })

  it('不是 Error 的东西也说得出一句话', async () => {
    seriesMock.mockRejectedValue('说不清')

    const found = await readDatasetSeries(
      [request('a', 'ds:energy:kwh')],
      undefined,
      NOW,
    )

    expect(found.get('a')).toEqual({ state: 'error', message: '说不清' })
  })
})
