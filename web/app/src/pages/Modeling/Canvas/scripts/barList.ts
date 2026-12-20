/**
 * @fileoverview 横条图视图数据构建器，按显示模式将条目折算为可直接渲染的行、参考线、标签与图例，
 * 并保持调用方传入的顺序与包含零点的统一比例尺。
 */
import type { CSSProperties } from 'vue'

import { niceNumber } from './numbers'

/** 横条语义色调。 */
export type BarTone = 'primary' | 'before' | 'dropped' | 'danger' | 'neutral'

/** 横条图展示模式。 */
export type BarListMode = 'single' | 'pairs' | 'stacked' | 'range'

/** 堆叠模式中的单个分段定义。 */
export interface BarSegment {
  readonly label: string
  readonly value: number | null
  readonly tone?: BarTone
}

/** 单行横条的输入数据项，缺失数值使用 null 表示。 */
export interface BarListItem {
  readonly name: string
  readonly value?: number | null
  readonly spread?: number | null
  readonly before?: number | null
  readonly after?: number | null
  readonly segments?: readonly BarSegment[]
  readonly low?: number | null
  readonly mid?: number | null
  readonly high?: number | null
  readonly mark?: number | null
  readonly tone?: BarTone
}

/** 竖向参考线或阈值线定义。 */
export interface BarListRule {
  readonly value: number
  readonly label: string
}

export const MAX_BAR_ROWS = 60 // 横条图最大展示行数

export const DEFAULT_PAIR_LABELS: readonly [string, string] = ['之前', '之后'] // 对比模式默认图例标签

const TRACK_REM = 28 // 标签避让估算使用的参考轨道宽度（rem）
const WIDE_REM = 0.8 // 宽字符估算宽度（rem）
const NARROW_REM = 0.5 // 窄字符估算宽度（rem）
const WIDE_FROM = 0x2e80 // 宽字符起始码位
const LABEL_CLEAR = 2 // 相邻标签最小间隔（轨道宽百分比）
const MAX_LABEL_ROW = 1 // 标签错行的最大行索引

// 堆叠分段缺省语义色轮换顺序
const STACK_TONES: readonly BarTone[] = [
  'primary',
  'dropped',
  'neutral',
  'danger',
]

/** 横条在行内的纵向带位。 */
type Band = 'full' | 'top' | 'bottom'
/** 竖向辅助线类别。 */
type RuleKind = 'zero' | 'reference' | 'threshold'
/** 图例项标识类型。 */
export type BarKeyKind = BarTone | RuleKind | 'tick' | 'dot'

/** 横条片段的水平定位样式。 */
export interface BarSpan extends CSSProperties {
  readonly left: string
  readonly width: string
}
/** 单点标记或竖线的水平定位样式。 */
export interface BarSpot extends CSSProperties {
  readonly left: string
}
/** 单行中的一个横条绘制片段。 */
export interface BarPiece {
  readonly key: string
  readonly tone: BarTone
  readonly band: Band
  readonly style: BarSpan
}
/** 可直接渲染的单行横条视图数据。 */
export interface BarRow {
  readonly key: string
  readonly name: string
  readonly pieces: readonly BarPiece[]
  readonly whisker: BarSpan | null
  readonly tick: BarSpot | null
  readonly dot: BarSpot | null
  readonly text: string
}
/** 可直接渲染的竖向参考线视图数据。 */
export interface BarRule {
  readonly key: string
  readonly kind: RuleKind
  readonly style: BarSpot
}
/** 竖向参考线对应的顶部标签视图数据。 */
export interface BarRuleLabel {
  readonly key: string
  readonly kind: RuleKind
  readonly label: string
  readonly place: 'start' | 'mid' | 'end'
  readonly row: number
  readonly style: BarSpot
}
/** 待布局的参考线条目。 */
interface Line {
  readonly kind: RuleKind
  readonly rule: BarListRule
}
/** 图例条目视图数据。 */
export interface BarKey {
  readonly key: string
  readonly kind: BarKeyKind
  readonly label: string
}
/** 横条图构建选项。 */
export interface BarListOptions {
  readonly mode: BarListMode
  readonly unit: string
  readonly pairLabels: readonly [string, string]
  readonly reference: BarListRule | null
  readonly threshold: BarListRule | null
  readonly maxItems: number
}
/** 整张横条图的视图输出。 */
export interface BarListView {
  readonly rows: readonly BarRow[]
  readonly rules: readonly BarRule[]
  readonly ruleLabels: readonly BarRuleLabel[]
  /** 标签栏占用的行数。 */
  readonly ruleRows: number
  readonly legend: readonly BarKey[]
  readonly shown: number
  readonly hidden: number
}

/**
 * 筛选出可参与计算和定标的有限数值。
 * @param values 待筛选的候选值列表
 */
function finite(values: readonly (number | null | undefined)[]): number[] {
  return values.filter(
    (value): value is number =>
      typeof value === 'number' && Number.isFinite(value),
  )
}

/**
 * 计算堆叠条目各有效分段的数值总和。
 * @param item 堆叠数据项
 */
function totalOf(item: BarListItem): number | null {
  const parts = finite((item.segments ?? []).map((part) => part.value))
  return parts.length === 0 ? null : parts.reduce((sum, one) => sum + one, 0)
}

/**
 * 提取条目在指定模式下参与比例尺定标的全部数值。
 * @param item 数据项
 * @param mode 横条图展示模式
 */
function reachOf(item: BarListItem, mode: BarListMode): number[] {
  if (mode === 'pairs') return finite([item.before, item.after])
  if (mode === 'range')
    return finite([item.low, item.mid, item.high, item.mark])
  if (mode === 'stacked') return finite([totalOf(item)])
  const [value] = finite([item.value])
  if (value === undefined) return []
  const [spread = 0] = finite([item.spread])
  return [value - Math.abs(spread), value + Math.abs(spread)]
}

/**
 * 根据展示条目与参考线构建统一的比例尺转换工具。
 * @param shown 实际展示的数据项列表
 * @param options 横条图构建选项
 */
function rulerOf(shown: readonly BarListItem[], options: BarListOptions) {
  const edges = [
    0,
    ...shown.flatMap((item) => reachOf(item, options.mode)),
    ...finite([options.reference?.value, options.threshold?.value]),
  ]
  const lo = Math.min(...edges)
  const span = Math.max(...edges) - lo
  /**
   * 将数据值换算为轨道百分比位置。
   * @param value 目标数值
   */
  const at = (value: number): number =>
    span > 0 ? ((value - lo) / span) * 100 : 0
  /**
   * 对百分比位置执行显示精度取整。
   * @param value 待取整的百分比
   */
  const round = (value: number): number => Math.round(value * 100) / 100
  /**
   * 将百分比数值格式化为样式字符串。
   * @param value 百分比数值
   */
  const px = (value: number): string => `${round(value)}%`
  /**
   * 将可空数值映射为轨道百分比位置。
   * @param value 目标数值
   */
  const place = (value: number | null | undefined): number | null => {
    const [found] = finite([value])
    return found === undefined ? null : round(at(found))
  }
  return {
    negative: lo < 0,
    span: (from: number, to: number): BarSpan => ({
      left: px(Math.min(at(from), at(to))),
      width: px(Math.abs(at(to) - at(from))),
    }),
    place,
    spot: (value: number | null | undefined): BarSpot | null => {
      const found = place(value)
      return found === null ? null : { left: `${found}%` }
    },
  }
}

/** 比例尺转换工具类型。 */
type Ruler = ReturnType<typeof rulerOf>

/**
 * 解析堆叠分段的语义色调。
 * @param part 堆叠分段定义
 * @param seat 分段序号
 */
function toneOf(part: BarSegment, seat: number): BarTone {
  return part.tone ?? STACK_TONES[seat % STACK_TONES.length] ?? 'primary'
}

/**
 * 生成从零点延伸至目标数值的横条片段。
 * @param key 片段标识
 * @param value 目标数值
 * @param tone 语义色调
 * @param band 纵向带位
 * @param ruler 比例尺工具
 */
function grown(
  key: string,
  value: number | null | undefined,
  tone: BarTone,
  band: Band,
  ruler: Ruler,
): BarPiece[] {
  const [found] = finite([value])
  return found === undefined
    ? []
    : [{ key, tone, band, style: ruler.span(0, found) }]
}

/**
 * 生成堆叠模式下各分段的横条片段列表。
 * @param item 数据项
 * @param key 行标识
 * @param ruler 比例尺工具
 */
function stacked(item: BarListItem, key: string, ruler: Ruler): BarPiece[] {
  const found: BarPiece[] = []
  let cursor = 0
  for (const [seat, part] of (item.segments ?? []).entries()) {
    const [size] = finite([part.value])
    if (size === undefined) continue
    found.push({
      key: `${key}:${part.label}`,
      tone: toneOf(part, seat),
      band: 'full',
      style: ruler.span(cursor, cursor + size),
    })
    cursor += size
  }
  return found
}

/**
 * 根据展示模式生成单行数据对应的横条片段列表。
 * @param item 数据项
 * @param key 行标识
 * @param mode 横条图展示模式
 * @param ruler 比例尺工具
 */
function piecesOf(
  item: BarListItem,
  key: string,
  mode: BarListMode,
  ruler: Ruler,
): BarPiece[] {
  if (mode === 'stacked') return stacked(item, key, ruler)
  if (mode === 'range') {
    const [low] = finite([item.low])
    const [high] = finite([item.high])
    if (low === undefined || high === undefined) return []
    const tone = item.tone ?? 'neutral'
    return [{ key, tone, band: 'full', style: ruler.span(low, high) }]
  }
  if (mode === 'pairs') {
    return [
      ...grown(`${key}:before`, item.before, 'before', 'top', ruler),
      ...grown(`${key}:after`, item.after, 'primary', 'bottom', ruler),
    ]
  }
  return grown(key, item.value, item.tone ?? 'primary', 'full', ruler)
}

/**
 * 生成单值模式的误差棒区间样式。
 * @param item 数据项
 * @param mode 横条图展示模式
 * @param ruler 比例尺工具
 */
function whiskerOf(
  item: BarListItem,
  mode: BarListMode,
  ruler: Ruler,
): BarSpan | null {
  if (mode !== 'single') return null
  const [value] = finite([item.value])
  const [spread] = finite([item.spread])
  if (value === undefined || spread === undefined || spread <= 0) return null
  return ruler.span(value - spread, value + spread)
}

/**
 * 将未定义值归一化为 null。
 * @param value 候选数值
 */
function orNull(value: number | null | undefined): number | null {
  return value ?? null
}

/**
 * 按模式提取右侧读数所需的数值片段与连接符。
 * @param item 数据项
 * @param mode 横条图展示模式
 */
function readoutOf(
  item: BarListItem,
  mode: BarListMode,
): { parts: (number | null)[]; joiner: string } {
  if (mode === 'pairs') {
    return { parts: [orNull(item.before), orNull(item.after)], joiner: ' → ' }
  }
  if (mode === 'range') {
    return { parts: [orNull(item.low), orNull(item.high)], joiner: ' ~ ' }
  }
  if (mode === 'stacked') return { parts: [totalOf(item)], joiner: '' }
  const [spread = 0] = finite([item.spread])
  const parts = [orNull(item.value)]
  return spread > 0
    ? { parts: [...parts, spread], joiner: ' ± ' }
    : { parts, joiner: '' }
}

/**
 * 格式化单行右侧的数值读数文本。
 * @param item 数据项
 * @param options 横条图构建选项
 */
function textOf(item: BarListItem, options: BarListOptions): string {
  const { parts, joiner } = readoutOf(item, options.mode)
  const body = parts.map(niceNumber).join(joiner)
  const known = finite(parts).length > 0
  return known && options.unit !== '' ? `${body} ${options.unit}` : body
}

/**
 * 为名称列表生成唯一的渲染键值。
 * @param names 原始名称列表
 */
function keyed(names: readonly string[]): string[] {
  const seen = new Map<string, number>()
  return names.map((name) => {
    const times = (seen.get(name) ?? 0) + 1
    seen.set(name, times)
    return times > 1 ? `${name}·${times}` : name
  })
}

/**
 * 收集配置中启用的参考线与阈值线列表。
 * @param options 横条图构建选项
 */
function linesOf(options: BarListOptions): Line[] {
  const found: Line[] = []
  if (options.reference !== null) {
    found.push({ kind: 'reference', rule: options.reference })
  }
  if (options.threshold !== null) {
    found.push({ kind: 'threshold', rule: options.threshold })
  }
  return found
}

/**
 * 生成对比模式的图例项。
 * @param options 横条图构建选项
 */
function pairKeys(options: BarListOptions): BarKey[] {
  const [head = '之前', tail = '之后'] = options.pairLabels
  return [
    { key: 'before', kind: 'before', label: head },
    { key: 'after', kind: 'primary', label: tail },
  ]
}

/**
 * 生成堆叠模式的图例项。
 * @param shown 实际展示的数据项列表
 */
function stackKeys(shown: readonly BarListItem[]): BarKey[] {
  const found: BarKey[] = []
  for (const item of shown) {
    for (const [seat, part] of (item.segments ?? []).entries()) {
      if (found.some((one) => one.label === part.label)) continue
      const kind = toneOf(part, seat)
      found.push({ key: `seg:${part.label}`, kind, label: part.label })
    }
  }
  return found
}

/**
 * 生成区间模式的图例项。
 * @param rows 已构建的行视图列表
 */
function rangeKeys(rows: readonly BarRow[]): BarKey[] {
  const found: BarKey[] = []
  if (rows.some((row) => row.tick !== null)) {
    found.push({ key: 'tick', kind: 'tick', label: '中位数' })
  }
  if (rows.some((row) => row.dot !== null)) {
    found.push({ key: 'dot', kind: 'dot', label: '均值' })
  }
  return found
}

/**
 * 根据展示模式生成对应的主体图例项。
 * @param shown 实际展示的数据项列表
 * @param rows 已构建的行视图列表
 * @param options 横条图构建选项
 */
function modeKeys(
  shown: readonly BarListItem[],
  rows: readonly BarRow[],
  options: BarListOptions,
): BarKey[] {
  if (options.mode === 'pairs') return pairKeys(options)
  if (options.mode === 'stacked') return stackKeys(shown)
  if (options.mode === 'range') return rangeKeys(rows)
  return []
}

/**
 * 构建横条图底部图例项（含负值时的零线提示）。
 * @param shown 实际展示的数据项列表
 * @param rows 已构建的行视图列表
 * @param options 横条图构建选项
 * @param ruler 比例尺工具
 */
function legendOf(
  shown: readonly BarListItem[],
  rows: readonly BarRow[],
  options: BarListOptions,
  ruler: Ruler,
): BarKey[] {
  const found = modeKeys(shown, rows, options)
  if (ruler.negative) found.push({ key: 'zero', kind: 'zero', label: '零线' })
  return found
}

/**
 * 估算标签文本占用的轨道宽度百分比。
 * @param text 标签文本
 */
function labelWidth(text: string): number {
  let wide = 0
  for (const glyph of text) {
    wide += (glyph.codePointAt(0) ?? 0) >= WIDE_FROM ? WIDE_REM : NARROW_REM
  }
  return (wide / TRACK_REM) * 100
}

/** 竖线标签在轨道上的横向占位与行号。 */
interface Slot {
  readonly kind: RuleKind
  readonly label: string
  readonly at: number
  readonly place: 'start' | 'mid' | 'end'
  readonly from: number
  readonly to: number
  row: number
}

/**
 * 计算竖线标签的对齐方式与横向占位区间。
 * @param line 参考线条目
 * @param at 竖线所在的轨道百分比位置
 */
function slotOf(line: Line, at: number): Slot {
  const wide = labelWidth(line.rule.label)
  const half = wide / 2
  const place = at - half < 0 ? 'start' : at + half > 100 ? 'end' : 'mid'
  const from = place === 'start' ? at : place === 'end' ? at - wide : at - half
  return {
    kind: line.kind,
    label: line.rule.label,
    at,
    place,
    from,
    to: from + wide,
    row: 0,
  }
}

/**
 * 为多个参考线标签分配避免重叠的行号并返回总行数。
 * @param slots 待排布的标签占位列表
 */
function stagger(slots: readonly Slot[]): number {
  const ends: number[] = []
  for (const slot of [...slots].sort((one, two) => one.from - two.from)) {
    const found = ends.findIndex((end) => end + LABEL_CLEAR <= slot.from)
    const seat = found >= 0 ? found : Math.min(ends.length, MAX_LABEL_ROW)
    ends[seat] = slot.to
    slot.row = seat
  }
  return Math.max(ends.length, 1)
}

/**
 * 构建所有竖向参考线对应的标签与所需行数。
 * @param options 横条图构建选项
 * @param ruler 比例尺工具
 */
function ruleLabelsOf(
  options: BarListOptions,
  ruler: Ruler,
): { labels: BarRuleLabel[]; rows: number } {
  const slots: Slot[] = []
  for (const line of linesOf(options)) {
    const at = ruler.place(line.rule.value)
    if (at !== null) slots.push(slotOf(line, at))
  }
  const rows = stagger(slots)
  const labels = slots.map((slot) => ({
    key: slot.kind,
    kind: slot.kind,
    label: slot.label,
    place: slot.place,
    row: slot.row,
    style: { left: `${slot.at}%` },
  }))
  return { labels, rows }
}

/**
 * 构建包含零线、参考线与阈值线的竖向辅助线列表。
 * @param options 横条图构建选项
 * @param ruler 比例尺工具
 */
function rulesOf(options: BarListOptions, ruler: Ruler): BarRule[] {
  const found: BarRule[] = []
  const zero = ruler.spot(0)
  if (ruler.negative && zero !== null) {
    found.push({ key: 'zero', kind: 'zero', style: zero })
  }
  for (const line of linesOf(options)) {
    const spot = ruler.spot(line.rule.value)
    if (spot !== null) {
      found.push({ key: line.kind, kind: line.kind, style: spot })
    }
  }
  return found
}

/**
 * 构建完整横条图的渲染数据及截断统计。
 * @param items 按展示顺序排列的输入数据项
 * @param options 横条图构建选项
 */
export function buildBarList(
  items: readonly BarListItem[],
  options: BarListOptions,
): BarListView {
  const limit = Math.max(1, Math.min(options.maxItems, MAX_BAR_ROWS))
  const shown = items.slice(0, limit)
  const ruler = rulerOf(shown, options)
  const names = keyed(shown.map((item) => item.name))
  const rows = shown.map((item, seat) => {
    const key = names[seat] ?? item.name
    return {
      key,
      name: item.name,
      pieces: piecesOf(item, key, options.mode, ruler),
      whisker: whiskerOf(item, options.mode, ruler),
      tick: options.mode === 'range' ? ruler.spot(item.mid) : null,
      dot: options.mode === 'range' ? ruler.spot(item.mark) : null,
      text: textOf(item, options),
    }
  })
  const marks = ruleLabelsOf(options, ruler)
  return {
    rows,
    rules: rulesOf(options, ruler),
    ruleLabels: marks.labels,
    ruleRows: marks.rows,
    legend: legendOf(shown, rows, options, ruler),
    shown: shown.length,
    hidden: items.length - shown.length,
  }
}
