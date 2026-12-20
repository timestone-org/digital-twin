/**
 * @fileoverview 实时点位数据源 provider 的单元测试，验证订阅去重、幂等退订与历史查询行为。
 */
import type { HistoryResult, PointSample } from '@dt/contracts'
import { describe, expect, it, vi } from 'vitest'

import { createRealtimeProvider } from '../../src/realtime/provider'

const QUERY = { nodeKey: 'src-1:temp', range: { lastWindow: '1h' } } // 测试用历史查询参数
// 测试用点位采样值
const SAMPLE: PointSample = {
  state: 'ok',
  value: 21.5,
  timestampMs: 1_764_000_000_000,
  quality: 'good',
}

/** 验证实时点位 provider 的订阅、退订与历史查询行为。 */
describe('实时点位 provider', () => {
  /** 验证 provider 类型为 opcua。 */
  it('认 opcua 这一种来源', () => {
    const provider = createRealtimeProvider({
      subscribe: () => () => undefined,
    })

    expect(provider.kind).toBe('opcua')
  })

  /** 验证点位与回调正确转发给注入的订阅函数并透传采样值。 */
  it('把点位与回调交给注入的订阅函数，值原样透传', () => {
    const received: [string, PointSample][] = []
    const provider = createRealtimeProvider({
      subscribe: (nodeKeys, onValue) => {
        expect([...nodeKeys]).toEqual(['src-1:temp'])
        onValue('src-1:temp', SAMPLE)
        return () => undefined
      },
    })

    provider.subscribe(['src-1:temp'], (nodeKey, sample) => {
      received.push([nodeKey, sample])
    })

    expect(received).toEqual([['src-1:temp', SAMPLE]])
  })

  /** 验证重复点位键在订阅前完成去重。 */
  it('同一个点位绑到多个槽时只往下发一次', () => {
    const asked: string[][] = []
    const provider = createRealtimeProvider({
      subscribe: (nodeKeys) => {
        asked.push([...nodeKeys])
        return () => undefined
      },
    })

    provider.subscribe(['a', 'b', 'a'], () => undefined)

    expect(asked).toEqual([['a', 'b']])
  })

  /** 验证空点位列表不触发注入的订阅函数。 */
  it('一个点位都没有时不打扰注入的订阅函数', () => {
    const subscribe = vi.fn(() => () => undefined)
    const provider = createRealtimeProvider({ subscribe })

    const stop = provider.subscribe([], () => undefined)
    stop()

    expect(subscribe).not.toHaveBeenCalled()
  })

  /** 验证退订函数具备幂等性。 */
  it('退订调用两次也只退一次', () => {
    const stopUpstream = vi.fn()
    const provider = createRealtimeProvider({ subscribe: () => stopUpstream })

    const stop = provider.subscribe(['a'], () => undefined)
    stop()
    stop()

    expect(stopUpstream).toHaveBeenCalledTimes(1)
  })

  /** 验证未注入历史查询端口时拒绝读历史并返回 unsupported-history。 */
  it('没注入历史取数时读历史一律拒绝', async () => {
    const provider = createRealtimeProvider({
      subscribe: () => () => undefined,
    })

    await expect(provider.readHistory(QUERY)).rejects.toMatchObject({
      code: 'unsupported-history',
    })
  })

  /** 验证注入历史查询端口时原样透传结果。 */
  it('注入了历史取数时原样透传结果', async () => {
    const result: HistoryResult = {
      points: [{ t: 1, v: 2 }],
      isTruncated: false,
      isStale: false,
    }
    const provider = createRealtimeProvider({
      subscribe: () => () => undefined,
      readHistory: () => Promise.resolve(result),
    })

    await expect(provider.readHistory(QUERY)).resolves.toBe(result)
  })
})
