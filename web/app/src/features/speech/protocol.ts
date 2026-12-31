/**
 * @fileoverview 语音输入 WebSocket 消息契约常量与服务端文本帧解析工具。
 */
import { KNOWLEDGE_BASE_URL } from '@/config/app'

export const SPEECH_WS_PATH = `${KNOWLEDGE_BASE_URL}/speech/ws` // 语音输入 WebSocket 路径

export const ACTION_STOP = 'stop' // 客户端结束并请求终稿动作
export const ACTION_CANCEL = 'cancel' // 客户端作废当前语音输入动作

export const STAGE_PARTIAL = 'partial' // 增量转写阶段
export const STAGE_FINAL = 'final' // 最终转写阶段

export const EVENT_READY = 'ready' // 服务端就绪事件
export const EVENT_DONE = 'done' // 服务端完成事件

export const SPEECH_UNAVAILABLE_CLOSE_CODE = 1013 // 语音服务不可用关闭码

/** 转写结果阶段类型。 */
export type SpeechStage = typeof STAGE_PARTIAL | typeof STAGE_FINAL

/** 解析后的服务端消息帧联合类型。 */
export type SpeechServerFrame =
  | { kind: 'ready' }
  | { kind: 'transcript'; stage: SpeechStage; text: string }
  | { kind: 'done' }
  | { kind: 'error'; code: number; message: string }

/**
 * 判断值是否为非空普通对象。
 * @param value 待判断的值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 解析服务端系统事件帧。
 * @param event 事件名称
 */
function systemFrame(event: unknown): SpeechServerFrame | null {
  if (event === EVENT_READY) return { kind: 'ready' }
  if (event === EVENT_DONE) return { kind: 'done' }
  return null
}

/**
 * 解析服务端转写数据帧。
 * @param payload 转写载荷
 */
function transcriptFrame(payload: unknown): SpeechServerFrame | null {
  if (!isRecord(payload) || typeof payload.text !== 'string') return null
  const stage = payload.stage
  if (stage !== STAGE_PARTIAL && stage !== STAGE_FINAL) return null
  return { kind: 'transcript', stage, text: payload.text }
}

/**
 * 解析服务端错误帧。
 * @param frame 错误帧对象
 */
function errorFrame(frame: Record<string, unknown>): SpeechServerFrame | null {
  if (typeof frame.code !== 'number' || typeof frame.message !== 'string') {
    return null
  }
  return { kind: 'error', code: frame.code, message: frame.message }
}

/**
 * 解析服务端文本帧；无法识别或格式无效时返回 null。
 * @param raw 文本帧原文
 */
export function parseServerFrame(raw: string): SpeechServerFrame | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null
  if (parsed.type === 'system') return systemFrame(parsed.event)
  if (parsed.type === 'data') return transcriptFrame(parsed.payload)
  if (parsed.type === 'error') return errorFrame(parsed)
  return null
}
