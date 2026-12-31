/**
 * @fileoverview 浏览器麦克风音频采集控制，按固定帧长输出 16 kHz 单声道 PCM 音频帧并支持安全停机。
 */
import { FRAME_BYTES, PCM_CAPTURE_PROCESSOR, TARGET_SAMPLE_RATE } from './pcm'
import workletUrl from './pcmCapture.worklet.ts?worker&url'

export { downsampleBlock, downsampleSpan, downsampleToInt16 } from './pcm'

/** 已开启的麦克风采集句柄。 */
export interface PcmCapture {
  /** 停止采集并释放相关音频资源，可重复调用。 */
  stop: () => Promise<void>
}

/** 接收单帧 PCM 音频数据的回调类型。 */
export type PcmFrameHandler = (frame: ArrayBuffer) => void

/** 采集期间持有的音频资源集合。 */
interface CaptureGraph {
  context: AudioContext
  source: MediaStreamAudioSourceNode
  node: AudioWorkletNode
}

// 麦克风采集约束配置
const MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  },
}

/** 返回当前环境无法开启麦克风的原因；可用时返回 null。 */
export function microphoneBlocker(): string | null {
  if (window.isSecureContext === false) {
    return `麦克风访问需要 HTTPS 或 localhost 环境，当前协议为 ${window.location.protocol}//`
  }
  if (typeof navigator.mediaDevices?.getUserMedia !== 'function') {
    return '当前浏览器不支持麦克风采集'
  }
  return null
}

/**
 * 停止媒体流中的全部音轨。
 * @param stream 媒体流
 */
function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop()
}

/**
 * 静默关闭音频上下文，忽略关闭阶段异常。
 * @param context 音频上下文
 */
async function closeContextQuietly(context: AudioContext): Promise<void> {
  if (context.state === 'closed') return
  try {
    await context.close()
    // eslint-disable-next-line no-empty
  } catch {}
}

/**
 * 创建采集处理图并将音频帧转发给回调。
 * @param stream 麦克风媒体流
 * @param onFrame 音频帧接收回调
 */
async function buildGraph(
  stream: MediaStream,
  onFrame: PcmFrameHandler,
): Promise<CaptureGraph> {
  const context = new AudioContext()
  let source: MediaStreamAudioSourceNode | null = null
  let node: AudioWorkletNode | null = null
  try {
    await context.audioWorklet.addModule(workletUrl)
    source = context.createMediaStreamSource(stream)
    node = new AudioWorkletNode(context, PCM_CAPTURE_PROCESSOR, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      processorOptions: {
        targetRate: TARGET_SAMPLE_RATE,
        frameBytes: FRAME_BYTES,
      },
    })
    node.port.onmessage = (event: MessageEvent<unknown>) => {
      if (event.data instanceof ArrayBuffer) onFrame(event.data)
    }
    source.connect(node)
    node.connect(context.destination)
    return { context, source, node }
  } catch (cause) {
    if (node !== null) {
      node.port.onmessage = null
      node.disconnect()
    }
    source?.disconnect()
    await closeContextQuietly(context)
    throw cause
  }
}

/**
 * 开启麦克风采集并按帧输出 PCM 音频数据。
 * @param onFrame 音频帧接收回调
 */
export async function startPcmCapture(
  onFrame: PcmFrameHandler,
): Promise<PcmCapture> {
  const blocker = microphoneBlocker()
  if (blocker !== null) throw new Error(blocker)
  const stream = await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS)
  let graph: CaptureGraph
  try {
    graph = await buildGraph(stream, onFrame)
  } catch (cause) {
    stopTracks(stream)
    throw cause
  }
  let stopped = false
  /** 幂等停止采集并释放音频资源。 */
  const stop = async (): Promise<void> => {
    if (stopped) return
    stopped = true
    graph.node.port.onmessage = null
    graph.node.disconnect()
    graph.source.disconnect()
    stopTracks(stream)
    if (graph.context.state !== 'closed') await graph.context.close()
  }
  if (graph.context.state === 'suspended') {
    try {
      await graph.context.resume()
    } catch (cause) {
      await stop().catch(() => undefined)
      throw cause
    }
  }
  return { stop }
}
