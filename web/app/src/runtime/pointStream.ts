/** @fileoverview 按主题合并实时点位快照，给新视图初值并订阅后续变化。 */
import type {
  PointSample,
  PointValueListener,
  Unsubscribe,
} from '@dt/contracts'

import { decodePointItems } from './pointFrames'
import type { TopicHandler } from './topicRegistry'

/** 实时点位订阅所需的最小通道接口。 */
export interface PointChannel {
  subscribe: (topic: string, handler: TopicHandler) => () => void
  requestSnapshot?: (topic: string) => void
}

/** 单个主题的订阅计数与点位快照状态。 */
interface TopicSamples {
  users: number
  samples: Map<string, PointSample>
  isSnapshotRequested: boolean
}

// 按订阅函数引用索引各主题的点位快照
const channelSamples = new WeakMap<
  PointChannel['subscribe'],
  Map<string, TopicSamples>
>()

/**
 * 清空指定通道已缓存的点位快照，保留现有订阅计数。
 * @param subscribe 通道的订阅函数引用
 */
export function clearPointSnapshots(
  subscribe: PointChannel['subscribe'],
): void {
  for (const current of channelSamples.get(subscribe)?.values() ?? []) {
    current.samples.clear()
    current.isSnapshotRequested = false
  }
}

/**
 * 释放指定通道的全部点位快照与订阅记录。
 * @param subscribe 通道的订阅函数引用
 */
export function resetPointSnapshots(
  subscribe: PointChannel['subscribe'],
): void {
  clearPointSnapshots(subscribe)
  channelSamples.delete(subscribe)
}

/**
 * 获取或创建指定主题的快照容器并递增订阅计数。
 * @param channel 实时通道接口
 * @param topic 订阅主题名
 */
function topicSamples(channel: PointChannel, topic: string): TopicSamples {
  let topics = channelSamples.get(channel.subscribe)
  if (topics === undefined) {
    topics = new Map()
    channelSamples.set(channel.subscribe, topics)
  }
  let current = topics.get(topic)
  if (current === undefined) {
    current = { users: 0, samples: new Map(), isSnapshotRequested: false }
    topics.set(topic, current)
  }
  current.users += 1
  return current
}

/**
 * 创建更新主题快照并向订阅者分发点位读数的处理器。
 * @param current 主题快照容器
 * @param wanted 当前订阅关心的点位集合
 * @param onValue 点位读数回调
 */
function pointHandler(
  current: TopicSamples,
  wanted: ReadonlySet<string>,
  onValue: PointValueListener,
): TopicHandler {
  return Object.assign(
    (payload: Record<string, unknown>) => {
      for (const { nodeKey, sample } of decodePointItems(payload)) {
        current.samples.set(nodeKey, sample)
        if (wanted.has(nodeKey)) onValue(nodeKey, sample)
      }
      current.isSnapshotRequested = false
    },
    {
      /**
       * 在主题不可用时清空快照并向订阅点位广播错误状态。
       * @param message 错误说明
       */
      onUnavailable(message: string) {
        current.samples.clear()
        current.isSnapshotRequested = false
        for (const nodeKey of wanted)
          onValue(nodeKey, { state: 'error', errorMessage: message })
      },
    },
  )
}

/**
 * 为新订阅推送已知初值，并在缺失时按需请求主题快照。
 * @param channel 实时通道接口
 * @param topic 订阅主题名
 * @param current 主题快照容器
 * @param wanted 当前订阅关心的点位集合
 * @param onValue 点位读数回调
 */
function readInitialSamples(
  channel: PointChannel,
  topic: string,
  current: TopicSamples,
  wanted: ReadonlySet<string>,
  onValue: PointValueListener,
): void {
  let hasMissing = false
  for (const nodeKey of wanted) {
    const sample = current.samples.get(nodeKey)
    if (sample === undefined) hasMissing = true
    else onValue(nodeKey, sample)
  }
  if (!hasMissing || current.users === 1 || current.isSnapshotRequested) return
  current.isSnapshotRequested = true
  channel.requestSnapshot?.(topic)
}

/** 批量订阅点位读数并返回退订函数。 */
export type SubscribePoints = (
  nodeKeys: readonly string[],
  onValue: PointValueListener,
) => Unsubscribe

/**
 * 创建绑定到指定实时通道与主题来源的点位订阅函数。
 * @param channel 实时通道接口
 * @param topicOf 返回当前订阅主题的函数，返回 null 表示暂无主题
 */
export function createPointSubscribe(
  channel: PointChannel,
  topicOf: () => string | null,
): SubscribePoints {
  return (nodeKeys, onValue) => {
    const topic = topicOf()
    if (topic === null || nodeKeys.length === 0) return () => undefined
    const wanted = new Set(nodeKeys)
    const current = topicSamples(channel, topic)
    const stop = channel.subscribe(
      topic,
      pointHandler(current, wanted, onValue),
    )
    readInitialSamples(channel, topic, current, wanted, onValue)
    let isStopped = false
    return () => {
      if (isStopped) return
      isStopped = true
      stop()
      current.users -= 1
      const topics = channelSamples.get(channel.subscribe)
      if (current.users === 0 && topics?.get(topic) === current)
        topics.delete(topic)
    }
  }
}
