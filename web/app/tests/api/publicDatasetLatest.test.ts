/** @fileoverview 公开台账最新值接口映射与状态处理测试。 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import * as client from '@/api/client'
import {
  readPublicDatasetLatest,
  type PublicDatasetLatestItemWire,
} from '@/api/publicDatasetLatest'

const KEY = 'ds:demo_heat_recovery:排风设备运行状态' // 测试用台账列键
const TS = '2026-11-03T01:00:00Z' // 测试用时间戳
const signal = new AbortController().signal

/**
 * 构造公开台账最新值模拟响应项。
 * @param over 可选字段覆盖项
 */
function item(
  over: Partial<PublicDatasetLatestItemWire> = {},
): PublicDatasetLatestItemWire {
  return {
    dataset_key: KEY,
    status: 'ok',
    value: 0,
    ts: TS,
    stale_at: null,
    message: null,
    ...over,
  }
}

afterEach(() => vi.restoreAllMocks())

/** 公开台账最新值映射测试。 */
describe('公开台账最新值映射', () => {
  /** 验证请求仅访问票据对应的匿名端点且不传列查询参数。 */
  it('只调用票据内的匿名端点，不带列身份查询参数', async () => {
    const request = vi
      .spyOn(client, 'requestData')
      .mockResolvedValue({ items: [item()] })

    const result = await readPublicDatasetLatest('ticket', [KEY], signal)

    expect(request).toHaveBeenCalledExactlyOnceWith(
      '/public-dashboards/ticket/dataset-latest',
      {
        baseUrl: '/api/v1/platform',
        anonymous: true,
        signal,
      },
    )
    expect(result.get(KEY)?.slot).toEqual({
      state: 'ok',
      value: 0,
      timestampMs: Date.parse(TS),
      dependsOnRealtime: false,
    })
  })

  /** 验证布尔值、精确小数字符串与空值均保持原始类型。 */
  it.each([false, '1234567890.123456789', null])(
    '保留原始值%s而不强转为数值',
    async (value) => {
      vi.spyOn(client, 'requestData').mockResolvedValue({
        items: [item({ value, ts: value === null ? null : TS })],
      })

      const result = await readPublicDatasetLatest('ticket', [KEY], signal)

      expect(result.get(KEY)?.slot).toMatchObject({ state: 'ok', value })
    },
  )

  /** 验证保留零时间戳过期时刻并忽略未请求列。 */
  it('保留禁用台账的epoch过期时刻，忽略未请求列', async () => {
    vi.spyOn(client, 'requestData').mockResolvedValue({
      items: [
        item({ stale_at: '1970-01-01T00:00:00Z' }),
        item({ dataset_key: 'ds:other:private' }),
      ],
    })

    const result = await readPublicDatasetLatest('ticket', [KEY], signal)

    expect(result.get(KEY)?.staleAtMs).toBe(0)
    expect([...result.keys()]).toEqual([KEY])
  })

  /** 验证单列失败及缺失列均映射为错误状态。 */
  it('逐列失败与服务端未返回的列不会停留在旧值', async () => {
    vi.spyOn(client, 'requestData').mockResolvedValue({
      items: [
        item({ status: 'error', value: null, ts: null, message: '读数不可用' }),
      ],
    })

    const result = await readPublicDatasetLatest(
      'ticket',
      [KEY, 'ds:demo_heat_recovery:missing'],
      signal,
    )

    expect(result.get(KEY)).toEqual({
      slot: { state: 'error', message: '读数不可用' },
    })
    expect(result.get('ds:demo_heat_recovery:missing')?.slot.state).toBe(
      'error',
    )
  })

  /** 验证时间字段格式无效时映射为错误状态。 */
  it.each([{ ts: 'bad-date' }, { stale_at: 'bad-date' }])(
    '无效时刻明确失败：%j',
    async (over) => {
      vi.spyOn(client, 'requestData').mockResolvedValue({ items: [item(over)] })

      const result = await readPublicDatasetLatest('ticket', [KEY], signal)

      expect(result.get(KEY)?.slot).toEqual({
        state: 'error',
        message: '公开台账读数的时间格式不正确',
      })
    },
  )
})
