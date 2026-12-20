/** @fileoverview 公开票据限定的台账最新值读取，不访问台账目录或历史接口。 */
import type { DatasetLatestValue } from './datasetLatest'
import { requestData } from './client'
import { onPlatform } from './dashboard'

/** 公开大屏台账最新值单条线形响应项。 */
export interface PublicDatasetLatestItemWire {
  dataset_key: string
  status: 'ok' | 'error'
  value: unknown
  ts: string | null
  stale_at: string | null
  message: string | null
}

/** 公开大屏台账最新值线形响应体。 */
export interface PublicDatasetLatestWire {
  items: PublicDatasetLatestItemWire[]
}

/**
 * 读取公开票据所属大屏已开放的台账最新标量值。
 * @param publicToken 公开访问票据
 * @param keys 待读取的台账列绑定键列表
 * @param signal 请求取消信号
 */
export async function readPublicDatasetLatest(
  publicToken: string,
  keys: readonly string[],
  signal: AbortSignal,
): Promise<ReadonlyMap<string, DatasetLatestValue>> {
  const result = await requestData<PublicDatasetLatestWire>(
    `/public-dashboards/${encodeURIComponent(publicToken)}/dataset-latest`,
    onPlatform({ anonymous: true, signal }),
  )
  const wanted = new Set(keys)
  const found = new Map(
    result.items
      .filter((item) => wanted.has(item.dataset_key))
      .map((item) => [item.dataset_key, latestValue(item)]),
  )
  for (const key of keys) {
    if (!found.has(key)) found.set(key, failure('公开大屏未提供该台账读数'))
  }
  return found
}

/**
 * 将单条公开台账响应项转换为最新值读数结果。
 * @param item 公开台账响应项
 */
function latestValue(item: PublicDatasetLatestItemWire): DatasetLatestValue {
  if (item.status === 'error')
    return failure(item.message ?? '公开台账读数不可用')
  const timestampMs = item.ts === null ? undefined : Date.parse(item.ts)
  const staleAtMs =
    item.stale_at === null ? undefined : Date.parse(item.stale_at)
  if ([timestampMs, staleAtMs].some(Number.isNaN))
    return failure('公开台账读数的时间格式不正确')
  return {
    slot: {
      state: 'ok',
      value: item.value,
      dependsOnRealtime: false,
      ...(timestampMs === undefined ? {} : { timestampMs }),
    },
    ...(staleAtMs === undefined ? {} : { staleAtMs }),
  }
}

/**
 * 构造错误状态的最新值结果。
 * @param message 错误说明
 */
function failure(message: string): DatasetLatestValue {
  return { slot: { state: 'error', message } }
}
