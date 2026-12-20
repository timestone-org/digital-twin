/** @fileoverview 语音活动检测与录音自动收尾控制（无语音、尾部静音与最大时长限制）。 */
import { TARGET_SAMPLE_RATE } from './pcm'

const INITIAL_SILENCE_MS = 8_000 // 初始无语音超时（毫秒）
const TRAILING_SILENCE_MS = 2_000 // 语音后静音超时（毫秒）
const MAX_RECORDING_MS = 60_000 // 单次最长录音时长（毫秒）
const MIN_VOICE_MS = 120 // 判定有效人声的最小持续时长（毫秒）
const MIN_RMS = 500 // 有效声音判定阈值

/** 自动停止录音的原因类型。 */
export type AutoStopReason = 'no-speech' | 'silence' | 'limit'
/** 语音活动监测控制器接口。 */
export interface SpeechActivity {
  accept: (frame: ArrayBuffer) => void
  dispose: () => void
}

/**
 * 判断音频帧是否达到有效声音条件。
 * @param frame 待检测音频帧
 */
function isAudible(frame: ArrayBuffer): boolean {
  const samples = new Int16Array(frame, 0, Math.floor(frame.byteLength / 2))
  if (samples.length === 0) return false
  let sum = 0
  let squares = 0
  for (const sample of samples) {
    sum += sample
    squares += sample * sample
  }
  const mean = sum / samples.length
  return squares / samples.length - mean * mean >= MIN_RMS * MIN_RMS
}

/**
 * 创建语音活动监测器，按无语音、静音或时长上限触发结束回调。
 * @param onEnd 自动收尾原因回调
 */
export function createSpeechActivity(
  onEnd: (reason: AutoStopReason) => void,
): SpeechActivity {
  let disposed = false
  let hasVoice = false
  let voicedMs = 0
  let silenceTimer: ReturnType<typeof setTimeout> | undefined
  /** 释放监测器并清理全部计时器。 */
  const dispose = (): void => {
    disposed = true
    clearTimeout(initialTimer)
    clearTimeout(limitTimer)
    if (silenceTimer !== undefined) clearTimeout(silenceTimer)
  }
  /**
   * 触发一次自动收尾并清理计时器。
   * @param reason 自动收尾原因
   */
  const end = (reason: AutoStopReason): void => {
    if (disposed) return
    dispose()
    onEnd(reason)
  }
  const initialTimer = setTimeout(() => end('no-speech'), INITIAL_SILENCE_MS)
  const limitTimer = setTimeout(() => end('limit'), MAX_RECORDING_MS)
  /**
   * 接收一帧音频并更新语音活动与静音计时。
   * @param frame 音频帧数据
   */
  const accept = (frame: ArrayBuffer): void => {
    if (disposed) return
    if (!isAudible(frame)) {
      voicedMs = 0
      return
    }
    voicedMs += (frame.byteLength / 2 / TARGET_SAMPLE_RATE) * 1000
    if (!hasVoice && voicedMs < MIN_VOICE_MS) return
    hasVoice = true
    clearTimeout(initialTimer)
    if (silenceTimer !== undefined) clearTimeout(silenceTimer)
    silenceTimer = setTimeout(() => end('silence'), TRAILING_SILENCE_MS)
  }
  return { accept, dispose }
}
