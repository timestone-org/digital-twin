/** @fileoverview 数据台账（`dataset`）数据源提供者，负责序列查询与请求校验。 */
import type {
  DataSourceProvider,
  HistoryQuery,
  HistoryResult,
} from '@dt/contracts'
import { parseDatasetBindingKey } from '@dt/contracts'

import { refuseSubscribe } from '../capability'
import { assertRange } from '../range'
import { DataSourceError, describeError, isDataSourceError } from '../errors'

const KIND = 'dataset' // 数据台账来源标识

/** 数据台账数据源依赖的外部取数接口。 */
export interface DatasetPorts {
  /** 获取指定查询条件的数据台账序列。 */
  fetchSeries: (query: HistoryQuery) => Promise<HistoryResult>
}

/**
 * 创建数据台账数据源提供者。
 * @param ports 外部取数接口
 */
export function createDatasetProvider(ports: DatasetPorts): DataSourceProvider {
  return {
    kind: KIND,
    subscribe: (nodeKeys) => refuseSubscribe(KIND, nodeKeys),
    readHistory: (query) => readHistory(ports, query),
  }
}

/**
 * 执行台账序列查询并将未知异常包装为统一数据源错误。
 * @param ports 外部取数接口
 * @param query 历史序列查询条件
 */
async function readHistory(
  ports: DatasetPorts,
  query: HistoryQuery,
): Promise<HistoryResult> {
  assertQuery(query)
  try {
    return await ports.fetchSeries(query)
  } catch (error) {
    if (isDataSourceError(error)) throw error
    throw new DataSourceError(
      'fetch-failed',
      `台账取数失败：${describeError(error)}`,
      { cause: error },
    )
  }
}

/**
 * 校验台账列身份键与时间范围参数。
 * @param query 历史序列查询条件
 */
function assertQuery(query: HistoryQuery): void {
  if (parseDatasetBindingKey(query.nodeKey) === null) {
    throw new DataSourceError(
      'invalid-query',
      `不是台账列身份（应形如 ds:台账编码:列标识）：${query.nodeKey}`,
    )
  }
  assertRange(query, '台账取数')
}
