/** @fileoverview 历史归档（`archive`）数据源提供者，负责序列查询与请求校验。 */
import type {
  DataSourceProvider,
  HistoryQuery,
  HistoryResult,
} from '@dt/contracts'

import { refuseSubscribe } from '../capability'
import { assertRange } from '../range'
import { DataSourceError, describeError, isDataSourceError } from '../errors'

const KIND = 'archive' // 历史归档来源标识

/** 历史归档数据源依赖的外部取数接口。 */
export interface HistoryPorts {
  /** 获取指定查询条件的历史序列。 */
  fetchHistory: (query: HistoryQuery) => Promise<HistoryResult>
}

/**
 * 创建历史归档数据源提供者。
 * @param ports 外部取数接口
 */
export function createHistoryProvider(ports: HistoryPorts): DataSourceProvider {
  return {
    kind: KIND,
    subscribe: (nodeKeys) => refuseSubscribe(KIND, nodeKeys),
    readHistory: (query) => readHistory(ports, query),
  }
}

/**
 * 执行历史序列查询并将未知异常包装为统一数据源错误。
 * @param ports 外部取数接口
 * @param query 历史序列查询条件
 */
async function readHistory(
  ports: HistoryPorts,
  query: HistoryQuery,
): Promise<HistoryResult> {
  assertQuery(query)
  try {
    return await ports.fetchHistory(query)
  } catch (error) {
    if (isDataSourceError(error)) throw error
    throw new DataSourceError(
      'fetch-failed',
      `历史取数失败：${describeError(error)}`,
      { cause: error },
    )
  }
}

/**
 * 校验历史查询的点位键与时间范围参数。
 * @param query 历史序列查询条件
 */
function assertQuery(query: HistoryQuery): void {
  if (query.nodeKey.trim() === '') {
    throw new DataSourceError('invalid-query', '历史取数缺少点位身份')
  }
  assertRange(query, '历史取数')
}
