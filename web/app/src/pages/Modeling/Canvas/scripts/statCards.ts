/** @fileoverview 将评估指标映射为卡片读数和缺值说明。 */
import type { MetricSpace } from './metricBands'
import { metricHintOf, labelOf, unitOf } from './metricBands'
import { metricNumber, niceNumber } from './numbers'

export const MAX_STAT_CARDS = 8 // 指标卡最大展示数量

export const UNDEFINED_TEXT = '无定义' // 缺值指标的显示文案

/** 待转换的单个指标项。 */
export interface StatItem {
  key: string
  /** 指标数值；缺失时为空。 */
  value: number | null
  /** 自定义显示名称。 */
  label?: string | undefined
  /** 预格式化读数文本。 */
  text?: string | undefined
  /** 指标补充说明。 */
  hint?: string | undefined
}

/** 指标卡展示视图数据。 */
export interface StatCardView {
  key: string
  label: string
  /** 格式化后的读数正文。 */
  text: string
  unit: string
  hint: string
  /** 指标是否处于无定义状态。 */
  isUndefined: boolean
}

/**
 * 格式化单个指标的显示读数。
 * @param item 指标项
 * @param space 指标命名空间
 */
function textOf(item: StatItem, space: MetricSpace): string {
  if (item.text !== undefined && item.text !== '') return item.text
  if (item.value === null) return UNDEFINED_TEXT
  return space === 'column'
    ? niceNumber(item.value)
    : metricNumber(item.key, item.value)
}

/**
 * 将单个指标项转换为卡片视图。
 * @param item 指标项
 * @param space 指标命名空间
 */
function cardOf(item: StatItem, space: MetricSpace): StatCardView {
  const isUndefined = item.value === null && item.text === undefined
  const hint = item.hint || metricHintOf(item.key, space)
  return {
    key: item.key,
    label:
      item.label !== undefined && item.label !== ''
        ? item.label
        : labelOf(item.key, space),
    text: textOf(item, space),
    unit: isUndefined ? '' : unitOf(item.key, space),
    hint,
    isUndefined,
  }
}

/**
 * 将指标列表转换为上限内的卡片视图数组。
 * @param items 指标项列表
 * @param space 指标命名空间
 */
export function statCardsOf(
  items: readonly StatItem[],
  space: MetricSpace = 'metric',
): StatCardView[] {
  return items.slice(0, MAX_STAT_CARDS).map((item) => cardOf(item, space))
}

/**
 * 生成指标数量超出上限时的截断提示文案。
 * @param items 指标项列表
 */
export function statCardsMore(items: readonly StatItem[]): string {
  if (items.length <= MAX_STAT_CARDS) return ''
  return `共 ${niceNumber(items.length)} 项，仅显示前 ${MAX_STAT_CARDS} 项`
}
