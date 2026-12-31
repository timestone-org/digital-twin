/** @fileoverview 解码实时点位推送帧条目并生成大屏、公开大屏及采集源订阅主题。 */
import type {
  PointQuality,
  PointReadingSample,
  PointSample,
} from '@dt/contracts'
import { POINT_QUALITIES } from '@dt/contracts'

/** 解码后的点位标识与读数样本。 */
export interface DecodedPoint {
  nodeKey: string
  sample: PointSample
}

/**
 * 判断未知值是否为普通键值对象。
 * @param value 待检查的值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 将原始质量值规范化为已知质量等级，无法识别时回退为不确定。
 * @param raw 原始质量字段值
 */
function toQuality(raw: unknown): PointQuality {
  return POINT_QUALITIES.find((quality) => quality === raw) ?? 'uncertain'
}

/**
 * 解码包含有效值或最后已知值的点位读数条目。
 * @param item 原始推送条目对象
 * @param state 读数状态
 */
function decodeReading(
  item: Record<string, unknown>,
  state: PointReadingSample['state'],
): PointReadingSample | null {
  if (!('value' in item) || item.value === undefined) {
    return null
  }
  const timestampMs = item.timestampMs
  if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs)) {
    return null
  }
  return {
    state,
    value: item.value,
    timestampMs,
    quality: toQuality(item.quality),
    ...(state === 'stale' && typeof item.errorMessage === 'string'
      ? { errorMessage: item.errorMessage }
      : {}),
  }
}

/**
 * 解码单条点位推送条目；形状不合法时返回 null。
 * @param item 原始推送条目
 */
export function decodePointItem(item: unknown): DecodedPoint | null {
  if (!isRecord(item)) return null
  const nodeKey = item.nodeKey
  const state = item.state
  if (typeof nodeKey !== 'string' || nodeKey === '') return null
  if (state === 'error') {
    const reason = item.errorMessage
    return {
      nodeKey,
      sample: {
        state: 'error',
        errorMessage:
          typeof reason === 'string' && reason.trim() !== ''
            ? reason
            : '点位取不到值',
      },
    }
  }
  if (state !== 'ok' && state !== 'stale') return null
  const sample = decodeReading(item, state)
  return sample === null ? null : { nodeKey, sample }
}

/**
 * 解码整帧点位载荷中的所有合法条目。
 * @param payload 推送帧载荷
 */
export function decodePointItems(payload: unknown): DecodedPoint[] {
  if (!isRecord(payload)) return []
  const items = payload.items
  if (!Array.isArray(items)) return []
  const decoded: DecodedPoint[] = []
  for (const item of items) {
    const one = decodePointItem(item)
    if (one !== null) decoded.push(one)
  }
  return decoded
}

/**
 * 生成指定大屏的实时推送主题名。
 * @param dashboardId 大屏标识
 */
export function dashboardTopic(dashboardId: string): string {
  return `dashboard:${dashboardId}`
}

/**
 * 生成公开大屏的实时推送主题名。
 * @param publicToken 公开访问令牌
 */
export function publicTopic(publicToken: string): string {
  return `public:${publicToken}`
}

/**
 * 生成采集数据源的实时推送主题名。
 * @param sourceId 数据源标识
 */
export function collectTopic(sourceId: string): string {
  return `collect:${sourceId}`
}
