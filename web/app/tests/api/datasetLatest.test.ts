/** @fileoverview 最新台账批量读取的合并、拆批、空值与故障隔离契约。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as client from '@/api/client'
import { canRetainDatasetLatest, readDatasetLatest } from '@/api/datasetLatest'

const TS = '2026-10-23T03:00:00Z' // 示例记录时间戳
let requestMock: ReturnType<typeof vi.fn<typeof client.requestData>>
const controller = new AbortController()

/**
 * 构造单张台账的批量最新值条目。
 * @param overrides 需要覆盖的条目字段
 */
function batchItem(overrides: Record<string, unknown> = {}) {
  return {
    code: 'demo_heat_recovery',
    is_missing: false,
    ts: TS,
    values: {},
    computed: {},
    column_keys: ['water', 'state', 'heat'],
    collect_mode: 'aggregate',
    collect_interval_ms: 300000,
    is_enabled: true,
    ...overrides,
  }
}

beforeEach(() => {
  requestMock = vi.fn<typeof client.requestData>()
  vi.spyOn(client, 'requestData').mockImplementation(requestMock)
})

afterEach(() => vi.restoreAllMocks())

/** 验证最新台账值批量读取的合并、拆批与异常处理契约。 */
describe('最新值的业务口径', () => {
  /** 验证同表多列合并为单次批量请求并保留零值与假值。 */
  it('同表多列只发一次 batch-latest，原值与公式值合并，零与假不丢失', async () => {
    requestMock.mockResolvedValueOnce({
      items: [
        batchItem({
          values: { water: 0, state: false },
          computed: { heat: 5.8 },
        }),
      ],
    })
    const result = await readDatasetLatest(
      [
        'ds:demo_heat_recovery:water',
        'ds:demo_heat_recovery:state',
        'ds:demo_heat_recovery:heat',
      ],
      controller.signal,
    )
    expect([...result.values()].map((one) => one.slot)).toMatchObject([
      { state: 'ok', value: 0 },
      { state: 'ok', value: false },
      { state: 'ok', value: 5.8 },
    ])
    expect(result.get('ds:demo_heat_recovery:heat')?.staleAtMs).toBe(
      Date.parse(TS) + 660000,
    )
    expect(requestMock).toHaveBeenCalledTimes(1)
    expect(requestMock).toHaveBeenCalledWith(
      '/dataset-tables:batch-latest',
      expect.objectContaining({
        method: 'POST',
        body: { codes: ['demo_heat_recovery'] },
      }),
    )
  })

  /** 验证空表与稀疏行按已声明列区分空值与错误。 */
  it('空表校验列存在性；非空表稀疏缺键按已声明空值返回，不存在列明确报错', async () => {
    requestMock.mockResolvedValueOnce({
      items: [batchItem({ ts: null, column_keys: ['heat'] })],
    })
    const empty = await readDatasetLatest(
      ['ds:demo_heat_recovery:heat', 'ds:demo_heat_recovery:ghost'],
      controller.signal,
    )
    expect(empty.get('ds:demo_heat_recovery:heat')?.slot).toEqual({
      state: 'ok',
      value: null,
    })
    expect(empty.get('ds:demo_heat_recovery:ghost')?.slot).toEqual({
      state: 'error',
      message: '台账最新行缺少列：ghost',
    })

    requestMock.mockResolvedValueOnce({
      items: [batchItem({ ts: TS, column_keys: ['manual_note'] })],
    })
    const sparse = await readDatasetLatest(
      ['ds:demo_heat_recovery:manual_note', 'ds:demo_heat_recovery:heat'],
      controller.signal,
    )
    expect(sparse.get('ds:demo_heat_recovery:manual_note')?.slot).toEqual({
      state: 'ok',
      value: null,
      timestampMs: Date.parse(TS),
      dependsOnRealtime: false,
    })
    expect(sparse.get('ds:demo_heat_recovery:heat')?.slot).toEqual({
      state: 'error',
      message: '台账最新行缺少列：heat',
    })
    expect(requestMock).toHaveBeenCalledTimes(2)
  })

  /** 验证超过百表自动拆批并保留高精度数字字符串。 */
  it('超过单批上限自动拆批并发读取，并保留精确数字字符串', async () => {
    const keys = Array.from({ length: 101 }, (_, i) => `ds:table_${i}:heat`)
    requestMock.mockImplementation((_path, options) => {
      const codes = (options?.body as { codes: string[] }).codes
      return Promise.resolve({
        items: codes.map((code) =>
          batchItem({
            code,
            column_keys: ['heat'],
            values: { heat: '1234567890.123456789' },
          }),
        ),
      })
    })
    const result = await readDatasetLatest(keys, controller.signal)
    expect(requestMock).toHaveBeenCalledTimes(2)
    expect(result.get('ds:table_0:heat')?.slot).toMatchObject({
      state: 'ok',
      value: '1234567890.123456789',
    })
    expect(result.get('ds:table_100:heat')?.slot).toMatchObject({
      state: 'ok',
      value: '1234567890.123456789',
    })
  })

  /** 验证停用聚合台账的陈旧时刻为 0 而人工台账不计算陈旧时刻。 */
  it('停用聚合表标为立即过期，人工表不设陈旧时刻', async () => {
    requestMock.mockResolvedValueOnce({
      items: [
        batchItem({
          code: 'disabled_agg',
          is_enabled: false,
          values: { heat: 1 },
        }),
        batchItem({
          code: 'manual_tbl',
          collect_mode: 'manual',
          collect_interval_ms: null,
          values: { heat: 2 },
        }),
      ],
    })
    const result = await readDatasetLatest(
      ['ds:disabled_agg:heat', 'ds:manual_tbl:heat'],
      controller.signal,
    )
    expect(result.get('ds:disabled_agg:heat')?.staleAtMs).toBe(0)
    expect(result.get('ds:manual_tbl:heat')?.staleAtMs).toBeUndefined()
  })

  /** 验证单批失败不影响其他批次结果并正确记录保留标志。 */
  it('单批请求失败不会拖掉其他批次，并按异常类型设置保留标志', async () => {
    const keys = Array.from({ length: 101 }, (_, i) => `ds:table_${i}:heat`)
    requestMock
      .mockRejectedValueOnce(new client.BizError(50001, '503', 503, 't'))
      .mockResolvedValueOnce({
        items: [batchItem({ code: 'table_100', values: { heat: 8 } })],
      })
    const result = await readDatasetLatest(keys, controller.signal)
    expect(result.get('ds:table_0:heat')).toMatchObject({
      slot: { state: 'error' },
      canRetain: true,
    })
    expect(result.get('ds:table_100:heat')?.slot).toMatchObject({
      state: 'ok',
      value: 8,
    })
  })

  /** 验证缺失台账与非法标识均返回错误结果。 */
  it('不存在的表和畸形身份都明确报错', async () => {
    requestMock.mockResolvedValueOnce({
      items: [
        batchItem({
          code: 'missing',
          is_missing: true,
          ts: null,
          column_keys: [],
          collect_mode: null,
          collect_interval_ms: null,
          is_enabled: null,
        }),
      ],
    })
    const result = await readDatasetLatest(
      ['ds:missing:heat', 'broken'],
      controller.signal,
    )
    expect(result.get('ds:missing:heat')?.slot).toEqual({
      state: 'error',
      message: '台账不存在：missing',
    })
    expect(result.get('broken')?.slot.state).toBe('error')
    expect(requestMock).toHaveBeenCalledTimes(1)
  })

  /** 验证全部身份均非法时不发网络请求并逐条报错。 */
  it('全部绑定键均非法时不发起网络请求', async () => {
    const result = await readDatasetLatest(
      ['broken', 'ds:only'],
      controller.signal,
    )
    expect(result.get('broken')?.slot).toEqual({
      state: 'error',
      message: '台账列身份必须是 ds:台账编码:列标识',
    })
    expect(result.get('ds:only')?.slot.state).toBe('error')
    expect(requestMock).not.toHaveBeenCalled()
  })

  /** 验证最新行时间戳无法解析时返回格式错误。 */
  it('时间戳格式非法时返回明确错误', async () => {
    requestMock.mockResolvedValueOnce({
      items: [batchItem({ ts: 'not-a-timestamp', values: { heat: 1 } })],
    })
    const result = await readDatasetLatest(
      ['ds:demo_heat_recovery:heat'],
      controller.signal,
    )
    expect(result.get('ds:demo_heat_recovery:heat')?.slot).toEqual({
      state: 'error',
      message: '台账最新行的时间格式不正确',
    })
  })
})

/** 验证读取失败时保留陈旧值的判定规则。 */
describe('失败时能否保留陈旧值', () => {
  /** 验证限流与暂态故障允许保留陈旧值而业务拒绝不允许。 */
  it('限流与暂态故障保留，确定的业务拒绝不保留', () => {
    const rateLimited = new client.BizError(40002, '请求过于频繁', 429, 't')
    const outage = new client.BizError(50001, '下游不可用', 503, 't')
    const denied = new client.BizError(40301, '无权访问', 403, 't')
    expect(canRetainDatasetLatest(rateLimited)).toBe(true)
    expect(canRetainDatasetLatest(outage)).toBe(true)
    expect(canRetainDatasetLatest(denied)).toBe(false)
    expect(canRetainDatasetLatest(new client.TransportError(0, '断网'))).toBe(
      true,
    )
  })
})
