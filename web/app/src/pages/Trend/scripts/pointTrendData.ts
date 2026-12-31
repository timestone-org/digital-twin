/** @fileoverview 点位历史趋势数据转换、重名区分与批量聚合读数查询工具。 */
import type { CollectPoint, HistoryPoint } from '@dt/contracts'

import { fetchPointAggregate } from '@/api/pointHistories'
import {
  holdBucketValues,
  resolveTrendBucket,
  type TrendBucket,
} from '@/features/trend/trendBucket'
import type { TrendItem } from '@/features/trend/trendSeries'

/**
 * 将采集点位转换为趋势勾选列表项。
 * @param point 采集点位信息
 */
export function toTrendItem(point: CollectPoint): TrendItem {
  const unit = point.unit === null ? '' : `（${point.unit}）`
  const mark = point.archive_enabled ? '' : ' · 当前未记录历史'
  return {
    key: point.node_key,
    sourceId: point.source_id,
    label: `${point.name}${unit}${mark}`,
    unit: point.unit ?? '',
    isDrawable: point.archive_enabled,
    holdMs: point.archive_max_interval_ms,
  }
}

/**
 * 为同名点位附加数据源名称与标识后缀以保证标签唯一。
 * @param items 趋势项列表
 * @param sourceName 根据数据源 ID 获取名称的函数
 */
export function distinctPointLabels(
  items: readonly TrendItem[],
  sourceName: (id: string) => string,
): TrendItem[] {
  const labeled = items.map((item) => {
    const name = item.sourceId ? sourceName(item.sourceId) : ''
    return name ? { ...item, label: name + ' / ' + item.label } : item
  })
  const shortLabels = disambiguate(labeled, (item) => {
    const [id = '', code = ''] = item.key.split(':')
    return id.slice(-6) + ' · ' + code
  })
  return disambiguate(shortLabels, (item) => item.key)
}

/**
 * 对标签重复的项追加后缀以消除重名。
 * @param items 趋势项列表
 * @param suffix 生成区分后缀的函数
 */
function disambiguate(
  items: readonly TrendItem[],
  suffix: (item: TrendItem) => string,
): TrendItem[] {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const item of items) {
    if (seen.has(item.label)) duplicates.add(item.label)
    seen.add(item.label)
  }
  return items.map((item) =>
    duplicates.has(item.label)
      ? { ...item, label: item.label + ' · ' + suffix(item) }
      : item,
  )
}

/** 单个点位在查询窗口内的读数序列。 */
export interface OnePointReading {
  key: string
  points: HistoryPoint[]
}

/** 批量查询分桶读数的结果。 */
export interface PointReadings {
  readings: OnePointReading[]
  bucket: TrendBucket
  /** 结果是否因达到上限而被截断。 */
  isTruncated: boolean
}

/** 分桶读数查询参数。 */
export interface PointQuery {
  wanted: readonly TrendItem[]
  fromMs: number
  toMs: number
  aggregate: string
  /** 聚合间隔标识。 */
  interval: string
}

/**
 * 批量查询一组点位在指定时间窗口内的分桶聚合读数。
 * @param query 点位列表、时间窗口、聚合方式与聚合间隔
 * @param signal 可选的取消信号
 */
export async function readPointReadings(
  query: PointQuery,
  signal?: AbortSignal,
): Promise<PointReadings> {
  const { wanted, fromMs, toMs, aggregate, interval } = query
  const bucket = resolveTrendBucket(toMs - fromMs, interval)
  const result = await fetchPointAggregate(
    {
      nodeKeys: wanted.map((item) => item.key),
      fromMs,
      toMs,
      interval: bucket.value,
      aggregate,
    },
    signal,
  )
  const grouped = new Map<string, HistoryPoint[]>(
    wanted.map((item) => [item.key, []]),
  )
  for (const one of result.items) {
    grouped.get(one.node_key)?.push({
      t: Date.parse(one.bucket_start),
      v: one.value,
    })
  }
  const canHold = aggregate !== 'count' && aggregate !== 'sum'
  return {
    readings: wanted.map((item) => ({
      key: item.key,
      points: holdBucketValues(grouped.get(item.key) ?? [], {
        bucketMs: bucket.ms,
        holdMs: canHold ? item.holdMs : 0,
        toMs,
      }),
    })),
    bucket,
    isTruncated: result.is_truncated,
  }
}
