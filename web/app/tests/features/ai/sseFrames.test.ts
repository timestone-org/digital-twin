/**
 * @fileoverview 校验 SSE 增量解帧器的分块拼接、尾部刷新与异常帧跳过契约。
 */
import { describe, expect, it } from 'vitest'
import { createFrameReader } from '@/features/ai/sseFrames'

/**
 * 编码单条 SSE 事件帧文本。
 * @param name 事件名称
 * @param body 事件载荷对象
 */
function frame(name: string, body: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(body)}\n\n`
}

/** 测试增量解帧器的解析、拼接与容错行为。 */
describe('增量解帧', () => {
  /** 验证单块中的完整帧立即输出。 */
  it('一块里读全的帧当场交出来', () => {
    const reader = createFrameReader()
    const found = reader.push(frame('step', { title: '想了想' }))
    expect(found).toEqual([{ name: 'step', data: { title: '想了想' } }])
  })

  /** 验证单块中的多个完整帧一次性按序输出。 */
  it('一块里的多帧一次全交出来', () => {
    const reader = createFrameReader()
    const found = reader.push(
      frame('step', { title: '一' }) + frame('step', { title: '二' }),
    )
    expect(found.map((one) => one.data.title)).toEqual(['一', '二'])
  })

  /** 验证跨分块截断的帧被完整拼回。 */
  it('被切成两块的一帧要拼回来', () => {
    const reader = createFrameReader()
    const whole = frame('turn.done', { reply: '好了' })
    const cut = Math.floor(whole.length / 2)
    expect(reader.push(whole.slice(0, cut))).toEqual([])
    expect(reader.push(whole.slice(cut))).toEqual([
      { name: 'turn.done', data: { reply: '好了' } },
    ])
  })

  /** 验证逐字符输入时所有帧均能完整解析。 */
  it('逐字符喂进去也要一帧不少', () => {
    const reader = createFrameReader()
    const whole =
      frame('step', { title: '一' }) + frame('step', { title: '二' })
    const found = [...whole].flatMap((one) => reader.push(one))
    expect(found).toHaveLength(2)
  })

  /** 验证流末尾缺少空行的最后一帧可通过 flush 回收。 */
  it('结尾少了空行的最后一帧靠 flush 收回来', () => {
    const reader = createFrameReader()
    reader.push('event: turn.done\ndata: {"reply":"好了"}')
    expect(reader.flush()).toEqual([
      { name: 'turn.done', data: { reply: '好了' } },
    ])
  })

  /** 验证 flush 后缓冲已清空且不会重复输出同一帧。 */
  it('flush 之后缓冲清空，不会再交出同一帧', () => {
    const reader = createFrameReader()
    reader.push('event: turn.done\ndata: {"reply":"好了"}')
    reader.flush()
    expect(reader.flush()).toEqual([])
  })

  /** 验证非 JSON 载荷的帧被跳过并计入跳过总数。 */
  it('载荷不是 JSON 的帧跳过并计数', () => {
    const reader = createFrameReader()
    expect(reader.push('event: step\ndata: <html>\n\n')).toEqual([])
    expect(reader.skipped()).toBe(1)
  })

  /** 验证数组载荷的帧被跳过并计入跳过总数。 */
  it('载荷是数组的帧也跳过', () => {
    const reader = createFrameReader()
    expect(reader.push('event: step\ndata: [1,2]\n\n')).toEqual([])
    expect(reader.skipped()).toBe(1)
  })

  /** 验证缺少事件名或载荷的帧不会被解析为事件。 */
  it('缺事件名或缺载荷的帧不当成事件', () => {
    const reader = createFrameReader()
    expect(reader.push('data: {"a":1}\n\n')).toEqual([])
    expect(reader.push('event: step\n\n')).toEqual([])
  })

  /** 验证独立解帧器实例之间不共享跳过计数。 */
  it('一条流一个解帧器：计数不跨流累加', () => {
    const first = createFrameReader()
    first.push('event: step\ndata: 坏的\n\n')
    expect(createFrameReader().skipped()).toBe(0)
  })
})
