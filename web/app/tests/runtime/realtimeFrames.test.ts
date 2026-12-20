/**
 * @fileoverview 验证服务端实时帧解析的类型收窄与必填字段校验契约。
 */
import { describe, expect, it } from 'vitest'

import { parseServerFrame } from '@/runtime/realtimeFrames'

// 测试用标准数据帧载荷
const PAYLOAD = {
  type: 'data',
  topic: 'dashboard:d1',
  ts: '2026-08-14T09:30:00.000Z',
  seq: 7,
  payload: { items: [] },
  trace_id: '0af7651916cd43dd8448eb211c80319c',
}

/**
 * 返回移除指定键后的载荷副本。
 * @param key 需要移除的字段名
 */
function without(key: keyof typeof PAYLOAD): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...PAYLOAD }
  delete copy[key]
  return copy
}

/** 验证各类服务端实时帧的解析与非法输入丢弃规则。 */
describe('帧解析', () => {
  /** 验证字段齐全的数据帧可被正常解析。 */
  it('载荷帧带齐 topic/ts/seq/payload 才认', () => {
    const frame = parseServerFrame(JSON.stringify(PAYLOAD))
    expect(frame?.type).toBe('data')
  })

  /** 验证缺少 seq 字段的载荷帧被丢弃。 */
  it('⚠ 缺 seq 的载荷帧不认——hub 一定会发它，缺了就是形状漂了', () => {
    expect(parseServerFrame(JSON.stringify(without('seq')))).toBeNull()
  })

  /** 验证缺少 ts 字段的载荷帧被丢弃。 */
  it('缺 ts 的载荷帧不认', () => {
    expect(parseServerFrame(JSON.stringify(without('ts')))).toBeNull()
  })

  /** 验证 event 帧按与 data 帧相同结构解析。 */
  it('event 帧与 data 帧同形，一并认', () => {
    const frame = parseServerFrame(
      JSON.stringify({ ...PAYLOAD, type: 'event' }),
    )
    expect(frame?.type).toBe('event')
  })

  /** 验证包含 req_id 与 action 的 ack 帧可被解析。 */
  it('ack 帧要有 req_id 与 action', () => {
    const raw = JSON.stringify({
      type: 'ack',
      req_id: 'c1',
      action: 'subscribe',
    })
    expect(parseServerFrame(raw)?.type).toBe('ack')
  })

  /** 验证仅包含 message 字段的 error 帧可被解析。 */
  it('⚠ error 帧只有 message 也认——帧不是合法 JSON 时 hub 就只回这两个键', () => {
    const frame = parseServerFrame(
      JSON.stringify({ type: 'error', message: '坏了' }),
    )
    expect(frame?.type).toBe('error')
  })

  /** 验证 error 帧清理空 req_id 并丢弃非法字段类型。 */
  it('error 帧带 null req_id 时收敛掉空字段，非法 code 或 req_id 类型一律丢弃', () => {
    const normalized = parseServerFrame(
      JSON.stringify({
        type: 'error',
        req_id: null,
        code: 42007,
        message: '缺少参数',
      }),
    )
    expect(normalized).toEqual({
      type: 'error',
      code: 42007,
      message: '缺少参数',
    })
    expect(
      parseServerFrame(
        JSON.stringify({ type: 'error', code: 'bad', message: '坏' }),
      ),
    ).toBeNull()
    expect(
      parseServerFrame(
        JSON.stringify({ type: 'error', req_id: 123, message: '坏' }),
      ),
    ).toBeNull()
  })

  /** 验证 seq 为负数或小数的载荷帧被丢弃。 */
  it('负数、小数或非有限 seq 的载荷帧不认', () => {
    expect(parseServerFrame(JSON.stringify({ ...PAYLOAD, seq: -1 }))).toBeNull()
    expect(
      parseServerFrame(JSON.stringify({ ...PAYLOAD, seq: 1.5 })),
    ).toBeNull()
  })

  /** 验证三类系统事件帧均可被识别。 */
  it('三档 system 事件都认得出', () => {
    const connected = parseServerFrame(
      JSON.stringify({
        type: 'system',
        event: 'connected',
        connection_id: 'c-1',
        reauth_before: '2026-08-14T10:00:00.000Z',
      }),
    )
    const unsubscribed = parseServerFrame(
      JSON.stringify({
        type: 'system',
        event: 'unsubscribed',
        topic: 'dashboard:d1',
        reason: 'permission_revoked',
      }),
    )
    const reauth = parseServerFrame(
      JSON.stringify({ type: 'system', event: 'reauth_required' }),
    )
    expect(connected?.type).toBe('system')
    expect(unsubscribed?.type).toBe('system')
    expect(reauth?.type).toBe('system')
  })

  /** 验证未知系统事件帧被丢弃。 */
  it('不认识的 system 事件丢掉', () => {
    const raw = JSON.stringify({ type: 'system', event: 'something_new' })
    expect(parseServerFrame(raw)).toBeNull()
  })

  /** 验证缺少 topic 字段的 unsubscribed 帧被丢弃。 */
  it('unsubscribed 缺 topic 就丢——没有 topic 的它无处可用', () => {
    const raw = JSON.stringify({
      type: 'system',
      event: 'unsubscribed',
      reason: 'permission_revoked',
    })
    expect(parseServerFrame(raw)).toBeNull()
  })

  /** 验证未知帧类型被丢弃。 */
  it('不认识的帧类型丢掉', () => {
    expect(parseServerFrame(JSON.stringify({ type: 'heartbeat' }))).toBeNull()
  })

  /** 验证非法 JSON 与非对象值被安全丢弃。 */
  it('坏 JSON、数组与 null 都丢掉，不抛', () => {
    expect(parseServerFrame('{ 不是 json')).toBeNull()
    expect(parseServerFrame('[]')).toBeNull()
    expect(parseServerFrame('null')).toBeNull()
    expect(parseServerFrame('"just a string"')).toBeNull()
  })
})
