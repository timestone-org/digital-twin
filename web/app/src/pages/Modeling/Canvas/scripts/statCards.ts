/** @fileoverview 将评估指标映射为卡片读数和缺值说明。 */
import type { MetricSpace } from './metricBands'
import { metricHintOf, labelOf, unitOf } from './metricBands'
import { metricNumber, niceNumber } from './numbers'

/** ② 区最多摆几张卡；再多要标注截断（规格 §3.2）。 */
export const MAX_STAT_CARDS = 8

/** 算不出来的指标写这四个字，不写 0（规格 §2-P4）。 */
export const UNDEFINED_TEXT = '无定义'

/** 要摆上去的一个指标。 */
export interface StatItem {
  key: string
  /** ⚠ 留 null：算不出来的那一项显示成 0 是假数。 */
  value: number | null
  /** 覆盖 `metricBands` 查出来的中文名；空串 = 用查出来的。 */
  label?: string | undefined
  /** 已经排好版的读数（「12,480 行」这类）；给了就不再走 `niceNumber`。 */
  text?: string | undefined
  /** 指标的补充说明，比如「为什么这一项是无定义」。 */
  hint?: string | undefined
}

/** 一张卡片摆出来的样子，模板里不再做判断。 */
export interface StatCardView {
  key: string
  label: string
  /** 读数正文，走 `DtDigits` 锁宽。 */
  text: string
  unit: string
  hint: string
  /** 无定义的那几张：口径说明直接摊在卡片上，不藏进小问号。 */
  isUndefined: boolean
}

/** 一个读数印成什么。Args: item。 */
function textOf(item: StatItem, space: MetricSpace): string {
  if (item.text !== undefined && item.text !== '') return item.text
  if (item.value === null) return UNDEFINED_TEXT
  return space === 'column'
    ? niceNumber(item.value)
    : metricNumber(item.key, item.value)
}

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
 * 一组指标折成卡片，超出上限的截掉——截断由 `statCardsMore` 明说。
 * Args: items, space。
 */
export function statCardsOf(
  items: readonly StatItem[],
  space: MetricSpace = 'metric',
): StatCardView[] {
  return items.slice(0, MAX_STAT_CARDS).map((item) => cardOf(item, space))
}

/** 截断必须标注（规格 §2-P5）；没截时给空串。Args: items。 */
export function statCardsMore(items: readonly StatItem[]): string {
  if (items.length <= MAX_STAT_CARDS) return ''
  return `只列了前 ${MAX_STAT_CARDS} 项，共 ${niceNumber(items.length)} 项`
}
