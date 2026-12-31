/** @fileoverview 将分项报告载荷整理为横条列表、指标卡、基准线与摘要文字。 */
import type { BarListItem, BarListRule, BarTone } from './barList'
import { DEFAULT_PAIR_LABELS } from './barList'
import type { BlockNote } from './blockNotes'
import { notesOf, sortedNotes } from './blockNotes'
import { metricNumber, niceNumber } from './numbers'
import type { Breakdown, BreakdownItem } from './reportBlocks'
import { breakdownOf, recordOf } from './reportBlocks'
import type { StatItem } from './statCards'

export const MAX_BREAKDOWN_ITEMS = 60 // 分项展示上限。

export const TIER_SCALAR = 0 // 标量档位编号。

/** 分项数据载荷对象。 */
type Item = Record<string, unknown>

/** 分项展示视图数据。 */
export interface BreakdownView {
  readonly caption: string
  readonly isCards: boolean
  readonly isPairs: boolean
  readonly pairLabels: readonly [string, string]
  readonly cards: readonly StatItem[]
  readonly rows: readonly BarListItem[]
  readonly unit: string
  readonly reference: BarListRule | null
  readonly strayNote: string
  readonly capNote: string
  readonly summary: string
  readonly notes: readonly BlockNote[]
  readonly isEmpty: boolean
}

/** 分项附加字段。 */
interface Extra {
  readonly key: string
  readonly unit: string
  readonly kept: boolean | null
  readonly before: number | null
  readonly after: number | null
  readonly hasTruthRows: boolean
}

/**
 * 提取字符串值，非字符串返回空串。
 * @param value 待提取的原始值。
 */
function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 提取有限数值，否则返回 null。
 * @param value 待提取的原始值。
 */
function numberOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * 提取布尔保留标记，非布尔返回 null。
 * @param value 待提取的原始值。
 */
function keptOf(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

/**
 * 解析分项列表中的附加字段。
 * @param payload 分项报告载荷。
 */
function extrasOf(payload: Item): Extra[] {
  const raw = payload['items']
  const list = Array.isArray(raw) ? raw : []
  return list.map((one) => {
    const item = recordOf(one)
    return {
      key: textOf(item['key']),
      unit: textOf(item['unit']),
      kept: keptOf(item['kept']),
      before: numberOf(item['before']),
      after: numberOf(item['after']),
      hasTruthRows: 'truth_rows' in item,
    }
  })
}

/**
 * 确定双柱对照的两个标签。
 * @param scale 分项数据。
 * @param extras 分项附加字段。
 */
function pairLabelsOf(
  scale: Breakdown,
  extras: readonly Extra[],
): readonly [string, string] {
  if (extras.some((item) => item.hasTruthRows)) return ['实际占比', '预测占比']
  if (scale.label.includes('训练') && scale.label.includes('测试')) {
    return ['训练集', '测试集']
  }
  return DEFAULT_PAIR_LABELS
}

/**
 * 选取分项显示单位。
 * @param block 块级单位。
 * @param own 分项自带单位。
 */
function unitOf(block: string, own: string): string {
  return block !== '' ? block : own
}

/**
 * 获取整块统一的显示单位，不一致时返回空串。
 * @param scale 分项数据。
 * @param extras 分项附加字段。
 */
function sharedUnit(scale: Breakdown, extras: readonly Extra[]): string {
  if (scale.unit !== '') return scale.unit
  const units = new Set(extras.map((one) => one.unit))
  const [only] = [...units]
  return units.size === 1 && only !== undefined ? only : ''
}

/**
 * 计算横条的语义色调。
 * @param value 分项数值。
 * @param kept 是否保留。
 */
function toneOf(value: number | null, kept: boolean | null): BarTone {
  if (kept === false) return 'dropped'
  return value !== null && value < 0 ? 'neutral' : 'primary'
}

/**
 * 生成横条列表行数据。
 * @param scale 分项数据。
 * @param extras 分项附加字段。
 * @param isPairs 是否为双柱对照模式。
 */
function rowsOf(
  scale: Breakdown,
  extras: readonly Extra[],
  isPairs: boolean,
): BarListItem[] {
  return scale.items.map((item, seat) => {
    const extra = extras[seat]
    return {
      name: item.name,
      value: item.value,
      spread: item.spread,
      ...(isPairs
        ? { before: extra?.before ?? null, after: extra?.after ?? null }
        : {}),
      tone: toneOf(item.value, extra?.kept ?? null),
    }
  })
}

/**
 * 生成标量档指标卡列表。
 * @param scale 分项数据。
 * @param extras 分项附加字段。
 */
function cardsOf(scale: Breakdown, extras: readonly Extra[]): StatItem[] {
  return scale.items.map((item, seat) => {
    const unit = unitOf(scale.unit, extras[seat]?.unit ?? '')
    const tail = unit === '' ? '' : ` ${unit}`
    const spread = item.spread === null ? '' : ` ± ${niceNumber(item.spread)}`
    const card: StatItem = {
      key: `${seat}:${item.name}`,
      label: item.name,
      value: item.value,
    }
    return item.value === null
      ? card
      : {
          ...card,
          text: `${metricNumber(extras[seat]?.key ?? '', item.value)}${spread}${tail}`,
        }
  })
}

/**
 * 收集定标所需的全部数值端点。
 * @param scale 分项数据。
 */
function reachOf(scale: Breakdown): number[] {
  const found = [0]
  for (const item of scale.items) {
    if (item.value === null) continue
    const spread = Math.abs(item.spread ?? 0)
    found.push(item.value - spread, item.value + spread)
  }
  return found
}

/**
 * 判断基准值是否落在当前量程内。
 * @param scale 分项数据。
 */
function baselineFits(scale: Breakdown): boolean {
  const base = scale.baseline
  if (base === null) return false
  const reach = reachOf(scale)
  return base >= Math.min(...reach) && base <= Math.max(...reach)
}

/**
 * 格式化数值并附带单位。
 * @param value 待格式化数值。
 * @param unit 单位文本。
 */
function numbered(value: number | null, unit: string): string {
  const tail = value === null || unit === '' ? '' : ` ${unit}`
  return `${niceNumber(value)}${tail}`
}

/**
 * 筛选出具有有效数值的分项。
 * @param scale 分项数据。
 */
function known(scale: Breakdown): (BreakdownItem & { value: number })[] {
  const found: (BreakdownItem & { value: number })[] = []
  for (const item of scale.items) {
    if (item.value !== null) found.push({ ...item, value: item.value })
  }
  return found
}

/**
 * 找出分项中的最大值与最小值项。
 * @param scale 分项数据。
 */
function edgesOf(
  scale: Breakdown,
): { top: BreakdownItem; low: BreakdownItem } | null {
  const all = known(scale)
  const [first] = all
  if (first === undefined) return null
  let top = first
  let low = first
  for (const item of all) {
    if (item.value > top.value) top = item
    if (item.value < low.value) low = item
  }
  return { top, low }
}

/**
 * 生成缺失项数量说明文字。
 * @param blank 无法计算的项数。
 */
function blankText(blank: number): string {
  return blank === 0 ? '' : `；${blank} 项算不出来，写成「—」`
}

/**
 * 生成标量指标卡摘要文字。
 * @param scale 分项数据。
 */
function cardSummary(scale: Breakdown): string {
  const blank = scale.items.filter((item) => item.value === null).length
  const total = scale.items.length
  return blank === 0
    ? `共 ${total} 个数，一个都不缺`
    : `共 ${total} 个数，其中 ${blank} 个算不出来，写成「无定义」`
}

/**
 * 生成极值对比描述文字。
 * @param edges 最高与最低项。
 * @param unit 统一单位。
 * @param known 有效项数量。
 */
function edgeText(
  edges: { top: BreakdownItem; low: BreakdownItem },
  unit: string,
  known: number,
): string {
  const top = numbered(edges.top.value, unit)
  if (edges.top.value === edges.low.value) {
    if (known === 1) return `「${edges.top.name}」${top}`
    return `算得出来的 ${known} 项一样高，都是 ${top}`
  }
  const low = numbered(edges.low.value, unit)
  return `最高「${edges.top.name}」${top}，最低「${edges.low.name}」${low}`
}

/**
 * 生成横条图摘要文字。
 * @param scale 分项数据。
 * @param unit 统一单位。
 */
function barSummary(scale: Breakdown, unit: string): string {
  const edges = edgesOf(scale)
  const total = scale.items.length
  const blank = scale.items.filter((item) => item.value === null).length
  if (edges === null) return `共 ${total} 项，没有一项算得出来`
  const negative = scale.items.filter(
    (item) => item.value !== null && item.value < 0,
  ).length
  const minus = negative === 0 ? '' : `；${negative} 项是负的，画在零线左侧`
  const said = edgeText(edges, unit, total - blank)
  return `共 ${total} 项：${said}${minus}${blankText(blank)}`
}

/**
 * 生成基准线配置或越界说明。
 * @param scale 分项数据。
 * @param unit 统一单位。
 * @param isCards 是否为指标卡模式。
 */
function baselineOf(
  scale: Breakdown,
  unit: string,
  isCards: boolean,
): { reference: BarListRule | null; strayNote: string } {
  const base = scale.baseline
  if (base === null) return { reference: null, strayNote: '' }
  const text = numbered(base, unit)
  if (!baselineFits(scale)) {
    return {
      reference: null,
      strayNote: `基准是 ${text}，落在这批数的量程之外，没有画到轴上`,
    }
  }
  return {
    reference: isCards ? null : { value: base, label: `基准 ${text}` },
    strayNote: isCards ? `这批数的基准是 ${text}` : '',
  }
}

/**
 * 构建分项展示视图。
 * @param payload 分项报告载荷。
 * @param tier 展示档位。
 */
export function buildBreakdown(payload: Item, tier: number): BreakdownView {
  const scale = breakdownOf(payload)
  const extras = extrasOf(payload)
  const unit = sharedUnit(scale, extras)
  const isCards = tier === TIER_SCALAR
  const isPairs =
    !isCards &&
    extras.some((item) => item.before !== null || item.after !== null)
  const base = baselineOf(scale, unit, isCards)
  const isEmpty = scale.items.length === 0
  return {
    caption: scale.label,
    isCards,
    isPairs,
    pairLabels: isPairs ? pairLabelsOf(scale, extras) : DEFAULT_PAIR_LABELS,
    cards: isCards ? cardsOf(scale, extras) : [],
    rows: isCards ? [] : rowsOf(scale, extras, isPairs),
    unit,
    reference: base.reference,
    strayNote: base.strayNote,
    capNote:
      scale.items.length < MAX_BREAKDOWN_ITEMS
        ? ''
        : `已达到 ${MAX_BREAKDOWN_ITEMS} 项的展示上限，部分结果可能未包含在摘要中。`,
    summary: isEmpty
      ? ''
      : isCards
        ? cardSummary(scale)
        : barSummary(scale, unit),
    notes: sortedNotes(notesOf(payload)),
    isEmpty,
  }
}
