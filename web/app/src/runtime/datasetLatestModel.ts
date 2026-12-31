/** @fileoverview 台账最新值缓存的键提取、竞态合并、失败保留与槽位投影纯逻辑。 */
import type { BindingView, DatasetBindingDetail } from '@dt/contracts'
import type { BindingSlot } from '@dt/runtime'

import {
  canRetainDatasetLatest,
  type DatasetLatestValue,
} from '@/api/datasetLatest'
import type { DecodedDatasetItem } from '@/runtime/datasetFrames'
import { isCurrentCalendarDay } from '@/utils/calendarDay'

const PENDING: BindingSlot = { state: 'pending' } // 未就绪占位状态

/** 合并 WS 推送条目后的增量状态结果。 */
export interface AppliedDatasetPush {
  next: ReadonlyMap<string, DatasetLatestValue>
  matchedCount: number
  isFullCoverage: boolean
}

/**
 * 将 WS 推送的台账条目合并进当前缓存并记录各列推送序号。
 * @param items 推送帧解码得到的台账条目列表
 * @param wantedKeys 当前大屏关注的台账绑定键列表
 * @param current 当前内存中的缓存结果
 * @param keyPushSeq 各列最近一次 WS 推送序号记录表
 * @param pushSeq 本次推送递增后的序号
 */
export function applyDatasetPushItems(
  items: readonly DecodedDatasetItem[],
  wantedKeys: readonly string[],
  current: ReadonlyMap<string, DatasetLatestValue>,
  keyPushSeq: Map<string, number>,
  pushSeq: number,
): AppliedDatasetPush {
  const wanted = new Set(wantedKeys)
  const next = new Map(current)
  const covered = new Set<string>()
  for (const item of items) {
    if (!wanted.has(item.datasetKey)) continue
    next.set(item.datasetKey, item.value)
    keyPushSeq.set(item.datasetKey, pushSeq)
    covered.add(item.datasetKey)
  }
  return {
    next,
    matchedCount: covered.size,
    isFullCoverage: covered.size === wanted.size,
  }
}

/**
 * 从绑定清单提取并排序去重的台账列标识。
 * @param bindings 绑定定义列表
 */
export function datasetKeysOf(bindings: readonly BindingView[]): string[] {
  return [
    ...new Set(
      bindings.flatMap((binding) => {
        const detail = binding.detailJson
        return binding.sourceKind === 'dataset' &&
          detail !== null &&
          'datasetKey' in detail
          ? [detail.datasetKey]
          : []
      }),
    ),
  ].sort()
}

/**
 * 合并 HTTP 响应与在途期间已到达的更新 WS 推送值，防止慢响应倒退读数。
 * @param incoming 本次 HTTP 响应结果
 * @param current 当前内存中的缓存结果
 * @param keyPushSeq 各列最近一次 WS 推送的序号表
 * @param startedAtSeq 本次 HTTP 请求发起时的推送序号基线
 */
export function mergeHttpValues(
  incoming: ReadonlyMap<string, DatasetLatestValue>,
  current: ReadonlyMap<string, DatasetLatestValue>,
  keyPushSeq: ReadonlyMap<string, number>,
  startedAtSeq: number,
): ReadonlyMap<string, DatasetLatestValue> {
  const merged = new Map(incoming)
  for (const [key, seq] of keyPushSeq) {
    if (seq > startedAtSeq) {
      const pushed = current.get(key)
      if (pushed !== undefined) merged.set(key, pushed)
    }
  }
  return merged
}

/**
 * 将单列台账结果转换为可展示的绑定槽位。
 * @param result 台账最新值结果
 * @param detail 台账绑定详情
 * @param nowMs 当前判定时间戳（毫秒）
 */
export function latestSlotOf(
  result: DatasetLatestValue | undefined,
  detail: DatasetBindingDetail | undefined,
  nowMs: number,
): BindingSlot {
  if (result === undefined) return PENDING
  const { slot, staleAtMs } = result
  const dayGuard = guardCalendarDay(slot, detail, nowMs)
  if (dayGuard !== null) return dayGuard
  return slot.state === 'ok' && staleAtMs !== undefined && nowMs > staleAtMs
    ? { ...slot, isStale: true }
    : slot
}

/**
 * 校验当日窗口绑定值是否属于当前自然日。
 * @param slot 待校验的绑定槽位
 * @param detail 台账绑定详情
 * @param nowMs 当前判定时间戳（毫秒）
 */
function guardCalendarDay(
  slot: BindingSlot,
  detail: DatasetBindingDetail | undefined,
  nowMs: number,
): BindingSlot | null {
  if (detail?.range.lastWindow !== 'today' || slot.state !== 'ok') return null
  try {
    return slot.timestampMs !== undefined &&
      isCurrentCalendarDay(slot.timestampMs, nowMs, detail.timezone)
      ? null
      : { state: 'ok', value: null, dependsOnRealtime: false }
  } catch {
    return { state: 'error', message: '当日台账绑定的时区无效' }
  }
}

/**
 * 为请求失败的台账列生成统一错误结果映射。
 * @param keys 请求的台账列标识列表
 * @param caught 捕获的异常
 */
export function failedDatasetValues(
  keys: readonly string[],
  caught: unknown,
): ReadonlyMap<string, DatasetLatestValue> {
  const message = caught instanceof Error ? caught.message : String(caught)
  return new Map(
    keys.map((key) => [
      key,
      {
        slot: { state: 'error', message },
        canRetain: canRetainDatasetLatest(caught),
      },
    ]),
  )
}

/**
 * 在允许保留时将失败列回退为标明陈旧的上次成功值。
 * @param next 本次刷新结果映射
 * @param previous 上次缓存结果映射
 */
export function retainLastDatasetValues(
  next: ReadonlyMap<string, DatasetLatestValue>,
  previous: ReadonlyMap<string, DatasetLatestValue>,
): ReadonlyMap<string, DatasetLatestValue> {
  return new Map(
    [...next].map(([key, result]) => {
      const old = previous.get(key)
      return [
        key,
        result.slot.state === 'error' &&
        result.canRetain === true &&
        old?.slot.state === 'ok'
          ? { ...old, slot: { ...old.slot, isStale: true } }
          : result,
      ]
    }),
  )
}
