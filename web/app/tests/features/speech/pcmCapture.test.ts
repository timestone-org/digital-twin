/** @fileoverview 验证麦克风音频降采样、前置环境检查与采集生命周期清理行为。 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  downsampleBlock,
  downsampleSpan,
  downsampleToInt16,
  microphoneBlocker,
  startPcmCapture,
} from '@/features/speech/pcmCapture'

const INT16_MAX = 32767 // 16 位有符号整数最大值
const INT16_MIN = -32768 // 16 位有符号整数最小值

/** 验证整数与非整数比率下的音频降采样及边界量化行为。 */
describe('downsampleToInt16', () => {
  /** 验证 48kHz 降采样至 16kHz 的输出。 */
  it('48k → 16k：每三个相邻样本取平均', () => {
    const input = new Float32Array([0, 0.3, 0.6, 1, 1, 1])

    const out = downsampleToInt16(input, 48_000, 16_000)

    expect(Array.from(out)).toEqual([Math.round(0.3 * INT16_MAX), INT16_MAX])
  })

  /** 验证 44.1kHz 降采样至 16kHz 的输入消耗与输出样本数关系。 */
  it('44.1k → 16k：产出数按比率下取整，吃剩的尾巴不到一个输出样本', () => {
    const ratio = 44_100 / 16_000
    const span = downsampleSpan(128, 44_100, 16_000)

    expect(span.produced).toBe(Math.floor(128 / ratio))
    expect(span.consumed).toBeLessThanOrEqual(128)
    expect(128 - span.consumed).toBeLessThan(ratio)
    expect(
      downsampleToInt16(new Float32Array(128), 44_100, 16_000),
    ).toHaveLength(span.produced)
  })

  /** 验证超出范围的样本被钳制在 int16 上下限内。 */
  it('越界的样本夹到 int16 两端，不回绕', () => {
    const out = downsampleToInt16(new Float32Array([2, -2]), 16_000, 16_000)

    expect(Array.from(out)).toEqual([INT16_MAX, INT16_MIN])
  })

  /** 验证目标采样率不低于源采样率时的量化行为。 */
  it('比率 ≤ 1 时原样量化，不插值', () => {
    const out = downsampleToInt16(new Float32Array([0.5, -0.5]), 8_000, 16_000)

    expect(Array.from(out)).toEqual([16384, -16384])
    expect(downsampleSpan(2, 8_000, 16_000)).toEqual({
      produced: 2,
      consumed: 2,
    })
  })

  /** 验证空输入返回空采样数组。 */
  it('空输入给空输出', () => {
    expect(downsampleToInt16(new Float32Array(0), 48_000, 16_000)).toHaveLength(
      0,
    )
  })
})

/** 验证麦克风不可用时的错误提示诊断。 */
describe('开不了麦的原因', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'isSecureContext')
  })

  /** 验证非安全上下文给出 HTTPS 或 localhost 提示并拒绝启动采集。 */
  it('http 页面说清是安全上下文的事，并带上当前协议', async () => {
    Object.defineProperty(window, 'isSecureContext', {
      value: false,
      configurable: true,
    })

    expect(microphoneBlocker()).toContain('HTTPS 或 localhost')
    expect(microphoneBlocker()).toContain('http://')
    await expect(startPcmCapture(() => undefined)).rejects.toThrow(
      'HTTPS 或 localhost',
    )
  })

  /** 验证安全上下文缺少媒体设备接口时返回浏览器不支持提示。 */
  it('安全上下文里没有 mediaDevices 时说浏览器不支持，而不是无声失败', () => {
    Object.defineProperty(window, 'isSecureContext', {
      value: true,
      configurable: true,
    })

    expect(microphoneBlocker()).toBe('当前浏览器不支持麦克风采集')
  })
})

/** 验证启动采集过程中的音频节点连接、异常回滚与幂等停止。 */
describe('startPcmCapture 音频图生命周期', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'isSecureContext')
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  /**
   * 注入模拟的媒体设备与音频上下文宿主环境。
   * @param options 宿主初始状态与失败注入选项。
   */
  function installAudioHost(options: {
    initialState?: AudioContextState
    addModuleFails?: boolean
    workletCtorFails?: boolean
    resumeFails?: boolean
  }) {
    Object.defineProperty(window, 'isSecureContext', {
      value: true,
      configurable: true,
    })
    const trackStop = vi.fn()
    const stream = { getTracks: () => [{ stop: trackStop }] }
    const getUserMedia = vi.fn().mockResolvedValue(stream)
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia },
      configurable: true,
    })

    const sourceConnect = vi.fn()
    const sourceDisconnect = vi.fn()
    const nodeConnect = vi.fn()
    const nodeDisconnect = vi.fn()
    const resume = options.resumeFails
      ? vi.fn().mockRejectedValue(new Error('resume rejected'))
      : vi.fn().mockResolvedValue(undefined)
    const close = vi.fn().mockResolvedValue(undefined)
    const addModule = options.addModuleFails
      ? vi.fn().mockRejectedValue(new Error('worklet load failed'))
      : vi.fn().mockResolvedValue(undefined)
    const port: { onmessage: ((event: MessageEvent<unknown>) => void) | null } =
      { onmessage: null }
    const destination = { kind: 'dest' }

    /** 模拟浏览器音频上下文对象。 */
    class FakeAudioContext {
      state: AudioContextState = options.initialState ?? 'running'
      destination = destination
      audioWorklet = { addModule }
      createMediaStreamSource = vi.fn(() => ({
        connect: sourceConnect,
        disconnect: sourceDisconnect,
      }))
      resume = async () => {
        await resume()
        this.state = 'running'
      }
      close = async () => {
        await close()
        this.state = 'closed'
      }
    }

    /** 模拟音频处理工作节点对象。 */
    class FakeAudioWorkletNode {
      port = port
      connect = nodeConnect
      disconnect = nodeDisconnect
      /** 创建模拟音频工作节点并按需触发构造失败。 */
      constructor() {
        if (options.workletCtorFails) {
          throw new Error('worklet ctor failed')
        }
      }
    }

    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.stubGlobal('AudioWorkletNode', FakeAudioWorkletNode)
    return {
      trackStop,
      sourceConnect,
      sourceDisconnect,
      nodeConnect,
      nodeDisconnect,
      resume,
      close,
      addModule,
      port,
      destination,
    }
  }

  /** 验证恢复上下文、过滤音频帧及幂等停止释放所有资源。 */
  it('恢复挂起上下文、仅转发 ArrayBuffer 帧，且 stop 幂等释放所有资源', async () => {
    const host = installAudioHost({ initialState: 'suspended' })
    const frames: ArrayBuffer[] = []
    const capture = await startPcmCapture((frame) => frames.push(frame))

    expect(host.resume).toHaveBeenCalledTimes(1)
    expect(host.nodeConnect).toHaveBeenCalledWith(host.destination)

    const pcm = new ArrayBuffer(8)
    host.port.onmessage?.(new MessageEvent('message', { data: 'ignore' }))
    host.port.onmessage?.(new MessageEvent('message', { data: pcm }))
    expect(frames).toEqual([pcm])

    await capture.stop()
    await capture.stop()
    expect(host.port.onmessage).toBeNull()
    expect(host.nodeDisconnect).toHaveBeenCalledTimes(1)
    expect(host.sourceDisconnect).toHaveBeenCalledTimes(1)
    expect(host.trackStop).toHaveBeenCalledTimes(1)
    expect(host.close).toHaveBeenCalledTimes(1)
  })

  /** 验证加载音频模块失败时释放上下文与麦克风轨道。 */
  it('addModule 失败时关闭 AudioContext 并停止麦克风轨道，不泄漏采音灯', async () => {
    const host = installAudioHost({ addModuleFails: true })
    await expect(startPcmCapture(() => undefined)).rejects.toThrow(
      'worklet load failed',
    )
    expect(host.close).toHaveBeenCalledTimes(1)
    expect(host.trackStop).toHaveBeenCalledTimes(1)
  })

  /** 验证构造音频工作节点失败时断开连接并释放资源。 */
  it('AudioWorkletNode 构造失败时断开 source、关闭 AudioContext 并停止轨道', async () => {
    const host = installAudioHost({ workletCtorFails: true })
    await expect(startPcmCapture(() => undefined)).rejects.toThrow(
      'worklet ctor failed',
    )
    expect(host.sourceDisconnect).toHaveBeenCalledTimes(1)
    expect(host.close).toHaveBeenCalledTimes(1)
    expect(host.trackStop).toHaveBeenCalledTimes(1)
  })

  /** 验证恢复音频上下文失败时释放全部节点与轨道资源。 */
  it('context.resume 拒绝时释放全部音频节点、麦克风轨道与 AudioContext', async () => {
    const host = installAudioHost({
      initialState: 'suspended',
      resumeFails: true,
    })
    await expect(startPcmCapture(() => undefined)).rejects.toThrow(
      'resume rejected',
    )
    expect(host.nodeDisconnect).toHaveBeenCalledTimes(1)
    expect(host.sourceDisconnect).toHaveBeenCalledTimes(1)
    expect(host.close).toHaveBeenCalledTimes(1)
    expect(host.trackStop).toHaveBeenCalledTimes(1)
  })
})

/** 验证分块降采样的样本总量守恒与跨块连续性。 */
describe('downsampleBlock', () => {
  /**
   * 连续分块输入斜坡信号并收集降采样结果。
   * @param rate 输入采样率。
   * @param blocks 连续输入块数。
   */
  function feed(rate: number, blocks: number) {
    let rest = { carry: new Float32Array(0), phase: 0 }
    const chunks: Int16Array[] = []
    let next = 0
    for (let block = 0; block < blocks; block += 1) {
      const input = new Float32Array(128)
      for (let at = 0; at < 128; at += 1) {
        input[at] = next / 20_000
        next += 1
      }
      const step = downsampleBlock(rest, input, rate, 16_000)
      chunks.push(step.samples)
      rest = step
    }
    return chunks
  }

  /**
   * 统计分块采样数组的总样本数。
   * @param chunks 采样块列表。
   */
  function total(chunks: Int16Array[]): number {
    return chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  }

  /** 验证不同采样率连续降采样一秒后的输出样本数稳定。 */
  it.each([44_100, 22_050, 48_000])(
    '%i Hz 连喂一秒，输出样本数不漂',
    (rate) => {
      const blocks = Math.ceil(rate / 128)
      const expected = Math.floor((blocks * 128 * 16_000) / rate)
      expect(
        Math.abs(total(feed(rate, blocks)) - expected),
      ).toBeLessThanOrEqual(1)
    },
  )

  /** 验证斜坡输入跨块拼接后保持单调不跳变。 */
  it('斜坡输入跨块拼接后仍单调，块边界不跳台阶', () => {
    const joined = feed(44_100, 40).flatMap((chunk) => [...chunk])
    for (let at = 1; at < joined.length; at += 1) {
      expect(joined[at] ?? 0).toBeGreaterThanOrEqual(joined[at - 1] ?? 0)
    }
  })
})
