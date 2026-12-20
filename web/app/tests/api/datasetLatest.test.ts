/** @fileoverview 最新台账读取的合并、分页、空值与故障隔离契约。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as client from '@/api/client'
import { canRetainDatasetLatest, readDatasetLatest } from '@/api/datasetLatest'

// 示例台账元数据
const TABLE = {
  id: 't1',
  code: 'demo_heat_recovery',
  collect_mode: 'aggregate',
  collect_interval_ms: 300000,
}
const TS = '2026-10-23T03:00:00Z' // 示例记录时间戳
let requestMock: ReturnType<typeof vi.fn<typeof client.requestData>>
const controller = new AbortController()

beforeEach(() => {
  requestMock = vi.fn<typeof client.requestData>().mockResolvedValueOnce({
    items: [TABLE],
    page: 1,
    size: 200,
    total: 1,
  })
  vi.spyOn(client, 'requestData').mockImplementation(requestMock)
})

afterEach(() => vi.restoreAllMocks())

/** 验证最新台账值读取的合并、分页与异常处理契约。 */
describe('最新值的业务口径', () => {
  /** 验证同表多列合并请求并保留零值与假值。 */
  it('同表多列只取一次 latest，原值与公式值合并，零与假不丢失', async () => {
    requestMock.mockResolvedValueOnce({
      ts: TS,
      values: { water: 0, state: false },
      computed: { heat: 5.8 },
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
    expect(requestMock).toHaveBeenCalledTimes(2)
  })

  /** 验证空表与稀疏行按列存在性区分空值与错误。 */
  it('空表校验列存在性；非空表稀疏缺键按已声明空值返回，不存在列明确报错', async () => {
    requestMock
      .mockResolvedValueOnce({ ts: null, values: {}, computed: {} })
      .mockResolvedValueOnce([{ key: 'heat' }])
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

    requestMock
      .mockResolvedValueOnce({
        items: [TABLE],
        page: 1,
        size: 200,
        total: 1,
      })
      .mockResolvedValueOnce({ ts: TS, values: {}, computed: {} })
      .mockResolvedValueOnce([{ key: 'manual_note' }])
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
  })

  /** 验证翻页查找台账并保留高精度数字字符串。 */
  it('翻页找到第二页台账，并保留精确数字字符串', async () => {
    requestMock
      .mockReset()
      .mockResolvedValueOnce({ items: [], page: 1, size: 1, total: 2 })
    requestMock.mockResolvedValueOnce({
      items: [TABLE],
      page: 2,
      size: 1,
      total: 2,
    })
    requestMock.mockResolvedValueOnce({
      ts: TS,
      values: { heat: '1234567890.123456789' },
      computed: {},
    })
    await expect(
      readDatasetLatest(['ds:demo_heat_recovery:heat'], controller.signal),
    ).rejects.toThrow('分页未返回完整结果')
    requestMock.mockReset().mockResolvedValueOnce({
      items: [{ ...TABLE, code: 'other' }],
      page: 1,
      size: 1,
      total: 2,
    })
    requestMock.mockResolvedValueOnce({
      items: [TABLE],
      page: 2,
      size: 1,
      total: 2,
    })
    requestMock.mockResolvedValueOnce({
      ts: TS,
      values: { heat: '1234567890.123456789' },
      computed: {},
    })
    const result = await readDatasetLatest(
      ['ds:demo_heat_recovery:heat'],
      controller.signal,
    )
    expect(result.get('ds:demo_heat_recovery:heat')?.slot).toMatchObject({
      state: 'ok',
      value: '1234567890.123456789',
    })
    expect(requestMock).toHaveBeenNthCalledWith(
      2,
      '/dataset-tables',
      expect.objectContaining({ query: { page: 2, size: 200 } }),
    )
  })

  /** 验证单表请求失败不影响其余台账结果。 */
  it('一张台账请求失败不会拖掉其它表', async () => {
    requestMock
      .mockReset()
      .mockResolvedValueOnce({
        items: [TABLE, { ...TABLE, id: 't2', code: 'other' }],
        page: 1,
        size: 200,
        total: 2,
      })
      .mockRejectedValueOnce(new Error('503'))
      .mockResolvedValueOnce({ ts: TS, values: { heat: 8 }, computed: {} })
    const result = await readDatasetLatest(
      ['ds:demo_heat_recovery:heat', 'ds:other:heat'],
      controller.signal,
    )
    expect(result.get('ds:demo_heat_recovery:heat')?.slot.state).toBe('error')
    expect(result.get('ds:other:heat')?.slot).toMatchObject({
      state: 'ok',
      value: 8,
    })
  })

  /** 验证缺失台账与非法标识均返回错误结果。 */
  it('不存在的表和畸形身份都明确报错', async () => {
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
