/** @fileoverview 采样时间与实时流心跳分开判定，归档时间不参与实时性判断。 */
import type { CollectPoint, CollectSource, PointSample } from '@dt/contracts'
import { qualityLabel } from './liveFormat'

interface EvidenceInput {
  point: CollectPoint | null
  sample: PointSample | undefined
  source: Partial<
    Pick<CollectSource, 'read_mode' | 'poll_interval_ms' | 'is_enabled'>
  >
  stale?: boolean
}
function elapsed(ms: number): string {
  if (ms < 0) return '采样时钟超前，请核对时钟'
  const sec = Math.floor(ms / 1000)
  if (sec < 60) return '距今 ' + sec + ' 秒'
  if (sec < 3600) return '距今 ' + Math.floor(sec / 60) + ' 分钟'
  return (
    '距今 ' +
    Math.floor(sec / 3600) +
    ' 小时 ' +
    Math.floor((sec % 3600) / 60) +
    ' 分钟'
  )
}

/** 订阅按通道心跳，轮询按通道及连续三个轮询周期判断。
 * @param input 点位与通道状态
 * @param now 当前毫秒
 */
export function sampleEvidence(input: EvidenceInput, now: number) {
  const { sample, point, source } = input
  if (!point || !sample || sample.state === 'error')
    return {
      age: '无有效采样时间',
      reason:
        sample?.state === 'error' ? '读取失败，不能判定当前值' : '等待首次采样',
      stale: false,
    }
  const age = now - sample.timestampMs
  const period = Math.max(
    source.poll_interval_ms ?? 0,
    point.sampling_interval_ms,
  )
  const polling = source.read_mode === 'poll'
  const timeout = polling && age > Math.max(period, 1) * 3
  const warning = staleReason(input, timeout)
  const mode = polling
    ? '轮询 · 超过三个轮询周期提示陈旧'
    : '订阅 · 值不变时采样时间可保持不变，以实时心跳为准'
  return {
    age: elapsed(age),
    reason: qualityLabel(sample.quality) + ' · ' + (warning || mode),
    stale: !!warning,
  }
}

function staleReason(input: EvidenceInput, timeout: boolean): string {
  if (input.source.is_enabled === false) return '数据源已停用'
  if (input.stale) return '通道中断或缺少心跳'
  if (input.sample?.state === 'stale') return '采集端标记为陈旧'
  return timeout ? '已超过三个轮询周期' : ''
}
