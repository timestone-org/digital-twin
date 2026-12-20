/**
 * @fileoverview 无浏览器依赖的 PCM 音频采集常量与采样率转换纯函数。
 */

export const TARGET_SAMPLE_RATE = 16_000 // 目标采样率（Hz）

export const FRAME_BYTES = 1920 // 单帧字节数（60 ms）

export const PCM_CAPTURE_PROCESSOR = 'dt-pcm-capture' // 音频采集处理器注册名

const INT16_MAX = 0x7fff // 16 位有符号整数上限
const INT16_SPAN = 0x8000 // 16 位有符号整数负向幅值

/** 单次降采样产出的输出样本数与消耗的输入样本数。 */
export interface DownsampleSpan {
  produced: number
  /** 已消耗的输入样本数；剩余部分供后续拼接。 */
  consumed: number
}

/**
 * 将归一化样本值量化为 16 位有符号整数。
 * @param value 归一化音频样本值
 */
function toInt16(value: number): number {
  const clamped = Math.max(-1, Math.min(1, value))
  return Math.round(clamped < 0 ? clamped * INT16_SPAN : clamped * INT16_MAX)
}

/**
 * 计算给定输入长度在目标采样率下对应的输出与消费样本数。
 * @param inputLength 输入样本数
 * @param fromRate 输入采样率
 * @param toRate 目标采样率
 */
export function downsampleSpan(
  inputLength: number,
  fromRate: number,
  toRate: number,
): DownsampleSpan {
  if (fromRate <= toRate) {
    return { produced: inputLength, consumed: inputLength }
  }
  const ratio = fromRate / toRate
  const produced = Math.floor(inputLength / ratio)
  return { produced, consumed: Math.floor(produced * ratio) }
}

/**
 * 将单声道音频样本转换至目标采样率并量化为 int16。
 * @param input 单声道输入样本
 * @param fromRate 输入采样率
 * @param toRate 目标采样率
 */
export function downsampleToInt16(
  input: Float32Array,
  fromRate: number,
  toRate: number,
): Int16Array<ArrayBuffer> {
  const { produced } = downsampleSpan(input.length, fromRate, toRate)
  const out = new Int16Array(produced)
  if (fromRate <= toRate) {
    for (let index = 0; index < produced; index += 1) {
      out[index] = toInt16(input[index] ?? 0)
    }
    return out
  }
  const ratio = fromRate / toRate
  for (let index = 0; index < produced; index += 1) {
    const start = Math.floor(index * ratio)
    const end = Math.max(start + 1, Math.floor((index + 1) * ratio))
    let sum = 0
    for (let at = start; at < end; at += 1) sum += input[at] ?? 0
    out[index] = toInt16(sum / (end - start))
  }
  return out
}

/** 单次增量降采样结果及后续衔接状态。 */
export interface DownsampleStep {
  samples: Int16Array<ArrayBuffer>
  /** 未消耗的输入尾部样本。 */
  carry: Float32Array
  /** 下一输出样本在尾部中的小数偏移。 */
  phase: number
}

/**
 * 衔接上一块的剩余状态对当前块执行连续降采样。
 * @param previous 上一次降采样的衔接状态
 * @param block 当前单声道输入样本块
 * @param fromRate 输入采样率
 * @param toRate 目标采样率
 */
export function downsampleBlock(
  previous: Pick<DownsampleStep, 'carry' | 'phase'>,
  block: Float32Array,
  fromRate: number,
  toRate: number,
): DownsampleStep {
  const joined = new Float32Array(previous.carry.length + block.length)
  joined.set(previous.carry)
  joined.set(block, previous.carry.length)
  if (fromRate <= toRate) {
    const carry = new Float32Array(0)
    return {
      samples: downsampleToInt16(joined, fromRate, toRate),
      carry,
      phase: 0,
    }
  }
  const ratio = fromRate / toRate
  const phase = previous.phase
  const produced = Math.max(0, Math.floor((joined.length - phase) / ratio))
  const samples = new Int16Array(produced)
  for (let index = 0; index < produced; index += 1) {
    const start = Math.floor(phase + index * ratio)
    const end = Math.max(start + 1, Math.floor(phase + (index + 1) * ratio))
    let sum = 0
    for (let at = start; at < end; at += 1) sum += joined[at] ?? 0
    samples[index] = toInt16(sum / (end - start))
  }
  const next = phase + produced * ratio
  const consumed = Math.floor(next)
  return { samples, carry: joined.slice(consumed), phase: next - consumed }
}
