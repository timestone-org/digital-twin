/** @fileoverview 点位历史序列批量读取接口，按查询条件分组执行分桶聚合并按槽键返回结果与状态。 */
import type {
  ArchiveBindingDetail,
  CollectHistoryAggregate,
  CollectHistoryBucket,
  HistoryPoint,
} from '@dt/contracts'

import {
  resolveTrendBucket,
  TREND_BUCKET_AUTO,
  type TrendBucket,
} from '@/features/trend/trendBucket'

import { fetchPointAggregate, resolveWindow } from './pointHistories'

const NODE_KEYS_PER_CALL = 50 // 单次聚合请求的点位数量上限
const BUCKETS_PER_CALL = 190 // 单次聚合请求每点位桶数上限
const LADDER_PROBE_MS = 1 // 校验桶宽档位时使用的探针窗口长度（毫秒）
const SEGMENTS_PER_READ_CAP = 8 // 单条序列一次读取允许切分的最大段数
const DEFAULT_AGGREGATE = 'avg' // 未配置聚合档位时的默认值

/** 序列截断发生在时间窗口的哪一侧。 */
export type TruncatedSide = 'early' | 'late'

/** 单条点位序列的读取结论，区分成功（含空数据）与失败。 */
export type SeriesFetchOutcome =
  | {
      state: 'ok'
      points: readonly HistoryPoint[]
      isTruncated: boolean
      truncatedSide?: TruncatedSide
      coarsenedTo?: string
      isStale: boolean
    }
  | { state: 'error'; message: string }

/** 单条待读取的点位序列绑定请求。 */
export interface PointSeriesRequest {
  fieldKey: string
  detail: ArchiveBindingDetail
}

/** 可合并为同一批请求的点位序列分组。 */
interface PointGroup {
  timezone?: string
  fromMs: number
  toMs: number
  bucket: TrendBucket
  aggregate: string
  slots: Map<string, string[]>
}

/** 单个时间分段窗口。 */
interface Segment {
  fromMs: number
  toMs: number
}

/**
 * 批量读取点位历史序列并按槽键返回各自的读取结果，单条失败不影响其余分组。
 * @param requests 待读取的序列绑定请求列表
 * @param signal 请求取消信号
 * @param nowMs 当前时刻毫秒时间戳
 */
export async function readPointSeries(
  requests: readonly PointSeriesRequest[],
  signal?: AbortSignal,
  nowMs: number = Date.now(),
): Promise<ReadonlyMap<string, SeriesFetchOutcome>> {
  const found = new Map<string, SeriesFetchOutcome>()
  const groups = new Map<string, PointGroup>()
  for (const request of requests) {
    try {
      absorbRequest(groups, request, nowMs)
    } catch (caught) {
      found.set(request.fieldKey, {
        state: 'error',
        message: failureText(caught),
      })
    }
  }
  await Promise.all(
    [...groups.values()].map(async (group) => {
      for (const [fieldKey, outcome] of await readGroup(group, signal)) {
        found.set(fieldKey, outcome)
      }
    }),
  )
  return found
}

/**
 * 将单条序列绑定归并至匹配的查询分组中。
 * @param groups 既有分组映射表
 * @param request 待归并的序列绑定请求
 * @param nowMs 当前时刻毫秒时间戳
 */
function absorbRequest(
  groups: Map<string, PointGroup>,
  request: PointSeriesRequest,
  nowMs: number,
): void {
  const { detail, fieldKey } = request
  const bounds = resolveWindow(detail.range, nowMs, detail.timezone)
  const key = JSON.stringify([
    detail.interval ?? '',
    detail.aggregate ?? '',
    detail.timezone ?? '',
    bounds.fromMs,
    bounds.toMs,
  ])
  const group = groups.get(key) ?? {
    ...bounds,
    bucket: bucketOf(bounds.toMs - bounds.fromMs, detail.interval),
    aggregate: detail.aggregate ?? DEFAULT_AGGREGATE,
    ...(detail.timezone === undefined ? {} : { timezone: detail.timezone }),
    slots: new Map<string, string[]>(),
  }
  groups.set(key, group)
  const sharing = group.slots.get(detail.nodeKey)
  if (sharing === undefined) group.slots.set(detail.nodeKey, [fieldKey])
  else sharing.push(fieldKey)
}

/**
 * 解析查询分组应使用的桶宽档位，未指定或无法识别时选用自动档。
 * @param spanMs 窗口总长度（毫秒）
 * @param interval 配置的桶宽档位
 */
function bucketOf(spanMs: number, interval: string | undefined): TrendBucket {
  const picked =
    interval === undefined
      ? null
      : resolveTrendBucket(LADDER_PROBE_MS, interval)
  if (picked !== null && picked.value === interval) return picked
  return resolveTrendBucket(Math.max(spanMs, 1), TREND_BUCKET_AUTO)
}

/**
 * 判断指定桶宽档位在目标时间窗口下是否超出允许的分段上限。
 * @param windowMs 窗口长度（毫秒）
 * @param interval 桶宽档位写法
 */
export function isBucketOutOfReach(
  windowMs: number,
  interval: string,
): boolean {
  const spanMs = Math.max(windowMs, 1)
  const bucket = bucketOf(
    spanMs,
    interval === TREND_BUCKET_AUTO ? undefined : interval,
  )
  const perCall = bucket.ms * BUCKETS_PER_CALL
  return Math.ceil((spanMs + bucket.ms) / perCall) > SEGMENTS_PER_READ_CAP
}

/**
 * 将时间窗口按对齐后的桶网格切分为若干不超过单次桶数上限的分段。
 * @param bounds 待切分的起止窗口
 * @param bucket 桶宽规格
 * @param timezone 桶对齐使用的 IANA 时区
 */
function splitWindow(
  bounds: Segment,
  bucket: TrendBucket,
  timezone?: string,
): Segment[] {
  const spanMs = bucket.ms * BUCKETS_PER_CALL
  const found: Segment[] = []
  for (
    let start = floorToBucket(bounds.fromMs, bucket.ms, timezone);
    start < bounds.toMs && found.length <= SEGMENTS_PER_READ_CAP;
    start = floorToBucket(start + spanMs, bucket.ms, timezone)
  ) {
    const end = floorToBucket(start + spanMs, bucket.ms, timezone)
    found.push({ fromMs: start, toMs: Math.min(end, bounds.toMs) })
  }
  if (found.length === 0)
    found.push({ fromMs: bounds.fromMs, toMs: bounds.toMs })
  return found
}

/**
 * 将时间戳向下对齐至指定时区与桶宽对应的网格起点。
 * @param atMs 原始毫秒时间戳
 * @param bucketMs 桶宽（毫秒）
 * @param timezone 目标 IANA 时区
 */
function floorToBucket(
  atMs: number,
  bucketMs: number,
  timezone?: string,
): number {
  const wall =
    Math.floor((atMs + offsetAt(atMs, timezone)) / bucketMs) * bucketMs
  let candidate = wall - offsetAt(atMs, timezone)
  for (let pass = 0; pass < 2; pass += 1)
    candidate = wall - offsetAt(candidate, timezone)
  return candidate
}

/**
 * 计算指定时刻在目标时区下相对 UTC 的偏移毫秒数。
 * @param atMs 目标毫秒时间戳
 * @param timezone 目标 IANA 时区
 */
function offsetAt(atMs: number, timezone: string | undefined): number {
  if (timezone === undefined)
    return -new Date(atMs).getTimezoneOffset() * 60_000
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: timezone,
    timeZoneName: 'longOffset',
  }).formatToParts(atMs)
  const name = parts.find((part) => part.type === 'timeZoneName')?.value
  if (name === 'GMT') return 0
  const matched = /^GMT([+-])(\d{2}):(\d{2})$/.exec(name ?? '')
  if (matched === null) throw new Error(`无法解析时区偏移：${timezone}`)
  return (
    (matched[1] === '+' ? 1 : -1) *
    (Number(matched[2]) * 60 + Number(matched[3])) *
    60_000
  )
}

/** 分组读取的执行计划，包含最终桶宽、分段列表及可选降档目标。 */
interface ReadPlan {
  bucket: TrendBucket
  segments: readonly Segment[]
  coarsenedTo?: string
}

/**
 * 为查询分组生成读取计划，分段超限时整窗回退至自动档并记录降档目标。
 * @param group 待规划的查询分组
 */
function planRead(group: PointGroup): ReadPlan {
  const segments = splitWindow(group, group.bucket, group.timezone)
  if (segments.length <= SEGMENTS_PER_READ_CAP) {
    return { bucket: group.bucket, segments }
  }
  const coarse = bucketOf(group.toMs - group.fromMs, undefined)
  return {
    bucket: coarse,
    segments: splitWindow(group, coarse, group.timezone),
    coarsenedTo: coarse.value,
  }
}

/**
 * 将读取计划展开为按分段与点位批次划分的请求列表。
 * @param group 查询分组
 * @param plan 对应的读取计划
 */
function callsOf(
  group: PointGroup,
  plan: ReadPlan,
): { segment: Segment; nodeKeys: readonly string[] }[] {
  const nodeKeys = [...group.slots.keys()]
  const found: { segment: Segment; nodeKeys: readonly string[] }[] = []
  for (const segment of plan.segments) {
    for (let at = 0; at < nodeKeys.length; at += NODE_KEYS_PER_CALL) {
      found.push({
        segment,
        nodeKeys: nodeKeys.slice(at, at + NODE_KEYS_PER_CALL),
      })
    }
  }
  return found
}

/**
 * 执行单个查询分组的聚合读取，并汇总各槽键的成功或失败结果。
 * @param group 查询分组
 * @param signal 请求取消信号
 */
async function readGroup(
  group: PointGroup,
  signal?: AbortSignal,
): Promise<Map<string, SeriesFetchOutcome>> {
  const plan = planRead(group)
  const readings = new Map<string, HistoryPoint[]>()
  let isTruncated = false
  let results: CollectHistoryAggregate[]
  try {
    results = await Promise.all(
      callsOf(group, plan).map(
        async (call) =>
          await fetchPointAggregate(
            {
              nodeKeys: call.nodeKeys,
              fromMs: call.segment.fromMs,
              toMs: call.segment.toMs,
              interval: plan.bucket.value,
              aggregate: group.aggregate,
              ...(group.timezone === undefined
                ? {}
                : { timezone: group.timezone }),
            },
            signal,
          ),
      ),
    )
  } catch (caught) {
    return failGroup(group.slots, failureText(caught))
  }
  for (const result of results) {
    if (result.is_truncated) isTruncated = true
    absorbBuckets(readings, result.items)
  }
  return okGroup(group.slots, readings, isTruncated, plan.coarsenedTo)
}

/**
 * 将聚合响应桶列表按点位归入读数映射表。
 * @param readings 点位读数累积表
 * @param items 聚合响应桶列表
 */
function absorbBuckets(
  readings: Map<string, HistoryPoint[]>,
  items: readonly CollectHistoryBucket[],
): void {
  for (const item of items) {
    append(pointsOf(readings, item.node_key), {
      t: Date.parse(item.bucket_start),
      v: item.value,
    })
  }
}

/**
 * 向升序读数列表追加数据点，跳过时间戳重复或回退的点。
 * @param into 目标读数列表
 * @param point 待追加的数据点
 */
function append(into: HistoryPoint[], point: HistoryPoint): void {
  const last = into.at(-1)
  if (last !== undefined && point.t <= last.t) return
  into.push(point)
}

/**
 * 获取指定点位的读数数组，不存在时初始化并登记。
 * @param readings 点位读数映射表
 * @param nodeKey 点位标识
 */
function pointsOf(
  readings: Map<string, HistoryPoint[]>,
  nodeKey: string,
): HistoryPoint[] {
  const found = readings.get(nodeKey)
  if (found !== undefined) return found
  const fresh: HistoryPoint[] = []
  readings.set(nodeKey, fresh)
  return fresh
}

/**
 * 组装成功分组中每个槽键的序列读取结果。
 * @param slots 点位到槽键列表的映射
 * @param readings 各点位汇总的读数映射表
 * @param isTruncated 是否发生数据截断
 * @param coarsenedTo 降档后的桶宽写法
 */
function okGroup(
  slots: ReadonlyMap<string, string[]>,
  readings: Map<string, HistoryPoint[]>,
  isTruncated: boolean,
  coarsenedTo: string | undefined,
): Map<string, SeriesFetchOutcome> {
  const found = new Map<string, SeriesFetchOutcome>()
  for (const [nodeKey, fieldKeys] of slots) {
    const points = pointsOf(readings, nodeKey)
    for (const fieldKey of fieldKeys) {
      found.set(fieldKey, {
        state: 'ok',
        points,
        isTruncated: isTruncated || coarsenedTo !== undefined,
        ...(isTruncated ? { truncatedSide: 'late' as const } : {}),
        ...(coarsenedTo === undefined ? {} : { coarsenedTo }),
        isStale: false,
      })
    }
  }
  return found
}

/**
 * 为失败分组中的全部槽键生成统一的错误结果。
 * @param slots 点位到槽键列表的映射
 * @param message 错误说明文案
 */
function failGroup(
  slots: ReadonlyMap<string, string[]>,
  message: string,
): Map<string, SeriesFetchOutcome> {
  const found = new Map<string, SeriesFetchOutcome>()
  for (const fieldKeys of slots.values()) {
    for (const fieldKey of fieldKeys)
      found.set(fieldKey, { state: 'error', message })
  }
  return found
}

/**
 * 将捕获的异常对象转换为可展示的错误文本。
 * @param caught 捕获的异常值
 */
function failureText(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}
