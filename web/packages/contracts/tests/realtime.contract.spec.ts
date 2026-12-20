/** @fileoverview 实时通信服务端帧、客户端消息与关闭码的契约测试。 */
import { describe, expect, it } from 'vitest'

import {
  CLIENT_ACTIONS,
  REALTIME_AUTH_EXPIRED_CLOSE_CODE,
  REALTIME_HANDSHAKE_REJECTED_CLOSE_CODE,
  SERVER_FRAME_TYPES,
  SERVER_SYSTEM_EVENTS,
} from '../src/index'
import type {
  ClientAction,
  ClientMessage,
  ServerFrame,
  ServerFrameType,
  ServerSystemEvent,
} from '../src/index'

// 服务端帧类型成员全集
const SERVER_FRAME_TYPE_MEMBERS: Record<ServerFrameType, true> = {
  data: true,
  event: true,
  error: true,
  ack: true,
  system: true,
}
// 客户端动作类型成员全集
const CLIENT_ACTION_MEMBERS: Record<ClientAction, true> = {
  subscribe: true,
  unsubscribe: true,
  reauth: true,
}
// 服务端系统事件类型成员全集
const SYSTEM_EVENT_MEMBERS: Record<ServerSystemEvent, true> = {
  connected: true,
  unsubscribed: true,
  reauth_required: true,
}

const TOPIC = 'dashboard:0198c0f6-1c2f-7a10-9f3d-2c9b6b3a5e41' // 示例订阅主题

/** 校验服务端帧类型与系统事件集合。 */
describe('服务端帧的取值集合', () => {
  /** 校验服务端帧类型包含完整五档。 */
  it('帧类型是这五档', () => {
    expect([...SERVER_FRAME_TYPES]).toEqual([
      'data',
      'event',
      'error',
      'ack',
      'system',
    ])
  })

  /** 校验帧类型成员与运行时常量一致。 */
  it('帧类型的类型成员与运行时常量对齐', () => {
    expect(Object.keys(SERVER_FRAME_TYPE_MEMBERS).sort()).toEqual(
      [...SERVER_FRAME_TYPES].sort(),
    )
  })

  /** 校验系统事件常量包含完整三档。 */
  it('system 帧的子类是这三档', () => {
    expect([...SERVER_SYSTEM_EVENTS]).toEqual([
      'connected',
      'unsubscribed',
      'reauth_required',
    ])
  })

  /** 校验系统事件类型成员与运行时常量一致。 */
  it('system 子类的类型成员与运行时常量对齐', () => {
    expect(Object.keys(SYSTEM_EVENT_MEMBERS).sort()).toEqual(
      [...SERVER_SYSTEM_EVENTS].sort(),
    )
  })
})

/** 校验各类服务端帧的结构契约。 */
describe('hub 发出的帧', () => {
  /** 校验 data 帧字段与序号取值。 */
  it('data 帧带主题、时刻、seq、载荷与 trace_id', () => {
    const frame: ServerFrame<{ items: number[] }> = {
      type: 'data',
      topic: TOPIC,
      ts: '2026-08-14T09:30:00.000Z',
      seq: 128,
      payload: { items: [1, 2] },
      trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
      traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
    }

    expect(Object.keys(frame).sort()).toEqual([
      'payload',
      'seq',
      'topic',
      'trace_id',
      'traceparent',
      'ts',
      'type',
    ])
    expect(frame.type === 'data' ? frame.seq : -1).toBe(128)
  })

  /** 校验 ack 帧仅包含请求编号与动作。 */
  it('ack 帧只回带 req_id 与 action，没有 topic 也没有 seq', () => {
    const frame: ServerFrame = {
      type: 'ack',
      req_id: 'c1',
      action: 'subscribe',
    }

    expect(Object.keys(frame).sort()).toEqual(['action', 'req_id', 'type'])
    expect(frame.type === 'ack' ? frame.action : '').toBe('subscribe')
  })

  /** 校验 error 帧携带错误码与说明信息。 */
  it('error 帧带错误码与文案，按码分支', () => {
    const frame: ServerFrame = {
      type: 'error',
      req_id: 'c1',
      code: 42007,
      message: '缺少 topic',
    }

    expect(frame.type === 'error' ? frame.code : 0).toBe(42007)
  })

  /** 校验非法消息场景下 error 帧允许省略错误码与请求编号。 */
  it('帧本身不是合法 JSON 对象时只有 type 与 message', () => {
    const frame: ServerFrame = {
      type: 'error',
      message: '消息不是合法的 JSON 对象',
    }

    expect(frame.type === 'error' ? frame.code : 'absent').toBeUndefined()
    expect(frame.type === 'error' ? frame.req_id : 'absent').toBeUndefined()
  })

  /** 校验 connected 系统帧字段集合。 */
  it('握手完成的 system 帧带连接 id 与该换票的时刻', () => {
    const frame: ServerFrame = {
      type: 'system',
      event: 'connected',
      connection_id: '0198c0f6-1c2f-7a10-9f3d-2c9b6b3a5e41',
      reauth_before: '2026-08-14T10:30:00+00:00',
    }

    expect(Object.keys(frame).sort()).toEqual([
      'connection_id',
      'event',
      'reauth_before',
      'type',
    ])
  })

  /** 校验 unsubscribed 系统帧携带主题与原因。 */
  it('权限复核退订的 system 帧带主题与原因', () => {
    const frame: ServerFrame = {
      type: 'system',
      event: 'unsubscribed',
      topic: TOPIC,
      reason: 'permission_revoked',
    }

    expect(
      frame.type === 'system' && frame.event === 'unsubscribed'
        ? frame.topic
        : '',
    ).toBe(TOPIC)
  })

  /** 校验 reauth_required 系统帧仅包含类型与事件名。 */
  it('催换票的 system 帧只有 type 与 event', () => {
    const frame: ServerFrame = { type: 'system', event: 'reauth_required' }

    expect(Object.keys(frame).sort()).toEqual(['event', 'type'])
  })

  /** 校验全部三类系统帧可按事件字段判别。 */
  it('system 帧只能按 event 判别，三档都要认得出来', () => {
    const frames: ServerFrame[] = [
      {
        type: 'system',
        event: 'connected',
        connection_id: 'c',
        reauth_before: '2026-08-14T10:30:00+00:00',
      },
      {
        type: 'system',
        event: 'unsubscribed',
        topic: TOPIC,
        reason: 'permission_revoked',
      },
      { type: 'system', event: 'reauth_required' },
    ]

    expect(
      frames.map((frame) => (frame.type === 'system' ? frame.event : '')),
    ).toEqual(['connected', 'unsubscribed', 'reauth_required'])
  })
})

/** 校验客户端消息动作集合与载荷形状。 */
describe('客户端消息', () => {
  /** 校验客户端动作常量包含完整三种。 */
  it('动作是订阅、退订、重新鉴权三种', () => {
    expect([...CLIENT_ACTIONS]).toEqual(['subscribe', 'unsubscribe', 'reauth'])
  })

  /** 校验客户端动作类型成员与运行时常量一致。 */
  it('动作的类型成员与运行时常量对齐', () => {
    expect(Object.keys(CLIENT_ACTION_MEMBERS).sort()).toEqual(
      [...CLIENT_ACTIONS].sort(),
    )
  })

  /** 校验订阅消息与重新鉴权消息的字段区别。 */
  it('订阅带主题，重新鉴权带新令牌而不带主题', () => {
    const subscribe: ClientMessage = {
      action: 'subscribe',
      topic: TOPIC,
      req_id: 'c1',
    }
    const reauth: ClientMessage = {
      action: 'reauth',
      req_id: 'c2',
      token: 'new-access-token',
    }

    expect(subscribe.topic).toBe(TOPIC)
    expect(reauth.topic).toBeUndefined()
    expect(reauth.token).toBe('new-access-token')
  })
})

/** 校验连接关闭码契约。 */
describe('关闭码', () => {
  /** 校验令牌过期与握手拒绝使用不同的关闭码。 */
  it('令牌过期用 4001，握手被拒用 1008，两档处置不同', () => {
    expect(REALTIME_AUTH_EXPIRED_CLOSE_CODE).toBe(4001)
    expect(REALTIME_HANDSHAKE_REJECTED_CLOSE_CODE).toBe(1008)
    expect(REALTIME_AUTH_EXPIRED_CLOSE_CODE).not.toBe(
      REALTIME_HANDSHAKE_REJECTED_CLOSE_CODE,
    )
  })
})
