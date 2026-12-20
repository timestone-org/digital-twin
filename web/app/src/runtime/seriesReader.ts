/** @fileoverview 分派大屏时序槽的批量历史读取，并提供单条台账序列读取入口。 */
import type {
  ArchiveBindingDetail,
  BindingDetail,
  DatasetBindingDetail,
  HistoryQuery,
  HistoryResult,
  SeriesOutcome,
  SeriesRequest,
} from '@dt/contracts'
import { DataSourceError } from '@dt/datasources'

import {
  readDatasetSeries,
  type DatasetSeriesRequest,
} from '@/api/datasetSeries'
import { readPointSeries, type PointSeriesRequest } from '@/api/pointSeries'

const UNKNOWN_DETAIL = '无法确定数据来源，请检查点位历史或台账列配置。' // 无法识别取数来源时的错误提示
const ONE_SLOT = 'one' // 单条读取请求使用的占位槽键
const NONE: ReadonlyMap<string, SeriesOutcome> = new Map() // 空查询结果复用映射

/**
 * 判断并提取点位归档取数说明。
 * @param detail 原始取数说明
 */
function archiveOf(detail: BindingDetail): ArchiveBindingDetail | null {
  return 'nodeKey' in detail && typeof detail.nodeKey === 'string'
    ? detail
    : null
}

/**
 * 判断并提取台账列取数说明。
 * @param detail 原始取数说明
 */
function datasetOf(detail: BindingDetail): DatasetBindingDetail | null {
  return 'datasetKey' in detail && typeof detail.datasetKey === 'string'
    ? detail
    : null
}

/**
 * 批量读取时序槽历史序列并按槽键合并返回结果。
 * @param requests 本轮待读取的序列请求列表
 * @param signal 用于取消请求的信号
 */
export async function readDashboardSeries(
  requests: readonly SeriesRequest[],
  signal: AbortSignal,
): Promise<ReadonlyMap<string, SeriesOutcome>> {
  const points: PointSeriesRequest[] = []
  const columns: DatasetSeriesRequest[] = []
  const found = new Map<string, SeriesOutcome>()
  for (const request of requests) {
    const archive = archiveOf(request.detail)
    if (archive !== null) {
      points.push({ fieldKey: request.fieldKey, detail: archive })
      continue
    }
    const column = datasetOf(request.detail)
    if (column === null) {
      found.set(request.fieldKey, { state: 'error', message: UNKNOWN_DETAIL })
      continue
    }
    columns.push({ fieldKey: request.fieldKey, detail: column })
  }
  const both = await Promise.all([
    points.length === 0 ? NONE : readPointSeries(points, signal),
    columns.length === 0 ? NONE : readDatasetSeries(columns, signal),
  ])
  for (const outcomes of both) {
    for (const [fieldKey, outcome] of outcomes) found.set(fieldKey, outcome)
  }
  return found
}

/**
 * 按单条查询条件读取台账列历史序列，失败时抛出数据源错误。
 * @param query 台账列标识与时间范围查询条件
 */
export async function fetchDatasetSeries(
  query: HistoryQuery,
): Promise<HistoryResult> {
  const found = await readDatasetSeries([
    {
      fieldKey: ONE_SLOT,
      detail: { datasetKey: query.nodeKey, range: query.range },
    },
  ])
  const outcome = found.get(ONE_SLOT)
  if (outcome === undefined || outcome.state === 'error') {
    throw new DataSourceError(
      'fetch-failed',
      outcome?.message ?? '台账未返回该项数据',
    )
  }
  return {
    points: [...outcome.points],
    isTruncated: outcome.isTruncated,
    isStale: outcome.isStale,
  }
}
