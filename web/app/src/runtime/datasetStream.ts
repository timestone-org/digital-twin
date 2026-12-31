/** @fileoverview 封装基于实时通道的台账标量推送与台账变更通知订阅器。 */
import type { Unsubscribe } from '@dt/contracts'

import {
  decodeDatasetChanges,
  decodeDatasetItems,
  type DatasetChangeEvent,
  type DecodedDatasetItem,
} from './datasetFrames'
import type { TopicHandler } from './topicRegistry'

/** 台账实时订阅所需的最小通道接口。 */
export interface DatasetChannel {
  subscribe?: (topic: string, handler: TopicHandler) => () => void
}

/** 台账标量实时更新回调。 */
export type DatasetValueListener = (
  items: readonly DecodedDatasetItem[],
) => void

/** 批量订阅台账标量实时推送并返回退订函数。 */
export type SubscribeDatasetValues = (
  datasetKeys: readonly string[],
  onItems: DatasetValueListener,
) => Unsubscribe

/** 台账变更事件实时回调。 */
export type DatasetChangeListener = (
  events: readonly DatasetChangeEvent[],
) => void

/** 订阅台账数据变更通知并返回退订函数。 */
export type SubscribeDatasetChanges = (
  onEvents: DatasetChangeListener,
) => Unsubscribe

/**
 * 创建绑定到指定实时通道与主题来源的台账标量订阅函数。
 * @param channel 实时通道接口
 * @param topicOf 返回当前订阅主题的函数，返回 null 表示暂无主题
 */
export function createDatasetSubscribe(
  channel: DatasetChannel,
  topicOf: () => string | null,
): SubscribeDatasetValues {
  return (datasetKeys, onItems) => {
    const topic = topicOf()
    if (
      channel.subscribe === undefined ||
      topic === null ||
      datasetKeys.length === 0
    ) {
      return () => undefined
    }
    const wanted = new Set(datasetKeys)
    return channel.subscribe(topic, (payload) => {
      const matched = decodeDatasetItems(payload).filter((item) =>
        wanted.has(item.datasetKey),
      )
      if (matched.length > 0) onItems(matched)
    })
  }
}

/**
 * 创建绑定到指定实时通道与主题来源的台账变更事件订阅函数。
 * @param channel 实时通道接口
 * @param topicOf 返回当前订阅主题的函数，返回 null 表示暂无主题
 */
export function createDatasetChangeSubscribe(
  channel: DatasetChannel,
  topicOf: () => string | null,
): SubscribeDatasetChanges {
  return (onEvents) => {
    const topic = topicOf()
    if (channel.subscribe === undefined || topic === null) {
      return () => undefined
    }
    return channel.subscribe(topic, (payload) => {
      const events = decodeDatasetChanges(payload)
      if (events.length > 0) onEvents(events)
    })
  }
}
