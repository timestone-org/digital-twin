/**
 * @fileoverview 语音会话就绪前的有界音频帧缓冲队列；超出容量上限时丢弃最旧帧并至少保留最新一帧。
 */

/** 有容量上限的音频帧缓冲队列。 */
export interface FrameQueue {
  push: (frame: ArrayBuffer) => void
  /** 按序取出全部帧并清空队列。 */
  drain: () => ArrayBuffer[]
  clear: () => void
  byteLength: () => number
}

/**
 * 创建有容量上限的音频帧队列。
 * @param maxBytes 缓冲容量上限（字节），超出时从最旧帧开始丢弃且至少保留最新一帧
 */
export function createFrameQueue(maxBytes: number): FrameQueue {
  let frames: ArrayBuffer[] = []
  let bytes = 0
  return {
    push: (frame) => {
      frames.push(frame)
      bytes += frame.byteLength
      while (bytes > maxBytes && frames.length > 1) {
        const dropped = frames.shift()
        if (dropped === undefined) break
        bytes -= dropped.byteLength
      }
    },
    drain: () => {
      const out = frames
      frames = []
      bytes = 0
      return out
    },
    clear: () => {
      frames = []
      bytes = 0
    },
    byteLength: () => bytes,
  }
}
