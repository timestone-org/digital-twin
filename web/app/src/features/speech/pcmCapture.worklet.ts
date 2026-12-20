/**
 * @fileoverview 音频线程采集处理器，将输入音频分块降采样并按固定帧长回传主线程。
 */
import { downsampleBlock, PCM_CAPTURE_PROCESSOR } from './pcm'
import type { DownsampleStep } from './pcm'

/** 音频处理器初始化选项。 */
interface ProcessorOptions {
  targetRate?: number
  frameBytes?: number
}

/** 音频节点构造选项。 */
interface NodeOptions {
  processorOptions?: ProcessorOptions
}

declare const sampleRate: number
/** 音频线程处理器基类声明。 */
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort
  /**
   * 创建处理器实例。
   * @param options 节点构造选项
   */
  constructor(options?: NodeOptions)
}
/**
 * 注册音频线程处理器。
 * @param name 处理器名称
 * @param processor 处理器构造函数
 */
declare function registerProcessor(
  name: string,
  processor: new (options: NodeOptions) => AudioWorkletProcessor,
): void

const DEFAULT_TARGET_RATE = 16_000 // 默认目标采样率（Hz）
const DEFAULT_FRAME_BYTES = 1920 // 默认单帧字节数
const BYTES_PER_SAMPLE = 2 // 单样本字节数

/** 将输入音频降采样并按固定帧长输出的采集处理器。 */
class PcmCaptureProcessor extends AudioWorkletProcessor {
  private readonly targetRate: number
  private readonly frameSamples: number
  /** 跨块衔接所需的未消费样本状态。 */
  private rest: Pick<DownsampleStep, 'carry' | 'phase'> = {
    carry: new Float32Array(0),
    phase: 0,
  }
  private frame: Int16Array<ArrayBuffer>
  private filled = 0

  /**
   * 初始化采集处理器参数与缓冲。
   * @param options 节点构造选项
   */
  constructor(options: NodeOptions) {
    super(options)
    const given = options.processorOptions ?? {}
    this.targetRate = given.targetRate ?? DEFAULT_TARGET_RATE
    this.frameSamples =
      (given.frameBytes ?? DEFAULT_FRAME_BYTES) / BYTES_PER_SAMPLE
    this.frame = new Int16Array(this.frameSamples)
  }

  /**
   * 处理单次输入音频块并保持处理器持续运行。
   * @param inputs 输入声道采样数据
   */
  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0]
    if (channel === undefined || channel.length === 0) return true
    const step = downsampleBlock(
      this.rest,
      channel,
      sampleRate,
      this.targetRate,
    )
    this.push(step.samples)
    this.rest = step
    return true
  }

  /**
   * 追加降采样后的样本并在凑满一帧时发送。
   * @param samples 待追加的样本数据
   */
  private push(samples: Int16Array): void {
    let offset = 0
    while (offset < samples.length) {
      const take = Math.min(
        this.frameSamples - this.filled,
        samples.length - offset,
      )
      this.frame.set(samples.subarray(offset, offset + take), this.filled)
      this.filled += take
      offset += take
      if (this.filled === this.frameSamples) this.flush()
    }
  }

  /** 发送当前完整音频帧并重置缓冲。 */
  private flush(): void {
    const buffer = this.frame.buffer
    this.port.postMessage(buffer, [buffer])
    this.frame = new Int16Array(this.frameSamples)
    this.filled = 0
  }
}

registerProcessor(PCM_CAPTURE_PROCESSOR, PcmCaptureProcessor)
