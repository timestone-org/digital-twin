/** @fileoverview 历史与台账查询共用的时间窗及条数上限校验函数。 */
import type { HistoryQuery } from '@dt/contracts'

import { DataSourceError } from './errors'

/**
 * 校验查询时间窗顺序及条数上限合法性。
 * @param query 历史序列查询条件
 * @param label 错误提示中的来源名称
 */
export function assertRange(query: HistoryQuery, label: string): void {
  const { fromMs, toMs, limit } = query.range
  if (fromMs !== undefined && toMs !== undefined && fromMs > toMs) {
    throw new DataSourceError(
      'invalid-query',
      `${label}的时间窗左右颠倒：${fromMs} > ${toMs}`,
    )
  }
  if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) {
    throw new DataSourceError(
      'invalid-query',
      `${label}的 limit 必须是正整数，收到 ${limit}`,
    )
  }
}
