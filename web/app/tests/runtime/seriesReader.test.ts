/** @fileoverview 时序槽取数的来源分派与台账单条查询契约测试。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BindingDetail, SeriesOutcome } from '@dt/contracts'

import type { SeriesFetchOutcome } from '@/api/pointSeries'
import { isDataSourceError } from '@/runtime/dataSourceError'

vi.mock('@/api/pointSeries', () => ({ readPointSeries: vi.fn() }))
vi.mock('@/api/datasetSeries', () => ({ readDatasetSeries: vi.fn() }))

const { readPointSeries } = await import('@/api/pointSeries')
const { readDatasetSeries } = await import('@/api/datasetSeries')
const { fetchDatasetSeries, readDashboardSeries } =
  await import('@/runtime/seriesReader')

// 点位归档取数说明
const ARCHIVE: BindingDetail = {
  nodeKey: 's-1:温度',
  range: { lastWindow: '1h' },
}

// 台账列取数说明
const DATASET: BindingDetail = {
  datasetKey: 'ds:能耗:电量',
  range: { lastWindow: '7d' },
}

// 缺失来源身份的异常取数说明
const BROKEN = { range: { lastWindow: '1h' } } as unknown as BindingDetail

/**
 * 构造成功的时序读取结果。
 * @param points 时序数据点列表
 * @param isTruncated 时间窗口内是否存在被截断的数据
 */
function ok(
  points: readonly { t: number; v: unknown }[],
  isTruncated = false,
): SeriesFetchOutcome {
  return { state: 'ok', points, isTruncated, isStale: false }
}

/**
 * 将条目数组转为字段键到读取结果的映射表。
 * @param entries 字段键与读取结果的二元组列表
 */
function table(
  entries: readonly [string, SeriesFetchOutcome][],
): ReadonlyMap<string, SeriesFetchOutcome> {
  return new Map(entries)
}

const EMPTY: ReadonlyMap<string, SeriesFetchOutcome> = new Map() // 空读取结果映射表

beforeEach(() => {
  vi.mocked(readPointSeries).mockReset()
  vi.mocked(readDatasetSeries).mockReset()
  vi.mocked(readPointSeries).mockResolvedValue(EMPTY)
  vi.mocked(readDatasetSeries).mockResolvedValue(EMPTY)
})

/** 验证批量时序读取按来源字段分派。 */
describe('来源分派', () => {
  /** 验证包含点位身份的项分派至点位时序接口。 */
  it('带点位身份的走点位那条批量聚合', async () => {
    vi.mocked(readPointSeries).mockResolvedValue(
      table([['seriesValues[0].series', ok([{ t: 1, v: 2 }])]]),
    )
    const signal = new AbortController().signal

    const found = await readDashboardSeries(
      [{ fieldKey: 'seriesValues[0].series', detail: ARCHIVE }],
      signal,
    )

    expect(readPointSeries).toHaveBeenCalledWith(
      [{ fieldKey: 'seriesValues[0].series', detail: ARCHIVE }],
      signal,
    )
    expect(readDatasetSeries).not.toHaveBeenCalled()
    expect(found.get('seriesValues[0].series')).toEqual(ok([{ t: 1, v: 2 }]))
  })

  /** 验证包含台账列身份的项分派至台账时序接口。 */
  it('带台账列身份的走台账那条 :series', async () => {
    vi.mocked(readDatasetSeries).mockResolvedValue(
      table([['dayValues[0].series', ok([{ t: 9, v: 8 }])]]),
    )
    const signal = new AbortController().signal

    const found = await readDashboardSeries(
      [{ fieldKey: 'dayValues[0].series', detail: DATASET }],
      signal,
    )

    expect(readDatasetSeries).toHaveBeenCalledWith(
      [{ fieldKey: 'dayValues[0].series', detail: DATASET }],
      signal,
    )
    expect(readPointSeries).not.toHaveBeenCalled()
    expect(found.get('dayValues[0].series')).toEqual(ok([{ t: 9, v: 8 }]))
  })

  /** 验证混合来源批量请求分别分派并合并结果。 */
  it('两支混在一批里各发各的，结论并成一张表', async () => {
    vi.mocked(readPointSeries).mockResolvedValue(
      table([['a', ok([{ t: 1, v: 1 }])]]),
    )
    vi.mocked(readDatasetSeries).mockResolvedValue(
      table([['b', ok([{ t: 2, v: 2 }])]]),
    )

    const found = await readDashboardSeries(
      [
        { fieldKey: 'a', detail: ARCHIVE },
        { fieldKey: 'b', detail: DATASET },
      ],
      new AbortController().signal,
    )

    expect(vi.mocked(readPointSeries).mock.calls[0]?.[0]).toEqual([
      { fieldKey: 'a', detail: ARCHIVE },
    ])
    expect(vi.mocked(readDatasetSeries).mock.calls[0]?.[0]).toEqual([
      { fieldKey: 'b', detail: DATASET },
    ])
    expect([...found.keys()].sort()).toEqual(['a', 'b'])
  })

  /** 验证缺少来源身份的项直接返回错误且不发起请求。 */
  it('两支都认不出的当场落 error，且一次请求都不发', async () => {
    const found = await readDashboardSeries(
      [{ fieldKey: 'x', detail: BROKEN }],
      new AbortController().signal,
    )

    const outcome: SeriesOutcome | undefined = found.get('x')
    expect(outcome?.state).toBe('error')
    expect(outcome).toMatchObject({
      message: expect.stringContaining('无法确定数据来源'),
    })
    expect(readPointSeries).not.toHaveBeenCalled()
    expect(readDatasetSeries).not.toHaveBeenCalled()
  })

  /** 验证来源字段存在但非字符串的项同样返回错误且不发请求。 */
  it('身份字段在而值不是串的，同样认不出', async () => {
    const blank = {
      nodeKey: null,
      datasetKey: null,
      range: {},
    } as unknown as BindingDetail

    const found = await readDashboardSeries(
      [{ fieldKey: 'x', detail: blank }],
      new AbortController().signal,
    )

    expect(found.get('x')?.state).toBe('error')
    expect(readPointSeries).not.toHaveBeenCalled()
    expect(readDatasetSeries).not.toHaveBeenCalled()
  })

  /** 验证空批次不发起任何时序查询请求。 */
  it('一批全空时两支都不问', async () => {
    const found = await readDashboardSeries([], new AbortController().signal)

    expect(found.size).toBe(0)
    expect(readPointSeries).not.toHaveBeenCalled()
    expect(readDatasetSeries).not.toHaveBeenCalled()
  })
})

/** 验证台账单条时序查询适配器的结果映射与错误处理。 */
describe('台账 provider 的单条口', () => {
  /** 验证单条查询转换为批量调用并正确映射返回数据。 */
  it('折成一批一条，取到了就翻成历史读侧的结果', async () => {
    vi.mocked(readDatasetSeries).mockResolvedValue(
      table([['one', ok([{ t: 3, v: 4 }], true)]]),
    )

    const found = await fetchDatasetSeries({
      nodeKey: 'ds:能耗:电量',
      range: { lastWindow: '1d' },
    })

    expect(vi.mocked(readDatasetSeries).mock.calls[0]?.[0]).toEqual([
      {
        fieldKey: 'one',
        detail: { datasetKey: 'ds:能耗:电量', range: { lastWindow: '1d' } },
      },
    ])
    expect(found).toEqual({
      points: [{ t: 3, v: 4 }],
      isTruncated: true,
      isStale: false,
    })
  })

  /** 验证查询失败时抛出包含原始错误原因的数据源异常。 */
  it('取不到就抛，且把原因原样带上', async () => {
    vi.mocked(readDatasetSeries).mockResolvedValue(
      table([['one', { state: 'error', message: '找不到台账编码 能耗' }]]),
    )

    const failure = await fetchDatasetSeries({
      nodeKey: 'ds:能耗:电量',
      range: {},
    }).catch((caught: unknown) => caught)

    expect(isDataSourceError(failure)).toBe(true)
    expect(String(failure)).toContain('找不到台账编码 能耗')
  })

  /** 验证批量响应缺失目标条目时抛出数据源异常。 */
  it('这一批压根没回这一条也算取不到', async () => {
    vi.mocked(readDatasetSeries).mockResolvedValue(EMPTY)

    const failure = await fetchDatasetSeries({
      nodeKey: 'ds:能耗:电量',
      range: {},
    }).catch((caught: unknown) => caught)

    expect(isDataSourceError(failure)).toBe(true)
    expect(String(failure)).toContain('未返回该项数据')
  })
})

/** 验证同微任务内的跨组件时序读取合并与取消隔离。 */
describe('同微任务合并去重', () => {
  /** 验证多个并发调用合并为单次底层请求并按调用方精确拆分结果。 */
  it('同一微任务内的多组件请求合并为单次批量请求，同名字段互不串值', async () => {
    vi.mocked(readPointSeries).mockImplementation((requests) =>
      Promise.resolve(
        new Map(
          requests.map((request, index) => [
            request.fieldKey,
            ok([{ t: index + 1, v: index + 10 }]),
          ]),
        ),
      ),
    )
    vi.mocked(readDatasetSeries).mockImplementation((requests) =>
      Promise.resolve(
        new Map(
          requests.map((request) => [request.fieldKey, ok([{ t: 9, v: 99 }])]),
        ),
      ),
    )
    const first = readDashboardSeries(
      [{ fieldKey: 'seriesValues[0].series', detail: ARCHIVE }],
      new AbortController().signal,
    )
    const second = readDashboardSeries(
      [
        { fieldKey: 'seriesValues[0].series', detail: ARCHIVE },
        { fieldKey: 'dayValues[0].series', detail: DATASET },
      ],
      new AbortController().signal,
    )
    const [firstResult, secondResult] = await Promise.all([first, second])

    expect(readPointSeries).toHaveBeenCalledTimes(1)
    expect(readDatasetSeries).toHaveBeenCalledTimes(1)
    expect(firstResult.get('seriesValues[0].series')).toEqual(
      ok([{ t: 1, v: 10 }]),
    )
    expect(secondResult.get('seriesValues[0].series')).toEqual(
      ok([{ t: 2, v: 11 }]),
    )
    expect(secondResult.get('dayValues[0].series')).toEqual(
      ok([{ t: 9, v: 99 }]),
    )
  })

  /** 验证单方取消只拒绝该调用，全部取消时才中止底层共享请求。 */
  it('单个调用取消不拖垮同伴，全部取消才中止底层共享请求', async () => {
    let sharedSignal: AbortSignal | undefined
    const pending: {
      finish:
        ((value: ReadonlyMap<string, SeriesFetchOutcome>) => void) | undefined
    } = { finish: undefined }
    vi.mocked(readPointSeries).mockImplementation((_requests, signal) => {
      sharedSignal = signal
      return new Promise((resolve) => {
        pending.finish = resolve
      })
    })
    const firstController = new AbortController()
    const secondController = new AbortController()
    const first = readDashboardSeries(
      [{ fieldKey: 'a', detail: ARCHIVE }],
      firstController.signal,
    )
    const second = readDashboardSeries(
      [{ fieldKey: 'b', detail: ARCHIVE }],
      secondController.signal,
    )
    await Promise.resolve()
    firstController.abort(new Error('首个组件卸载'))
    await expect(first).rejects.toThrow('首个组件卸载')
    expect(sharedSignal?.aborted).toBe(false)

    const mergedRequests = vi.mocked(readPointSeries).mock.calls[0]?.[0] ?? []
    const secondKey = mergedRequests[1]?.fieldKey ?? ''
    pending.finish?.(table([[secondKey, ok([{ t: 5, v: 6 }])]]))
    expect((await second).get('b')).toEqual(ok([{ t: 5, v: 6 }]))

    const thirdController = new AbortController()
    const fourthController = new AbortController()
    let allAbortedSignal: AbortSignal | undefined
    vi.mocked(readPointSeries).mockImplementationOnce((_requests, signal) => {
      allAbortedSignal = signal
      return new Promise(() => undefined)
    })
    const third = readDashboardSeries(
      [{ fieldKey: 'c', detail: ARCHIVE }],
      thirdController.signal,
    )
    const fourth = readDashboardSeries(
      [{ fieldKey: 'd', detail: ARCHIVE }],
      fourthController.signal,
    )
    await Promise.resolve()
    thirdController.abort()
    fourthController.abort()
    await expect(third).rejects.toBeDefined()
    await expect(fourth).rejects.toBeDefined()
    expect(allAbortedSignal?.aborted).toBe(true)
  })
})
