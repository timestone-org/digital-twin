/** @fileoverview 帧分发：载荷校验、seq 乱序/缺口补偿、异步换票防重入与错误帧透传。 */
import { flushPromises } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import {
  createFrameDispatcher,
  dispatchFrame,
  type DispatchPorts,
} from '@/runtime/realtimeDispatch'
import { createTopicRegistry, type TopicHandler } from '@/runtime/topicRegistry'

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

function dataFrame(payload: unknown, seq = 1, topic = 't1'): string {
  return JSON.stringify({
    type: 'data',
    topic,
    ts: '2026-11-09T00:00:00Z',
    seq,
    payload,
  })
}

describe('dispatchFrame', () => {
  it('对象载荷交给订阅者', () => {
    const { handler, ports } = setup()
    dispatchFrame(dataFrame({ a: 1 }), ports)
    expect(handler).toHaveBeenCalledWith({ a: 1 })
  })

  it('数组载荷不当成对象分发', () => {
    const { handler, ports } = setup()
    dispatchFrame(dataFrame([1, 2]), ports)
    expect(handler).not.toHaveBeenCalled()
  })
})

describe('createFrameDispatcher', () => {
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

    // 11 -> 14 存在缺口：先触发补偿，并交付较新载荷
    dispatcher.dispatch(dataFrame({ v: 14 }, 14))
    expect(handler).toHaveBeenLastCalledWith({ v: 14 })
    expect(requestSnapshot).toHaveBeenCalledTimes(1)
    expect(requestSnapshot).toHaveBeenCalledWith('t1')

    // 节流窗口内再次缺口不重复请求
    setClock(5_999)
    dispatcher.dispatch(dataFrame({ v: 18 }, 18))
    expect(requestSnapshot).toHaveBeenCalledTimes(1)

    // 超过节流窗口后再次缺口重新触发补偿
    setClock(6_000)
    dispatcher.dispatch(dataFrame({ v: 22 }, 22))
    expect(requestSnapshot).toHaveBeenCalledTimes(2)
  })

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

  it('无订阅者的主题不记录序号基线', () => {
    const { topics, ports } = setup()
    const dispatcher = createFrameDispatcher(ports)

    dispatcher.dispatch(dataFrame({ v: 1 }, 99, 't2'))
    const late = vi.fn()
    topics.add('t2', late)
    dispatcher.dispatch(dataFrame({ v: 2 }, 1, 't2'))
    expect(late).toHaveBeenCalledWith({ v: 2 })
  })

  it('登录态并发 reauth_required 合并为一次异步刷新并发送新鲜令牌', async () => {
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

  it('换票在途时连接重置会丢弃迟到的刷新结果，刷新抛错也不产生未捕获异常', async () => {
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
})
