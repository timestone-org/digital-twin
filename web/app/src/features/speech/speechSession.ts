/**
 * @fileoverview 单句语音输入会话状态机，负责连接管理、音频缓冲发送、转写更新与结束/取消清理；断线不自动重连。
 */
import type { Ref } from 'vue'
import {
  REALTIME_AUTH_SUBPROTOCOL,
  REALTIME_HANDSHAKE_REJECTED_CLOSE_CODE,
} from '@dt/contracts'

import { createSpeechActivity, type SpeechActivity } from './speechActivity'
import { createFrameQueue, type FrameQueue } from './frameQueue'
import { startPcmCapture, type PcmCapture } from './pcmCapture'
import {
  ACTION_CANCEL,
  ACTION_STOP,
  parseServerFrame,
  SPEECH_UNAVAILABLE_CLOSE_CODE,
  SPEECH_WS_PATH,
} from './protocol'

/** 语音会话生命周期状态。 */
export type SpeechStatus =
  'idle' | 'connecting' | 'listening' | 'finishing' | 'error'

/** 单句语音输入会话的状态与资源集合。 */
export interface SpeechSession {
  status: Ref<SpeechStatus>
  /** 当前累计的整段转写文本。 */
  transcript: Ref<string>
  /** 失败原因提示；空串表示无错误。 */
  error: Ref<string>
  queue: FrameQueue
  socket: WebSocket | null
  capture: PcmCapture | null
  activity: SpeechActivity | null
  isReady: boolean
  /** 就绪前已请求停止的标记。 */
  stopWanted: boolean
  finishTimer: ReturnType<typeof setTimeout> | null
  connectTimer: ReturnType<typeof setTimeout> | null
}

const QUEUE_MAX_BYTES = 160_000 // 待发送音频缓冲上限（字节）
const FINISH_TIMEOUT_MS = 8_000 // 停止后等待终稿的超时（毫秒）
const LOGIN_EXPIRED = '登录态失效，重新登录后再试' // 登录态失效提示文案

// 已知关闭码对应的错误提示
const CLOSE_MESSAGES: Record<number, string> = {
  [REALTIME_HANDSHAKE_REJECTED_CLOSE_CODE]: LOGIN_EXPIRED,
  [SPEECH_UNAVAILABLE_CLOSE_CODE]: '当前语音识别服务不可用',
}

/**
 * 创建空闲态的语音会话对象。
 * @param status 会话状态引用
 * @param transcript 转写文本引用
 * @param error 错误信息引用
 */
export function createSession(
  status: Ref<SpeechStatus>,
  transcript: Ref<string>,
  error: Ref<string>,
): SpeechSession {
  return {
    status,
    transcript,
    error,
    queue: createFrameQueue(QUEUE_MAX_BYTES),
    socket: null,
    capture: null,
    activity: null,
    isReady: false,
    stopWanted: false,
    finishTimer: null,
    connectTimer: null,
  }
}

/** 生成当前站点对应的语音 WebSocket 地址。 */
function speechUrl(): string {
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${scheme}//${window.location.host}${SPEECH_WS_PATH}`
}

/**
 * 提取可展示的错误提示文案。
 * @param cause 捕获到的异常值
 */
function messageOf(cause: unknown): string {
  return cause instanceof Error && cause.message !== ''
    ? cause.message
    : '开不了麦克风'
}

/**
 * 向已打开的会话连接发送控制动作。
 * @param session 会话对象
 * @param action 控制动作名
 */
function sendAction(session: SpeechSession, action: string): void {
  if (session.socket?.readyState !== WebSocket.OPEN) return
  session.socket.send(JSON.stringify({ action }))
}

/**
 * 停止语音监测与麦克风采集并清空引用。
 * @param session 会话对象
 */
function releaseMicrophone(session: SpeechSession): void {
  session.activity?.dispose()
  session.activity = null
  const mic = session.capture
  session.capture = null
  void mic?.stop()
}

/**
 * 释放会话定时器、缓冲、连接与麦克风资源。
 * @param session 会话对象
 */
function release(session: SpeechSession): void {
  if (session.connectTimer !== null) clearTimeout(session.connectTimer)
  session.connectTimer = null
  if (session.finishTimer !== null) clearTimeout(session.finishTimer)
  session.finishTimer = null
  session.isReady = false
  session.stopWanted = false
  session.queue.clear()
  const open = session.socket
  session.socket = null
  open?.close()
  releaseMicrophone(session)
}

/**
 * 释放会话资源并进入错误状态。
 * @param session 会话对象
 * @param message 错误提示文案
 */
function fail(session: SpeechSession, message: string): void {
  release(session)
  session.error.value = message
  session.status.value = 'error'
}

/**
 * 释放会话资源并回到空闲状态。
 * @param session 会话对象
 */
function finish(session: SpeechSession): void {
  release(session)
  session.status.value = 'idle'
}

/**
 * 处理采集到的音频帧，在就绪后发送或暂存缓冲。
 * @param session 会话对象
 * @param frame 音频帧数据
 */
function onFrame(session: SpeechSession, frame: ArrayBuffer): void {
  if (
    session.status.value !== 'connecting' &&
    session.status.value !== 'listening'
  )
    return
  session.activity?.accept(frame)
  if (session.isReady && session.socket?.readyState === WebSocket.OPEN) {
    if (session.socket.bufferedAmount + frame.byteLength > QUEUE_MAX_BYTES) {
      fail(session, '网络发送太慢，语音输入已停止，请稍后重试')
      return
    }
    session.socket.send(frame)
  } else {
    session.queue.push(frame)
  }
}

/**
 * 处理服务端就绪事件，发送积压音频并推进会话状态。
 * @param session 会话对象
 */
function onReady(session: SpeechSession): void {
  if (session.connectTimer !== null) clearTimeout(session.connectTimer)
  session.connectTimer = null
  session.isReady = true
  for (const frame of session.queue.drain()) session.socket?.send(frame)
  if (session.stopWanted) sendAction(session, ACTION_STOP)
  else if (session.status.value === 'connecting') {
    session.status.value = 'listening'
  }
}

/**
 * 分发处理服务端文本消息。
 * @param session 会话对象
 * @param raw 文本消息原文
 */
function onMessage(session: SpeechSession, raw: string): void {
  const frame = parseServerFrame(raw)
  if (frame === null) return
  if (frame.kind === 'ready') onReady(session)
  else if (frame.kind === 'transcript') session.transcript.value = frame.text
  else if (frame.kind === 'done') finish(session)
  else fail(session, frame.message)
}

/**
 * 处理会话连接关闭事件并更新状态。
 * @param session 会话对象
 * @param closed 发生关闭的连接实例
 * @param code 关闭状态码
 */
function onClose(
  session: SpeechSession,
  closed: WebSocket,
  code: number,
): void {
  if (closed !== session.socket) return
  if (session.status.value === 'finishing') finish(session)
  else fail(session, CLOSE_MESSAGES[code] ?? '语音识别连接断了')
}

/**
 * 建立语音会话连接并注册超时与消息监听。
 * @param session 会话对象
 * @param token 访问令牌
 */
function connect(session: SpeechSession, token: string): WebSocket {
  const opened = new WebSocket(speechUrl(), [REALTIME_AUTH_SUBPROTOCOL, token])
  session.socket = opened
  session.connectTimer = setTimeout(
    () => fail(session, '语音连接超时，请稍后重试'),
    10_000,
  )
  opened.addEventListener('message', (event: MessageEvent<string>) => {
    if (opened === session.socket) onMessage(session, event.data)
  })
  opened.addEventListener('close', (event: CloseEvent) => {
    onClose(session, opened, event.code)
  })
  return opened
}

/**
 * 请求麦克风采集并绑定活动监测。
 * @param session 会话对象
 * @param socket 当前会话连接
 */
async function openMicrophone(
  session: SpeechSession,
  socket: WebSocket,
): Promise<void> {
  /** 判断当前回调是否仍属于本次会话连接。 */
  const isCurrent = () => session.socket === socket
  try {
    const opened = await startPcmCapture((frame) => {
      if (isCurrent()) onFrame(session, frame)
    })
    if (!isCurrent() || session.status.value === 'finishing') void opened.stop()
    else {
      session.capture = opened
      session.activity = createSpeechActivity((reason) => {
        if (!isCurrent()) return
        if (reason === 'no-speech') {
          sendAction(session, ACTION_CANCEL)
          fail(session, '没有听到声音，请再试一次')
        } else stopSession(session)
      })
    }
  } catch (cause) {
    if (isCurrent()) fail(session, messageOf(cause))
  }
}

/**
 * 开始单句语音输入并并行建立连接与麦克风采集。
 * @param session 会话对象
 * @param accessToken 当前登录访问令牌
 */
export async function startSession(
  session: SpeechSession,
  accessToken: string | null,
): Promise<void> {
  const { status } = session
  if (status.value !== 'idle' && status.value !== 'error') return
  session.error.value = ''
  session.transcript.value = ''
  if (accessToken === null) {
    fail(session, LOGIN_EXPIRED)
    return
  }
  status.value = 'connecting'
  try {
    const socket = connect(session, accessToken)
    await openMicrophone(session, socket)
  } catch (cause) {
    fail(session, messageOf(cause))
  }
}

/**
 * 结束本次录音并进入等待终稿状态。
 * @param session 会话对象
 */
export function stopSession(session: SpeechSession): void {
  const { status } = session
  if (status.value !== 'connecting' && status.value !== 'listening') return
  if (session.isReady) sendAction(session, ACTION_STOP)
  else session.stopWanted = true
  releaseMicrophone(session)
  status.value = 'finishing'
  session.finishTimer = setTimeout(() => finish(session), FINISH_TIMEOUT_MS)
}

/**
 * 取消当前语音会话并清空转写内容。
 * @param session 会话对象
 */
export function cancelSession(session: SpeechSession): void {
  if (session.status.value === 'idle') return
  sendAction(session, ACTION_CANCEL)
  release(session)
  session.transcript.value = ''
  session.status.value = 'idle'
}
