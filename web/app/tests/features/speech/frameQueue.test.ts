/** @fileoverview 验证就绪前音频帧队列的顺序消费、容量淘汰与清空行为。 */
import { describe, expect, it } from 'vitest'

import { createFrameQueue } from '@/features/speech/frameQueue'

/**
 * 构造指定字节长度的音频帧缓冲区。
 * @param bytes 缓冲区字节数。
 */
function pcm(bytes: number): ArrayBuffer {
  return new ArrayBuffer(bytes)
}

/** 验证音频帧队列的基本操作与容量约束。 */
describe('帧队列', () => {
  /** 验证取走帧时保持先进先出顺序并清空队列。 */
  it('取走时按进入的顺序，取完队列就空了', () => {
    const queue = createFrameQueue(100)
    queue.push(pcm(2))
    queue.push(pcm(4))

    const drained = queue.drain()

    expect(drained.map((one) => one.byteLength)).toEqual([2, 4])
    expect(queue.byteLength()).toBe(0)
    expect(queue.drain()).toEqual([])
  })

  /** 验证超过容量上限时优先丢弃最早进入的帧。 */
  it('超过上限从最旧的丢起', () => {
    const queue = createFrameQueue(10)
    queue.push(pcm(4))
    queue.push(pcm(4))
    queue.push(pcm(4))

    expect(queue.drain().map((one) => one.byteLength)).toEqual([4, 4])
  })

  /** 验证单帧超过容量上限时仍保留最新一帧。 */
  it('单帧就超上限时也留着它：丢光了等于 ready 之后什么都送不出', () => {
    const queue = createFrameQueue(3)
    queue.push(pcm(8))

    expect(queue.byteLength()).toBe(8)
    expect(queue.drain()).toHaveLength(1)
  })

  /** 验证清空队列后字节数与内容均归零。 */
  it('清空之后字节数归零', () => {
    const queue = createFrameQueue(100)
    queue.push(pcm(6))
    queue.clear()

    expect(queue.byteLength()).toBe(0)
    expect(queue.drain()).toEqual([])
  })
})
