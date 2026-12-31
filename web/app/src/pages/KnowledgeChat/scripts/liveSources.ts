/** @fileoverview 会话内共享的实时数据源订阅与点位快照缓存。 */
import type { InjectionKey } from 'vue'
import type { PointSample } from '@dt/contracts'
import { decodePointItems } from '@/runtime/pointFrames'
import type { TopicHandler } from '@/runtime/topicRegistry'
import type { useRealtimeChannel } from '@/composables/useRealtimeChannel'

/** 实时通信通道实例类型。 */
type Channel = ReturnType<typeof useRealtimeChannel>
/** 点位采样数据及本地接收时刻。 */
interface Receipt {
  sample: PointSample
  receivedAtMs: number
}
/** 点位更新或通道异常回调函数。 */
type Listener = (receipt: Receipt | undefined, error?: string) => void
/** 单个数据源的订阅状态、监听者与采样缓存。 */
interface Source {
  samples: Map<string, Receipt>
  listeners: Map<Listener, string>
  stop: () => void
  resume: () => void
}
/** 实时数据源共享订阅管理器契约。 */
export interface LiveSources {
  subscribe: (
    channel: Channel,
    sourceId: string,
    key: string,
    listener: Listener,
  ) => () => void
  clearSamples: () => void
  dispose: () => void
}
// 会话级实时数据源管理器注入键
export const LIVE_SOURCES: InjectionKey<LiveSources> =
  Symbol('chat-live-sources')
const MAX_CACHED_POINTS = 2000 // 单数据源缓存点位上限

/** 创建会话内共享的实时数据源订阅管理器。 */
export function createLiveSources(): LiveSources {
  const sources = new Map<string, Source>()
  return {
    /**
     * 订阅指定数据源下的点位更新并返回取消订阅函数。
     * @param channel 实时通信通道
     * @param sourceId 数据源标识
     * @param key 点位唯一键
     * @param listener 点位更新监听回调
     */
    subscribe(channel, sourceId, key, listener) {
      if (!key.startsWith(`${sourceId}:`))
        throw new Error('点位身份与数据源不一致')
      const entry = sources.get(sourceId) ?? createSource(channel, sourceId)
      sources.set(sourceId, entry)
      entry.resume()
      entry.listeners.set(listener, key)
      listener(entry.samples.get(key))
      return () => {
        entry.listeners.delete(listener)
        if (entry.listeners.size > 0) return
        entry.stop()
        sources.delete(sourceId)
      }
    },
    /** 清空所有数据源的缓存采样并通知监听者。 */
    clearSamples() {
      for (const source of sources.values()) {
        source.samples.clear()
        for (const notify of source.listeners.keys()) notify(undefined)
      }
    },
    /** 释放全部数据源订阅并清空缓存。 */
    dispose() {
      for (const source of sources.values()) source.stop()
      sources.clear()
    },
  }
}

/**
 * 建立指定数据源的订阅会话并维护点位采样快照。
 * @param channel 实时通信通道
 * @param sourceId 数据源标识
 */
function createSource(channel: Channel, sourceId: string): Source {
  let isUnavailable = false
  const entry: Source = {
    samples: new Map(),
    listeners: new Map(),
    stop: () => undefined,
    resume: () => {
      if (!isUnavailable) return
      entry.stop()
      entry.stop = channel.subscribe(`collect:${sourceId}`, handler)
      isUnavailable = false
    },
  }
  /**
   * 处理数据源推送帧并分发给对应点位监听者。
   * @param payload 推送的原始载荷
   */
  const handler: TopicHandler = (payload) => {
    for (const one of decodePointItems(payload)) {
      if (!one.nodeKey.startsWith(`${sourceId}:`)) continue
      const receipt = { sample: one.sample, receivedAtMs: Date.now() }
      entry.samples.set(one.nodeKey, receipt)
      for (const [notify, nodeKey] of entry.listeners) {
        if (nodeKey === one.nodeKey) notify(receipt)
      }
    }
    capSamples(entry)
  }
  handler.onUnavailable = (message) => {
    isUnavailable = true
    entry.samples.clear()
    for (const notify of entry.listeners.keys()) notify(undefined, message)
  }
  entry.stop = channel.subscribe(`collect:${sourceId}`, handler)
  return entry
}

/**
 * 按上限裁剪未被监听的历史点位采样缓存。
 * @param entry 数据源状态条目
 */
function capSamples(entry: Source): void {
  const watching = new Set(entry.listeners.values())
  for (const key of entry.samples.keys()) {
    if (entry.samples.size <= MAX_CACHED_POINTS) return
    if (!watching.has(key)) entry.samples.delete(key)
  }
}
