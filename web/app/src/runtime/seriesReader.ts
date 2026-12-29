/** @fileoverview 分派并微批合并大屏时序槽的历史读取，提供单条台账序列读取入口。 */
import type {
  ArchiveBindingDetail,
  BindingDetail,
  DatasetBindingDetail,
  HistoryQuery,
  HistoryResult,
  SeriesOutcome,
  SeriesRequest,
} from '@dt/contracts'

import {
  readDatasetSeries,
  type DatasetSeriesRequest,
} from '@/api/datasetSeries'
import { readPointSeries, type PointSeriesRequest } from '@/api/pointSeries'
import { DataSourceError } from '@/runtime/dataSourceError'

const UNKNOWN_DETAIL = '无法确定数据来源，请检查点位历史或台账列配置。' // 无法识别取数来源时的错误提示
const ONE_SLOT = 'one' // 单条读取请求使用的占位槽键
const SCOPE_SEP = '\u0001' // 微批归并键分隔符
const NONE: ReadonlyMap<string, SeriesOutcome> = new Map() // 空查询结果复用映射

/** 排队等待微批合并的单次调用条目。 */
interface PendingCall {
  requests: readonly SeriesRequest[]
  signal: AbortSignal
  resolve: (value: ReadonlyMap<string, SeriesOutcome>) => void
  reject: (reason: unknown) => void
}

let pendingCalls: PendingCall[] = []
let isFlushScheduled = false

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
 * 构造表示请求被中止的异常对象。
 * @param signal 已触发中止的取消信号
 */
function abortReasonOf(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException('请求已取消', 'AbortError')
}

/**
 * 实际执行一批合并后的点位与台账历史读取。
 * @param requests 本批待读取的序列请求列表
 * @param signal 请求取消信号
 */
async function executeBatch(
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
 * 为多个并存调用构造共享中止控制器，仅当全部调用取消时才中止底层请求。
 * @param calls 同一微批中的活跃调用列表
 */
function sharedAbortController(calls: readonly PendingCall[]): {
  controller: AbortController
  cleanup: () => void
} {
  const controller = new AbortController()
  let remaining = calls.length
  const listeners: (() => void)[] = []
  for (const call of calls) {
    /** 单个调用取消时立即拒绝其自身并在全部取消后中止底层请求。 */
    const onAbort = (): void => {
      remaining -= 1
      call.reject(abortReasonOf(call.signal))
      if (remaining <= 0) controller.abort(abortReasonOf(call.signal))
    }
    call.signal.addEventListener('abort', onAbort, { once: true })
    listeners.push(() => call.signal.removeEventListener('abort', onAbort))
  }
  return {
    controller,
    cleanup: () => {
      for (const remove of listeners) remove()
    },
  }
}

/** 冲刷当前微任务内积累的全部跨组件时序请求。 */
function flushPending(): void {
  isFlushScheduled = false
  const batch = pendingCalls
  pendingCalls = []
  const active: PendingCall[] = []
  for (const call of batch) {
    if (call.signal.aborted) {
      call.reject(abortReasonOf(call.signal))
    } else {
      active.push(call)
    }
  }
  if (active.length === 0) return
  if (active.length === 1) {
    const [only] = active
    if (only === undefined) return
    void executeBatch(only.requests, only.signal).then(
      only.resolve,
      only.reject,
    )
    return
  }
  const merged: SeriesRequest[] = []
  active.forEach((call, index) => {
    for (const request of call.requests) {
      merged.push({
        fieldKey: `${index}${SCOPE_SEP}${request.fieldKey}`,
        detail: request.detail,
      })
    }
  })
  const { controller, cleanup } = sharedAbortController(active)
  void executeBatch(merged, controller.signal)
    .then((outcomes) => {
      cleanup()
      active.forEach((call, index) => {
        if (call.signal.aborted) return
        const slice = new Map<string, SeriesOutcome>()
        for (const request of call.requests) {
          const outcome = outcomes.get(
            `${index}${SCOPE_SEP}${request.fieldKey}`,
          )
          if (outcome !== undefined) slice.set(request.fieldKey, outcome)
        }
        call.resolve(slice)
      })
    })
    .catch((error: unknown) => {
      cleanup()
      for (const call of active) {
        if (!call.signal.aborted) call.reject(error)
      }
    })
}

/**
 * 批量读取时序槽历史序列并在同一微任务内自动跨组件合并去重。
 * @param requests 本轮待读取的序列请求列表
 * @param signal 用于取消请求的信号
 */
export function readDashboardSeries(
  requests: readonly SeriesRequest[],
  signal: AbortSignal,
): Promise<ReadonlyMap<string, SeriesOutcome>> {
  if (signal.aborted) return Promise.reject(abortReasonOf(signal))
  if (requests.length === 0) return Promise.resolve(new Map())
  return new Promise<ReadonlyMap<string, SeriesOutcome>>((resolve, reject) => {
    pendingCalls.push({ requests, signal, resolve, reject })
    if (!isFlushScheduled) {
      isFlushScheduled = true
      queueMicrotask(flushPending)
    }
  })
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
