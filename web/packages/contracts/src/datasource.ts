/**
 * @fileoverview 点位读数与批量序列读取的类型契约，定义采样状态、订阅回调与时序槽批量读取接口。
 */
import type { BindingDetail, HistoryPoint } from './binding'

// 协议无关的点位质量等级
export const POINT_QUALITIES = ['good', 'uncertain', 'bad'] as const
/** 点位质量等级。 */
export type PointQuality = (typeof POINT_QUALITIES)[number]

// 点位读数状态（正常、陈旧或错误）
export const POINT_STATES = ['ok', 'stale', 'error'] as const
/** 点位读数状态。 */
export type PointState = (typeof POINT_STATES)[number]

/** 包含有效值或最后读数的点位采样。 */
export interface PointReadingSample {
  state: 'ok' | 'stale'
  /** 点位读数值。 */
  value: unknown
  /** 采样时刻（UTC 毫秒）。 */
  timestampMs: number
  quality: PointQuality
  /** 最后读数被标为陈旧的原因。 */
  errorMessage?: string
}

/** 读取失败的点位采样。 */
export interface PointErrorSample {
  state: 'error'
  errorMessage: string
}

/** 一个点位的一次读数采样。 */
export type PointSample = PointReadingSample | PointErrorSample

/** 取消订阅函数。 */
export type Unsubscribe = () => void

/**
 * 收到新点位采样时的回调。
 * @param nodeKey 点位标识
 * @param sample 点位采样结果
 */
export type PointValueListener = (nodeKey: string, sample: PointSample) => void

/** 单条时序槽的读取请求。 */
export interface SeriesRequest {
  /** 槽位键。 */
  fieldKey: string
  /** 绑定取数说明。 */
  detail: BindingDetail
}

/** 单条时序槽的读取结果。 */
export type SeriesOutcome =
  | {
      state: 'ok'
      /** 按时刻升序排列的历史点。 */
      points: readonly HistoryPoint[]
      /** 窗内数据是否因上限被截断。 */
      isTruncated: boolean
      /** 发生截断时被丢弃的一侧。 */
      truncatedSide?: 'early' | 'late'
      /** 数据是否来自陈旧或降级路径。 */
      isStale: boolean
    }
  | { state: 'error'; message: string }

/**
 * 批量读取多条序列，返回值以 `SeriesRequest.fieldKey` 为键。
 * @param requests 本轮待读取的序列请求列表
 * @param signal 用于中止本次请求的信号
 */
export type SeriesReader = (
  requests: readonly SeriesRequest[],
  signal: AbortSignal,
) => Promise<ReadonlyMap<string, SeriesOutcome>>
