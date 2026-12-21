/** @fileoverview 帧分发：载荷校验、seq 乱序/缺口补偿、异步换票防重入与错误帧透传。 */
import { flushPromises } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import {
  createFrameDispatcher,
  dispatchFrame,
  type DispatchPorts,
} from '@/runtime/realtimeDispatch'
import { createTopicRegistry, type TopicHandler } from '@/runtime/topicRegistry'

/**
 * 构造用于测试帧分发的端口依赖与观测桩。
 * @param overrides 需要覆盖的端口配置
 */
function setup(overrides: Partial<DispatchPorts> = {}) {
  const topics = createTopicRegistry()
  const onError = vi.fn()
  const handler = Object.assign(vi.fn(), { onError }) as TopicHandler &
    ReturnType<typeof vi.fn>
  topics.add('t1', handler)
  const send = vi.fn()
  const requestSnapshot = vi.fn()
  const onAck = vi.fn()
  const onChannelError = vi.fn()
  let clock = 1_000
  const ports: DispatchPorts = {
    topics,
    send,
    token: () => 'tok-old',
    newRequestId: () => 'r1',
    requestSnapshot,
    onAck,
    onError: onChannelError,
    now: () => clock,
    ...overrides,
  }
  return {
    topics,
    handler,
    onError,
    send,
    requestSnapshot,
    onAck,
    onChannelError,
    ports,
    setClock: (ms: number) => {
      clock = ms
    },
  }
}

/**
 * 构造序列化的 data 帧字符串。
 * @param payload 帧载荷
 * @param seq 帧序号
 * @param topic 所属主题
 */
function dataFrame(payload: unknown, seq = 1, topic = 't1'): string {
  return JSON.stringify({
    type: 'data',
    topic,
    ts: '2026-11-09T00:00:00Z',
    seq,
    payload,
  })
}

/** 验证单帧分发函数的载荷校验行为。 */
describe('dispatchFrame', () => {
  /** 验证对象载荷被转发给对应主题订阅者。 */
  it('对象载荷交给订阅者', () => {
    const { handler, ports } = setup()
    dispatchFrame(dataFrame({ a: 1 }), ports)
    expect(handler).toHaveBeenCalledWith({ a: 1 })
  })

  /** 验证数组载荷不会被当作对象分发。 */
  it('数组载荷不当成对象分发', () => {
    const { handler, ports } = setup()
    dispatchFrame(dataFrame([1, 2]), ports)
    expect(handler).not.toHaveBeenCalled()
  })
})

/** 验证帧分发器的序号治理、换票合并与错误透传行为。 */
describe('createFrameDispatcher', () => {
  /** 验证序号基线建立、乱序重复丢弃与节流快照补偿。 */
  it('首帧建立基线，重复和倒退序号丢弃，缺口触发节流快照补偿', () => {
    const { handler, ports, requestSnapshot, setClock } = setup({
      snapshotThrottleMs: 5_000,
    })
    const dispatcher = createFrameDispatcher(ports)

    dispatcher.dispatch(dataFrame({ v: 10 }, 10))
    dispatcher.dispatch(dataFrame({ v: 11 }, 11))
    dispatcher.dispatch(dataFrame({ v: 9 }, 11))
    dispatcher.dispatch(dataFrame({ v: 8 }, 9))
    expect(handler.mock.calls).toEqual([[{ v: 10 }], [{ v: 11 }]])
    expect(requestSnapshot).not.toHaveBeenCalled()

    dispatcher.dispatch(dataFrame({ v: 14 }, 14))
    expect(handler).toHaveBeenLastCalledWith({ v: 14 })
    expect(requestSnapshot).toHaveBeenCalledTimes(1)
    expect(requestSnapshot).toHaveBeenCalledWith('t1')

    setClock(5_999)
    dispatcher.dispatch(dataFrame({ v: 18 }, 18))
    expect(requestSnapshot).toHaveBeenCalledTimes(1)

    setClock(6_000)
    dispatcher.dispatch(dataFrame({ v: 22 }, 22))
    expect(requestSnapshot).toHaveBeenCalledTimes(2)
  })

  /** 验证退订、撤回订阅或重置连接时清理序号基线。 */
  it('退订、服务端撤回或重置连接时清理序号基线', () => {
    const { handler, ports, topics } = setup()
    const dispatcher = createFrameDispatcher(ports)

    dispatcher.dispatch(dataFrame({ v: 1 }, 20))
    dispatcher.resetTopic('t1')
    dispatcher.dispatch(dataFrame({ v: 2 }, 3))
    expect(handler).toHaveBeenLastCalledWith({ v: 2 })

    dispatcher.dispatch(
      JSON.stringify({
        type: 'system',
        event: 'unsubscribed',
        topic: 't1',
        reason: 'permission_revoked',
      }),
    )
    topics.add('t1', handler)
    dispatcher.dispatch(dataFrame({ v: 3 }, 1))
    expect(handler).toHaveBeenLastCalledWith({ v: 3 })

    dispatcher.reset()
    dispatcher.dispatch(dataFrame({ v: 4 }, 1))
    expect(handler).toHaveBeenLastCalledWith({ v: 4 })
  })

  /** 验证没有订阅者的主题不会记录序号基线。 */
  it('无订阅者的主题不记录序号基线', () => {
    const { topics, ports } = setup()
    const dispatcher = createFrameDispatcher(ports)

    dispatcher.dispatch(dataFrame({ v: 1 }, 99, 't2'))
    const late = vi.fn()
    topics.add('t2', late)
    dispatcher.dispatch(dataFrame({ v: 2 }, 1, 't2'))
    expect(late).toHaveBeenCalledWith({ v: 2 })
  })

  /** 验证并发 reauth_required 合并为单次刷新并回发新令牌。 */
  it('登录态并发 reauth_required 合并为一次异步刷新并发送新鲜令牌', async () => {
    /** 占位回调，用于后续手动结算令牌刷新 Promise。 */
    let finish: (token: string | null) => void = () => undefined
    const refreshToken = vi.fn(
      () =>
        new Promise<string | null>((resolve) => {
          finish = resolve
        }),
    )
    const { send, ports } = setup({ refreshToken, isPublic: () => false })
    const dispatcher = createFrameDispatcher(ports)
    const reauthFrame = JSON.stringify({
      type: 'system',
      event: 'reauth_required',
    })

    dispatcher.dispatch(reauthFrame)
    dispatcher.dispatch(reauthFrame)
    expect(refreshToken).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()

    finish('tok-fresh')
    await flushPromises()
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith({
      action: 'reauth',
      token: 'tok-fresh',
      req_id: 'r1',
    })
  })

  /** 验证连接重置后忽略在途刷新结果且刷新异常不导致未捕获拒绝。 */
  it('换票在途时连接重置会丢弃迟到的刷新结果，刷新抛错也不产生未捕获异常', async () => {
    /** 占位回调，用于后续手动结算令牌刷新 Promise。 */
    let finish: (token: string | null) => void = () => undefined
    const refreshToken = vi
      .fn<() => Promise<string | null>>()
      .mockImplementationOnce(
        () =>
          new Promise<string | null>((resolve) => {
            finish = resolve
          }),
      )
      .mockRejectedValueOnce(new Error('network'))
    const { send, ports } = setup({ refreshToken, isPublic: () => false })
    const dispatcher = createFrameDispatcher(ports)
    const frame = JSON.stringify({ type: 'system', event: 'reauth_required' })

    dispatcher.dispatch(frame)
    dispatcher.reset()
    finish('tok-stale-connection')
    await flushPromises()
    expect(send).not.toHaveBeenCalled()

    dispatcher.dispatch(frame)
    await flushPromises()
    expect(send).not.toHaveBeenCalled()
  })

  /** 验证公开票据模式下收到 reauth_required 时直接复用原票据。 */
  it('公开票据模式收到 reauth_required 时直接复用原票据，不触发登录态刷新', () => {
    const refreshToken = vi.fn(() => Promise.resolve('should-not-use'))
    const { send, ports } = setup({
      token: () => 'pub-ticket',
      refreshToken,
      isPublic: () => true,
    })
    const dispatcher = createFrameDispatcher(ports)

    dispatcher.dispatch(
      JSON.stringify({ type: 'system', event: 'reauth_required' }),
    )

    expect(refreshToken).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledWith({
      action: 'reauth',
      token: 'pub-ticket',
      req_id: 'r1',
    })
  })

  /** 验证 ack 触发清理回调且 error 帧按请求标识透传。 */
  it('ack 帧触发清理回调，error 帧按 req_id 透传到主题与通道监听方', () => {
    const { onAck, onError, onChannelError, ports } = setup({
      topicOfRequest: (reqId) => (reqId === 'req-sub' ? 't1' : undefined),
    })
    const dispatcher = createFrameDispatcher(ports)

    dispatcher.dispatch(
      JSON.stringify({ type: 'ack', req_id: 'req-ok', action: 'subscribe' }),
    )
    expect(onAck).toHaveBeenCalledWith('req-ok')

    const topicError = {
      type: 'error',
      req_id: 'req-sub',
      code: 42005,
      message: '无权订阅',
    }
    dispatcher.dispatch(JSON.stringify(topicError))
    expect(onError).toHaveBeenCalledWith(topicError)
    expect(onChannelError).toHaveBeenCalledWith(topicError, 't1')

    const connError = { type: 'error', message: '坏 JSON' }
    dispatcher.dispatch(JSON.stringify(connError))
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onChannelError).toHaveBeenLastCalledWith(connError, undefined)
  })

  /** 验证定向直投多片快照共享同一序号时全部接收且不误触发缺口补偿。 */
  it('direct 定向多片快照同 seq 全部放行，不丢片也不误判缺口', () => {
    const { handler, ports, requestSnapshot } = setup()
    const dispatcher = createFrameDispatcher(ports)
    const direct = (payload: unknown, seq: number) =>
      JSON.stringify({
        type: 'data',
        topic: 't1',
        ts: '2026-11-09T00:00:00Z',
        seq,
        delivery: 'direct',
        payload,
      })

    dispatcher.dispatch(direct({ shard: 1 }, 10))
    dispatcher.dispatch(direct({ shard: 2 }, 10))
    dispatcher.dispatch(dataFrame({ delta: 3 }, 11))

    expect(handler.mock.calls).toEqual([
      [{ shard: 1 }],
      [{ shard: 2 }],
      [{ delta: 3 }],
    ])
    expect(requestSnapshot).not.toHaveBeenCalled()
  })
})
