/** @fileoverview 验证语音输入会话的握手、音频发送、转写更新、异常关闭与资源清理行为。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { REALTIME_AUTH_SUBPROTOCOL } from '@dt/contracts'

import {
  useSpeechInput,
  type SpeechInput,
} from '@/features/speech/useSpeechInput'
import { useAuthStore } from '@/stores/auth'

/** WebSocket 事件监听器回调。 */
type Listener = (event: unknown) => void

/** 记录连接参数与已发送数据的模拟 WebSocket。 */
class FakeSocket {
  static instances: FakeSocket[] = []
  static readonly CONNECTING = 0 // 连接中状态码
  static readonly OPEN = 1 // 已打开状态码

  readyState = FakeSocket.OPEN
  sent: (string | ArrayBuffer)[] = []
  closed = false
  bufferedAmount = 0
  private listeners = new Map<string, Listener[]>()

  /**
   * 创建模拟连接并登记到实例列表。
   * @param url 连接地址。
   * @param protocols 协商的子协议列表。
   */
  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    FakeSocket.instances.push(this)
  }

  /**
   * 注册事件监听回调。
   * @param type 事件类型名称。
   * @param handler 事件处理回调。
   */
  addEventListener(type: string, handler: Listener): void {
    const bucket = this.listeners.get(type) ?? []
    bucket.push(handler)
    this.listeners.set(type, bucket)
  }

  /**
   * 记录发送的文本或二进制数据。
   * @param data 待发送数据帧。
   */
  send(data: string | ArrayBuffer): void {
    this.sent.push(data)
  }

  /** 标记连接关闭并派发 close 事件。 */
  close(): void {
    this.closed = true
    this.emit('close', { code: 1000 })
  }

  /**
   * 向已注册监听器派发事件。
   * @param type 事件类型名称。
   * @param event 事件负载对象。
   */
  emit(type: string, event: unknown = {}): void {
    for (const handler of this.listeners.get(type) ?? []) handler(event)
  }

  /** 返回已发送二进制帧的字节长度列表。 */
  binaryLengths(): number[] {
    return this.sent.flatMap((one) =>
      one instanceof ArrayBuffer ? [one.byteLength] : [],
    )
  }

  /** 按发送顺序返回控制消息动作名。 */
  actions(): string[] {
    return this.sent.flatMap((one) =>
      typeof one === 'string'
        ? [String((JSON.parse(one) as Record<string, unknown>)['action'])]
        : [],
    )
  }
}

const mic = vi.hoisted(() => ({
  onFrame: null as ((frame: ArrayBuffer) => void) | null,
  stop: vi.fn(),
  failure: null as Error | null,
}))

vi.mock('@/features/speech/pcmCapture', () => ({
  startPcmCapture: (onFrame: (frame: ArrayBuffer) => void) => {
    if (mic.failure !== null) return Promise.reject(mic.failure)
    mic.onFrame = onFrame
    return Promise.resolve({ stop: mic.stop })
  },
}))

/** 返回最近一次创建的模拟连接实例。 */
function latest(): FakeSocket {
  const socket = FakeSocket.instances.at(-1)
  if (socket === undefined) throw new Error('还没有建立过连接')
  return socket
}

/**
 * 将消息对象序列化为 JSON 文本帧。
 * @param body 帧消息体。
 */
function frame(body: unknown): string {
  return JSON.stringify(body)
}

const READY = frame({ type: 'system', event: 'ready' }) // 服务端就绪帧
const DONE = frame({ type: 'system', event: 'done' }) // 服务端结束帧

/**
 * 构造中间态转写文本帧。
 * @param text 当前转写文本。
 */
function partial(text: string): string {
  return frame({ type: 'data', payload: { stage: 'partial', text } })
}

/**
 * 构造最终态转写文本帧。
 * @param text 最终转写文本。
 */
function final(text: string): string {
  return frame({ type: 'data', payload: { stage: 'final', text } })
}

/**
 * 模拟麦克风输出指定大小的音频帧。
 * @param bytes 音频帧字节数。
 */
function speak(bytes: number): void {
  if (mic.onFrame === null) throw new Error('麦克风还没开')
  mic.onFrame(new ArrayBuffer(bytes))
}

/**
 * 模拟收到服务端推送的文本消息帧。
 * @param raw 原始文本消息。
 */
function hear(raw: string): void {
  latest().emit('message', { data: raw })
}

/** 创建语音输入实例并完成启动。 */
async function started(): Promise<SpeechInput> {
  const speech = useSpeechInput()
  await speech.start()
  return speech
}

beforeEach(() => {
  vi.useFakeTimers()
  setActivePinia(createPinia())
  useAuthStore().accessToken = 'tok-1'
  FakeSocket.instances = []
  mic.onFrame = null
  mic.failure = null
  mic.stop.mockReset()
  vi.stubGlobal('WebSocket', FakeSocket)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** 验证语音识别连接建立与鉴权校验。 */
describe('连线', () => {
  /** 验证握手携带鉴权子协议、令牌与目标接口路径。 */
  it('⚠ 握手报两个子协议：dt.auth 在前、token 在后，路径挂在知识库前缀下', async () => {
    await started()

    expect(latest().protocols).toEqual([REALTIME_AUTH_SUBPROTOCOL, 'tok-1'])
    expect(latest().url).toContain('/api/v1/knowledge/speech/ws')
  })

  /** 验证缺少登录令牌时不发起连接并提示登录态失效。 */
  it('没有登录态时不连，直接说登录态失效', async () => {
    useAuthStore().accessToken = null

    const speech = await started()

    expect(FakeSocket.instances).toHaveLength(0)
    expect(speech.status.value).toBe('error')
    expect(speech.error.value).toContain('登录')
  })

  /** 验证收到就绪帧前后会话状态由连接中切换为监听中。 */
  it('ready 之前是 connecting，ready 之后是 listening', async () => {
    const speech = await started()
    expect(speech.status.value).toBe('connecting')

    hear(READY)

    expect(speech.status.value).toBe('listening')
  })
})

/** 验证就绪前后的音频帧缓冲与发送顺序。 */
describe('送音频', () => {
  /** 验证就绪前缓存的音频帧在就绪后按原序发出。 */
  it('⚠ ready 之前的帧攒着不丢，ready 之后按原顺序送出，之后的帧直接送', async () => {
    await started()
    speak(2)
    speak(4)
    expect(latest().binaryLengths()).toEqual([])

    hear(READY)
    expect(latest().binaryLengths()).toEqual([2, 4])

    speak(6)
    expect(latest().binaryLengths()).toEqual([2, 4, 6])
  })

  /** 验证缓存帧超出容量上限时丢弃最旧帧。 */
  it('攒的帧超过 5 s 就丢最旧的', async () => {
    await started()
    speak(60_000)
    speak(60_000)
    speak(60_000)

    hear(READY)

    expect(latest().binaryLengths()).toEqual([60_000, 60_000])
  })
})

/** 验证转写文本更新与未知帧容错。 */
describe('转写', () => {
  /** 验证中间态与最终态转写帧均按整段替换当前文本。 */
  it('每帧都是整段，整体替换而不是拼接', async () => {
    const speech = await started()
    hear(READY)

    hear(partial('冷'))
    expect(speech.transcript.value).toBe('冷')
    hear(partial('冷却水'))
    expect(speech.transcript.value).toBe('冷却水')
    hear(final('冷却水出口温度。'))
    expect(speech.transcript.value).toBe('冷却水出口温度。')
  })

  /** 验证忽略无法识别的帧且保持连接与现有文本。 */
  it('不认识的帧忽略，连接照旧', async () => {
    const speech = await started()
    hear(READY)
    hear(partial('冷'))

    hear('{nope')
    hear(frame({ type: 'ack' }))

    expect(speech.transcript.value).toBe('冷')
    expect(speech.status.value).toBe('listening')
  })
})

/** 验证正常停止录音及收尾超时行为。 */
describe('说完了', () => {
  /** 验证停止后发送结束动作、停麦并等待完成帧回归空闲。 */
  it('stop 送 stop 动作、停麦、进入 finishing；收到 done 回 idle 且转写留着', async () => {
    const speech = await started()
    hear(READY)
    hear(partial('冷却水'))

    speech.stop()
    expect(latest().actions()).toEqual(['stop'])
    expect(mic.stop).toHaveBeenCalledTimes(1)
    expect(speech.status.value).toBe('finishing')

    hear(final('冷却水出口温度的上限是多少？'))
    hear(DONE)
    expect(speech.status.value).toBe('idle')
    expect(speech.transcript.value).toBe('冷却水出口温度的上限是多少？')
    expect(latest().closed).toBe(true)
  })

  /** 验证就绪前停止时先发送缓存帧再发送停止动作。 */
  it('⚠ ready 还没到就按了 stop：先把攒的帧送完，再送 stop', async () => {
    const speech = await started()
    speak(2)
    speech.stop()
    expect(latest().actions()).toEqual([])

    hear(READY)

    expect(latest().binaryLengths()).toEqual([2])
    expect(latest().actions()).toEqual(['stop'])
    expect(latest().sent.at(-1)).toBeTypeOf('string')
    expect(speech.status.value).toBe('finishing')
  })

  /** 验证收尾期间服务端关闭连接时视为正常结束。 */
  it('finishing 期间服务端直接关了也算说完', async () => {
    const speech = await started()
    hear(READY)
    speech.stop()

    latest().emit('close', { code: 1000 })

    expect(speech.status.value).toBe('idle')
    expect(speech.error.value).toBe('')
  })

  /** 验证未收到完成帧时超时后自动回到空闲状态。 */
  it('done 迟迟不来，兜底超时后也回 idle', async () => {
    vi.useFakeTimers()
    const speech = await started()
    hear(READY)
    speech.stop()

    vi.advanceTimersByTime(8_000)

    expect(speech.status.value).toBe('idle')
  })

  /** 验证未处于录音状态时调用停止不产生副作用。 */
  it('没在录时 stop 什么都不做', () => {
    const speech = useSpeechInput()

    speech.stop()

    expect(speech.status.value).toBe('idle')
    expect(FakeSocket.instances).toHaveLength(0)
  })
})

/** 验证连接异常关闭、错误帧与开麦失败的提示及恢复。 */
describe('出错', () => {
  /** 验证 1013 关闭码提示语音识别服务不可用并停止采集。 */
  it('1013 是这套部署此刻没有语音识别', async () => {
    const speech = await started()

    latest().emit('close', { code: 1013 })

    expect(speech.status.value).toBe('error')
    expect(speech.error.value).toBe('当前语音识别服务不可用')
    expect(mic.stop).toHaveBeenCalledTimes(1)
  })

  /** 验证 1008 关闭码提示登录态失效。 */
  it('1008 是登录态失效', async () => {
    const speech = await started()

    latest().emit('close', { code: 1008 })

    expect(speech.error.value).toBe('登录态失效，重新登录后再试')
  })

  /** 验证其他异常关闭码提示连接中断。 */
  it('其它异常关闭是连接断了', async () => {
    const speech = await started()
    hear(READY)

    latest().emit('close', { code: 1006 })

    expect(speech.error.value).toBe('语音识别连接断了')
  })

  /** 验证错误帧展示服务端消息并关闭连接。 */
  it('error 帧把服务端那句原话摆出来，随后连接关掉', async () => {
    const speech = await started()

    hear(frame({ type: 'error', code: 42330, message: '识别服务没接上' }))

    expect(speech.error.value).toBe('识别服务没接上')
    expect(latest().closed).toBe(true)
  })

  /** 验证开麦失败时展示原因并关闭已建立连接。 */
  it('开麦失败把那句原因摆出来，并把连接关掉', async () => {
    mic.failure = new Error('浏览器只在 HTTPS 或 localhost 页面上开放麦克风')

    const speech = await started()

    expect(speech.status.value).toBe('error')
    expect(speech.error.value).toContain('HTTPS')
    expect(latest().closed).toBe(true)
  })

  /** 验证出错后再次启动会清除旧错误并重建连接。 */
  it('出错之后再 start 会清掉上一次的错并重新连', async () => {
    const speech = await started()
    latest().emit('close', { code: 1013 })

    await speech.start()

    expect(speech.error.value).toBe('')
    expect(FakeSocket.instances).toHaveLength(2)
  })
})

/** 验证取消会话与作用域销毁的资源释放。 */
describe('作废', () => {
  /** 验证取消操作通知服务端、关闭连接、停麦并清空转写。 */
  it('cancel 送 cancel 动作、关连接、停麦、转写清空', async () => {
    const speech = await started()
    hear(READY)
    hear(partial('冷却水'))

    speech.cancel()

    expect(latest().actions()).toEqual(['cancel'])
    expect(latest().closed).toBe(true)
    expect(mic.stop).toHaveBeenCalledTimes(1)
    expect(speech.transcript.value).toBe('')
    expect(speech.status.value).toBe('idle')
  })

  /** 验证响应作用域销毁时自动释放连接与麦克风。 */
  it('⚠ 作用域没了等于 cancel：连接与麦克风都放掉', async () => {
    const scope = effectScope()
    const speech = scope.run(() => useSpeechInput())
    if (speech === undefined) throw new Error('作用域没跑起来')
    await speech.start()
    hear(READY)

    scope.stop()

    expect(latest().closed).toBe(true)
    expect(mic.stop).toHaveBeenCalledTimes(1)
    expect(speech.status.value).toBe('idle')
  })

  /** 验证等待授权期间取消时仍释放随后获得的麦克风。 */
  it('等麦克风授权时取消了，授权下来的那路麦克风也要放掉', async () => {
    const speech = useSpeechInput()
    const starting = speech.start()
    speech.cancel()
    await starting

    expect(mic.stop).toHaveBeenCalledTimes(1)
    expect(speech.status.value).toBe('idle')
    expect(latest().closed).toBe(true)
  })
})

/** 验证背压、超时与迟到事件的资源边界保护。 */
describe('资源边界', () => {
  /** 验证发送缓冲积压超限时报错并释放采集与连接。 */
  it('网络积压超过上限时停麦并释放连接', async () => {
    const speech = await started()
    hear(READY)
    latest().bufferedAmount = 160_000
    speak(1920)
    expect(speech.status.value).toBe('error')
    expect(latest().closed).toBe(true)
    expect(mic.stop).toHaveBeenCalledTimes(1)
    expect(latest().binaryLengths()).toEqual([])
  })

  /** 验证等待就绪超时后释放连接、麦克风与计时器。 */
  it('ready 超时后释放连接与麦克风', async () => {
    vi.useFakeTimers()
    const speech = await started()
    vi.advanceTimersByTime(10_000)
    expect(speech.status.value).toBe('error')
    expect(latest().closed).toBe(true)
    expect(mic.stop).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  /** 验证停止后到达的音频帧不再发出。 */
  it('停止后迟到的音频帧不会继续发送', async () => {
    const speech = await started()
    hear(READY)
    speech.stop()
    speak(1920)
    expect(latest().binaryLengths()).toEqual([])
    speech.cancel()
  })

  /** 验证上一轮迟到的麦克风授权不会干扰新一轮录音。 */
  it('旧麦克风授权迟到不会接入新一轮录音', async () => {
    const speech = useSpeechInput()
    const first = speech.start()
    speech.cancel()
    const second = speech.start()
    await Promise.all([first, second])
    expect(mic.stop).toHaveBeenCalledTimes(1)
    speech.cancel()
    expect(mic.stop).toHaveBeenCalledTimes(2)
  })
})

/** 向麦克风回调注入一帧有效人声音频。 */
function voice(): void {
  const pcm = new Int16Array(960)
  for (let i = 0; i < pcm.length; i += 1) pcm[i] = i % 2 === 0 ? 2000 : -2000
  mic.onFrame?.(pcm.buffer)
}

/** 验证无人说话、句末静音与最大录音时长的自动停止规则。 */
describe('自动停止', () => {
  /** 验证开麦后持续无声达到阈值时结束会话并支持重开。 */
  it('开麦 8 秒未说话会关闭并提示，保留手动重开能力', async () => {
    const speech = await started()
    hear(READY)
    vi.advanceTimersByTime(7999)
    expect(speech.status.value).toBe('listening')
    vi.advanceTimersByTime(1)
    expect(speech.error.value).toContain('没有听到声音')
    expect(latest().closed).toBe(true)
    expect(mic.stop).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    await speech.start()
    expect(speech.status.value).toBe('connecting')
    speech.cancel()
  })

  /** 验证说话后静音达到阈值时停麦并等待终稿返回。 */
  it('说话后静音 2 秒自动停麦并等待终稿，转写延迟不影响判断', async () => {
    const speech = await started()
    hear(READY)
    voice()
    voice()
    vi.advanceTimersByTime(1999)
    hear(partial('文字迟到'))
    expect(speech.status.value).toBe('listening')
    vi.advanceTimersByTime(1)
    expect(speech.status.value).toBe('finishing')
    expect(latest().actions()).toEqual(['stop'])
    expect(mic.stop).toHaveBeenCalledTimes(1)
    hear(final('最终文字。'))
    hear(DONE)
    expect(speech.transcript.value).toBe('最终文字。')
    expect(vi.getTimerCount()).toBe(0)
  })

  /** 验证短暂停顿后恢复说话会重置静音倒计时。 */
  it('短暂停顿后继续说话重新计算两秒静音', async () => {
    const speech = await started()
    hear(READY)
    voice()
    voice()
    vi.advanceTimersByTime(1500)
    voice()
    vi.advanceTimersByTime(1500)
    expect(speech.status.value).toBe('listening')
    vi.advanceTimersByTime(500)
    expect(speech.status.value).toBe('finishing')
    speech.cancel()
  })

  /** 验证持续说话达到最长录制时长后自动停止。 */
  it('持续说话最多录制 60 秒', async () => {
    const speech = await started()
    hear(READY)
    voice()
    voice()
    for (let seconds = 0; seconds < 59; seconds += 1) {
      vi.advanceTimersByTime(1000)
      voice()
    }
    expect(speech.status.value).toBe('listening')
    vi.advanceTimersByTime(1000)
    expect(speech.status.value).toBe('finishing')
    expect(latest().actions()).toEqual(['stop'])
    speech.cancel()
  })

  /** 验证单帧响声不触发说话状态且取消后无残留计时器。 */
  it('单个响声不算开始说话，取消后没有自动停止计时器', async () => {
    const speech = await started()
    hear(READY)
    voice()
    speak(1920)
    vi.advanceTimersByTime(2500)
    expect(speech.status.value).toBe('listening')
    speech.cancel()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(60_000)
    expect(speech.status.value).toBe('idle')
  })
})

/** 验证无声检测计时自麦克风就绪后开始计算。 */
it('无声计时从麦克风就绪开始，不消耗在等待授权期间', async () => {
  const speech = useSpeechInput()
  const opening = speech.start()
  hear(READY)
  vi.advanceTimersByTime(7999)
  await opening
  vi.advanceTimersByTime(7999)
  expect(speech.status.value).toBe('listening')
  vi.advanceTimersByTime(1)
  expect(speech.error.value).toContain('没有听到声音')
  expect(vi.getTimerCount()).toBe(0)
})
