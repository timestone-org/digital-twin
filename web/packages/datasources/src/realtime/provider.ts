/**
 * @fileoverview 实时点位（`opcua`）数据源 provider，通过注入的端口提供点位订阅与可选历史查询能力。
 */
import type {
  DataSourceProvider,
  HistoryQuery,
  HistoryResult,
  PointValueListener,
  Unsubscribe,
} from '@dt/contracts'

import { refuseHistory } from '../capability'

const KIND = 'opcua' // 实时点位数据源类型标识

/** 应用壳注入的实时点位端口定义。 */
export interface RealtimePorts {
  /** 订阅指定点位并接收值变更，返回退订函数。 */
  subscribe: (
    nodeKeys: readonly string[],
    onValue: PointValueListener,
  ) => Unsubscribe
  /** 可选的历史序列查询能力；未提供时历史查询会被拒绝。 */
  readHistory?: (query: HistoryQuery) => Promise<HistoryResult>
}

/**
 * 创建实时点位数据源 provider。
 * @param ports 应用壳注入的订阅与可选历史查询端口
 */
export function createRealtimeProvider(
  ports: RealtimePorts,
): DataSourceProvider {
  return {
    kind: KIND,
    subscribe: (nodeKeys, onValue) => subscribeOnce(ports, nodeKeys, onValue),
    readHistory: (query) => {
      const read = ports.readHistory
      return read === undefined ? refuseHistory(KIND) : read(query)
    },
  }
}

/**
 * 去重订阅点位并返回幂等的退订函数。
 * @param ports 实时点位端口
 * @param nodeKeys 待订阅的点位键列表
 * @param onValue 点位值变更回调
 */
function subscribeOnce(
  ports: RealtimePorts,
  nodeKeys: readonly string[],
  onValue: PointValueListener,
): Unsubscribe {
  const keys = [...new Set(nodeKeys)]
  if (keys.length === 0) return () => undefined
  const stop = ports.subscribe(keys, onValue)
  const state = { stopped: false }
  return () => {
    if (state.stopped) return
    state.stopped = true
    stop()
  }
}
