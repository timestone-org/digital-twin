/** @fileoverview 解析并校验实时服务端文本帧，忽略格式不合法的消息。 */

import {
  SERVER_FRAME_TYPES,
  SERVER_SYSTEM_EVENTS,
  type ServerFrame,
  type ServerFrameType,
  type ServerSystemEvent,
} from '@dt/contracts'

/**
 * 判断未知值是否为普通键值对象。
 * @param value 待检查的值
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 将原始值匹配为已知服务端帧类型，不匹配时返回 null。
 * @param value 原始类型字段值
 */
function frameTypeOf(value: unknown): ServerFrameType | null {
  return SERVER_FRAME_TYPES.find((one) => one === value) ?? null
}

/**
 * 将原始值匹配为已知系统事件类型，不匹配时返回 null。
 * @param value 原始事件字段值
 */
function systemEventOf(value: unknown): ServerSystemEvent | null {
  return SERVER_SYSTEM_EVENTS.find((one) => one === value) ?? null
}

/**
 * 校验载荷帧的必备字段是否齐全且类型合法。
 * @param frame 待校验的帧对象
 */
function isPayloadFrame(frame: Record<string, unknown>): boolean {
  return (
    typeof frame['topic'] === 'string' &&
    typeof frame['ts'] === 'string' &&
    typeof frame['seq'] === 'number' &&
    Number.isSafeInteger(frame['seq']) &&
    frame['seq'] >= 0 &&
    'payload' in frame
  )
}

/**
 * 校验系统帧的必备字段是否符合对应事件要求。
 * @param frame 待校验的帧对象
 */
function isSystemFrame(frame: Record<string, unknown>): boolean {
  const event = systemEventOf(frame['event'])
  if (event === 'connected') {
    return (
      typeof frame['connection_id'] === 'string' &&
      typeof frame['reauth_before'] === 'string'
    )
  }
  if (event === 'unsubscribed') {
    return (
      typeof frame['topic'] === 'string' && typeof frame['reason'] === 'string'
    )
  }
  return event === 'reauth_required'
}

/**
 * 校验错误帧的必备字段与可选字段类型。
 * @param frame 待校验的帧对象
 */
function isErrorFrame(frame: Record<string, unknown>): boolean {
  if (typeof frame['message'] !== 'string') return false
  const code = frame['code']
  if (
    code !== undefined &&
    (typeof code !== 'number' || !Number.isFinite(code))
  )
    return false
  const reqId = frame['req_id']
  return reqId === undefined || reqId === null || typeof reqId === 'string'
}

/**
 * 校验帧对象是否符合指定帧类型的字段结构。
 * @param frame 待校验的帧对象
 * @param kind 目标帧类型
 */
function matchesType(frame: Record<string, unknown>, kind: ServerFrameType) {
  if (kind === 'data' || kind === 'event') return isPayloadFrame(frame)
  if (kind === 'system') return isSystemFrame(frame)
  if (kind === 'ack') {
    return (
      typeof frame['req_id'] === 'string' && typeof frame['action'] === 'string'
    )
  }
  return isErrorFrame(frame)
}

/**
 * 返回移除 req_id 字段后的帧对象副本。
 * @param frame 原始帧对象
 */
function omitReqId(frame: Record<string, unknown>): Record<string, unknown> {
  const cleaned = { ...frame }
  delete cleaned['req_id']
  return cleaned
}

/**
 * 解析单条原始服务端文本帧；不合法时返回 null。
 * @param raw 原始文本帧
 */
export function parseServerFrame(raw: string): ServerFrame | null {
  let decoded: unknown
  try {
    decoded = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(decoded)) return null
  const kind = frameTypeOf(decoded['type'])
  if (kind === null) return null
  if (!matchesType(decoded, kind)) return null
  const normalized =
    kind === 'error' && decoded['req_id'] === null
      ? omitReqId(decoded)
      : decoded
  return normalized as unknown as ServerFrame
}
