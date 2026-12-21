/** @fileoverview 实时推送 WebSocket 消息信封、关闭码与子协议契约。 */

// 服务端帧类型列表
export const SERVER_FRAME_TYPES = [
  'data',
  'event',
  'error',
  'ack',
  'system',
] as const
/** 服务端帧类型。 */
export type ServerFrameType = (typeof SERVER_FRAME_TYPES)[number]

// system 帧事件子类列表
export const SERVER_SYSTEM_EVENTS = [
  'connected',
  'unsubscribed',
  'reauth_required',
] as const
/** system 帧事件子类。 */
export type ServerSystemEvent = (typeof SERVER_SYSTEM_EVENTS)[number]

// 客户端动作类型列表
export const CLIENT_ACTIONS = ['subscribe', 'unsubscribe', 'reauth'] as const
/** 客户端动作类型。 */
export type ClientAction = (typeof CLIENT_ACTIONS)[number]

export const REALTIME_AUTH_EXPIRED_CLOSE_CODE = 4001 // 令牌过期关闭码

export const REALTIME_HANDSHAKE_REJECTED_CLOSE_CODE = 1008 // 握手未授权关闭码

export const REALTIME_PUBLIC_GRANT_CLOSE_CODE = 4003 // 公开授权无效关闭码

export const REALTIME_AUTH_SUBPROTOCOL = 'dt.auth' // 登录态鉴权子协议

export const REALTIME_PUBLIC_SUBPROTOCOL = 'dt.public' // 公开链接鉴权子协议

/** 服务端数据或事件载荷帧。 */
export interface ServerPayloadFrame<TPayload = unknown> {
  type: 'data' | 'event'
  /** 订阅主题标识，格式为 `<域>:<标识>`。 */
  topic: string
  /** 消息发出时间，UTC RFC3339。 */
  ts: string
  /** 主题内单调递增序号，用于检测丢帧。 */
  seq: number
  /** 定向单播补帧标识；普通广播帧缺省。 */
  delivery?: 'direct'
  payload: TPayload
  trace_id: string
  /** W3C 链路追踪上下文。 */
  traceparent?: string
}

/** 服务端对订阅类动作的确认回执帧。 */
export interface ServerAckFrame {
  type: 'ack'
  /** 原样回带的请求关联标识。 */
  req_id: string
  /** 原样回带的客户端动作名。 */
  action: ClientAction
}

/** 服务端错误帧。 */
export interface ServerErrorFrame {
  type: 'error'
  message: string
  /** 统一分段十进制错误码，无法解析请求时可能缺省。 */
  code?: number
  /** 由特定客户端消息触发时回带的关联标识。 */
  req_id?: string
}

/** 握手成功后的连接信息系统帧。 */
export interface ServerConnectedFrame {
  type: 'system'
  event: 'connected'
  connection_id: string
  /** 建议重新鉴权的截止时刻，UTC RFC3339。 */
  reauth_before: string
}

/** 服务端退订通知系统帧。 */
export interface ServerUnsubscribedFrame {
  type: 'system'
  event: 'unsubscribed'
  topic: string
  /** 退订原因稳定字面量。 */
  reason: string
}

/** 提示客户端重新鉴权的系统帧。 */
export interface ServerReauthRequiredFrame {
  type: 'system'
  event: 'reauth_required'
}

/** 服务端系统帧联合类型。 */
export type ServerSystemFrame =
  ServerConnectedFrame | ServerUnsubscribedFrame | ServerReauthRequiredFrame

/** 服务端下行帧联合类型。 */
export type ServerFrame<TPayload = unknown> =
  | ServerPayloadFrame<TPayload>
  | ServerAckFrame
  | ServerErrorFrame
  | ServerSystemFrame

/** 客户端发送给实时网关的消息。 */
export interface ClientMessage {
  action: ClientAction
  /** 订阅或退订操作的目标主题。 */
  topic?: string
  /** 本次请求的关联标识。 */
  req_id: string
  /** 重新鉴权时携带的新访问令牌。 */
  token?: string
}
