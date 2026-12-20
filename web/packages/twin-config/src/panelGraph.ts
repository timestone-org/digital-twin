/** @fileoverview 信息牌图形字段的量程判断、归一化占比与阈值色档语义。 */
import { toFiniteNumber } from './sanitize'
import { TWIN_PANEL_FIELD_KINDS } from './types'
import type {
  TwinPanelField,
  TwinPanelFieldKind,
  TwinPanelLevel,
  TwinPanelTone,
} from './types'

// 需要量程配置的字段画法
const KINDS_WITH_RANGE: readonly TwinPanelFieldKind[] = [
  'bar',
  'gauge',
  'sparkline',
  'bars',
]

// 需要历史序列的字段画法
const KINDS_WITH_SERIES: readonly TwinPanelFieldKind[] = ['sparkline', 'bars']

/**
 * 判断字段画法是否需要量程配置。
 * @param kind 字段画法
 */
export function panelKindUsesRange(kind: TwinPanelFieldKind): boolean {
  return KINDS_WITH_RANGE.includes(kind)
}

/**
 * 判断字段画法是否需要历史序列。
 * @param kind 字段画法
 */
export function panelKindUsesSeries(kind: TwinPanelFieldKind): boolean {
  return KINDS_WITH_SERIES.includes(kind)
}

export const PANEL_FIELD_KINDS = TWIN_PANEL_FIELD_KINDS // 全部字段画法（按展示顺序）

/**
 * 计算字段有效量程跨度；上限不大于下限时返回 null。
 * @param field 信息牌字段配置
 */
export function panelFieldSpan(field: TwinPanelField): number | null {
  const span = field.max - field.min
  return span > 0 ? span : null
}

/**
 * 计算读数在量程内的归一化占比并限制在 0 到 1 之间。
 * @param field 信息牌字段配置
 * @param value 实时读数
 */
export function panelFieldRatio(
  field: TwinPanelField,
  value: unknown,
): number | null {
  const span = panelFieldSpan(field)
  const reading = toFiniteNumber(value)
  if (span === null || reading === null) return null
  return Math.min(1, Math.max(0, (reading - field.min) / span))
}

/**
 * 计算读数命中的阈值色档，取满足条件的最高阈值档位；无命中时返回 null。
 * @param field 信息牌字段配置
 * @param value 实时读数
 */
export function panelFieldTone(
  field: TwinPanelField,
  value: unknown,
): TwinPanelTone | null {
  const reading = toFiniteNumber(value)
  if (reading === null) return null
  let hit: TwinPanelLevel | null = null
  for (const level of field.levels) {
    if (reading >= level.at && (hit === null || level.at > hit.at)) hit = level
  }
  return hit?.tone ?? null
}
