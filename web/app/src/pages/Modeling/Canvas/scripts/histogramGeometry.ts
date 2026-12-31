/** @fileoverview 计算直方图的柱体、参考线、离轴柱、正态曲线、刻度与摘要文字。 */
import { grouped, niceNumber, percentText } from './numbers'
import type { Bounds } from './svgScale'
import { bounds, niceTicks, project } from './svgScale'

/** 直方图单箱数据。 */
export interface HistogramBin {
  low: number
  high: number
  count: number
  dropped?: number
}

/** 直方图参考竖线配置。 */
export interface HistogramMark {
  at: number
  label: string
  intent: 'danger' | 'warning' | 'info'
}

/** 轴外计数柱数据。 */
export interface OffAxisBar {
  label: string
  count: number
}

/** 正态参考曲线参数。 */
export interface NormalCurve {
  mean: number
  sd: number
}

/** 直方图几何计算输入。 */
export interface HistogramInput {
  bins: readonly HistogramBin[]
  marks: readonly HistogramMark[]
  offAxis: OffAxisBar | null
  curve: NormalCurve | null
  droppedLabel: string
}

/** 直方图柱体视图数据。 */
interface BarView {
  key: string
  left: number
  width: number
  keptTop: number
  keptHeight: number
  dropTop: number
  dropHeight: number
  title: string
}

/** 参考线视图数据。 */
interface MarkView {
  key: string
  intent: HistogramMark['intent']
  left: number
  labelLeft: number
  anchor: 'start' | 'end'
  labelTop: number
  lineTop: number
  text: string
  full: string
}

/** 坐标轴刻度视图数据。 */
interface TickView {
  key: string
  at: number
  text: string
}

/** 离轴柱视图数据。 */
interface OffAxisView {
  label: string
  left: number
  width: number
  top: number
  height: number
  title: string
}

/** 直方图完整几何视图数据。 */
export interface HistogramView {
  viewBox: string
  plot: { left: number; right: number; top: number; baseline: number }
  bars: BarView[]
  drawnMarks: MarkView[]
  strayMarks: MarkView[]
  curvePoints: string
  offAxis: OffAxisView | null
  xTicks: TickView[]
  yTicks: TickView[]
  hasDropped: boolean
  isBlank: boolean
  summary: string
}

const WIDTH = 360 // 画幅宽度。
const HEIGHT = 182 // 画幅高度。
const PAD_LEFT = 34 // 画幅左边距。
const PAD_RIGHT = 6 // 画幅右边距。
const PAD_TOP = 12 // 画幅基础顶边距。
const BASELINE = 148 // 横轴纵坐标。
const OFF_AXIS_WIDTH = 48 // 离轴柱区域宽度。
const BAR_GAP = 1 // 相邻柱间距。
const MIN_BAR = 1 // 非零计数最小柱高。
const CURVE_STEPS = 48 // 正态曲线采样段数。
const LABEL_GAP = 3 // 标签与参考线水平间距。
const LABEL_CLEAR = 4 // 相邻标签最小水平间隔。
const MAX_LABEL_ROW = 1 // 标签最大错行层数。
const ROW_STEP = 9 // 标签每错一行增加的高度。
const GLYPH = 7 // 全角字符估算宽度。
const HALF_GLYPH = 3.9 // 半角字符估算宽度。
const WIDE_FROM = 0x2e80 // 全角字符起始码位。

/** 横向坐标映射接口。 */
interface Across {
  right: number
  x: (value: number) => number
}

/** 二维坐标映射接口。 */
interface Scale extends Across {
  y: (count: number) => number
}

/**
 * 计算柱体内有效丢弃行数。
 * @param bin 直方图单箱数据。
 */
function droppedOf(bin: HistogramBin): number {
  return Math.min(Math.max(bin.dropped ?? 0, 0), Math.max(bin.count, 0))
}

/**
 * 计算计数对应的柱体像素高度。
 * @param count 样本行数。
 * @param scale 坐标映射。
 */
function heightOf(count: number, scale: Scale): number {
  return count > 0 ? Math.max(MIN_BAR, BASELINE - scale.y(count)) : 0
}

/**
 * 生成直方图各柱体的几何数据。
 * @param bins 分箱列表。
 * @param droppedLabel 丢弃项说明文本。
 * @param scale 坐标映射。
 */
function barsOf(
  bins: readonly HistogramBin[],
  droppedLabel: string,
  scale: Scale,
): BarView[] {
  return bins.map((bin, at) => {
    const dropped = droppedOf(bin)
    const rows = Math.max(bin.count, 0)
    const keptHeight = heightOf(rows - dropped, scale)
    const dropHeight = heightOf(dropped, scale)
    const left = scale.x(bin.low)
    const range = `${niceNumber(bin.low)} ~ ${niceNumber(bin.high)}`
    const tail =
      dropped > 0 ? `，其中 ${grouped(dropped)} 行${droppedLabel}` : ''
    return {
      key: `${at}:${bin.low}:${bin.high}`,
      left,
      width: Math.max(1, scale.x(bin.high) - left - BAR_GAP),
      keptTop: BASELINE - keptHeight,
      keptHeight,
      dropTop: BASELINE - keptHeight - dropHeight,
      dropHeight,
      title: `${range}：${grouped(rows)} 行${tail}`,
    }
  })
}

/**
 * 估算标签文本的渲染宽度。
 * @param text 待估算文本。
 */
function textWidth(text: string): number {
  let wide = 0
  for (const glyph of text) {
    wide += (glyph.codePointAt(0) ?? 0) >= WIDE_FROM ? GLYPH : HALF_GLYPH
  }
  return wide
}

/** 参考线标签排版槽位。 */
interface Slot {
  readonly mark: HistogramMark
  readonly key: string
  readonly left: number
  readonly labelLeft: number
  readonly anchor: 'start' | 'end'
  readonly from: number
  readonly to: number
  readonly text: string
  readonly inside: boolean
  row: number
}

/**
 * 生成参考线及其标签的水平布局槽位。
 * @param mark 参考线配置。
 * @param index 参考线序号。
 * @param at 横轴数值范围。
 * @param across 横向坐标映射。
 */
function slotOf(
  mark: HistogramMark,
  index: number,
  at: Bounds,
  across: Across,
): Slot {
  const left = across.x(mark.at)
  const text = `${mark.label} ${niceNumber(mark.at)}`
  const wide = textWidth(text)
  const tight = left + LABEL_GAP + wide > across.right
  return {
    mark,
    key: `${index}:${mark.label}`,
    left,
    labelLeft: left + (tight ? -LABEL_GAP : LABEL_GAP),
    anchor: tight ? 'end' : 'start',
    from: tight ? left - LABEL_GAP - wide : left + LABEL_GAP,
    to: tight ? left - LABEL_GAP : left + LABEL_GAP + wide,
    text,
    inside: mark.at >= at.low && mark.at <= at.high,
    row: 0,
  }
}

/**
 * 为参考线标签分配不重叠的行号并返回占用行数。
 * @param slots 待排版的标签槽位列表。
 */
function stagger(slots: readonly Slot[]): number {
  const ends: number[] = []
  for (const slot of [...slots].sort((one, two) => one.from - two.from)) {
    const seat = ends.findIndex((end) => end + LABEL_CLEAR <= slot.from)
    if (seat >= 0) {
      ends[seat] = slot.to
      slot.row = seat
    } else if (ends.length <= MAX_LABEL_ROW) {
      slot.row = ends.length
      ends.push(slot.to)
    } else {
      slot.row = -1
    }
  }
  return ends.length
}

/**
 * 将标签槽位转换为参考线视图数据。
 * @param slot 标签布局槽位。
 * @param padTop 画幅顶部留白。
 */
function markOf(slot: Slot, padTop: number): MarkView {
  const labelTop = padTop - 1 - Math.max(slot.row, 0) * ROW_STEP
  return {
    key: slot.key,
    intent: slot.mark.intent,
    left: slot.left,
    labelLeft: slot.labelLeft,
    anchor: slot.anchor,
    labelTop,
    lineTop: labelTop - 5,
    text: slot.row < 0 ? '' : slot.text,
    full: slot.text,
  }
}

/**
 * 生成正态参考曲线的 SVG 折线坐标串。
 * @param input 直方图输入。
 * @param rows 轴上总行数。
 * @param at 横轴数值范围。
 * @param scale 坐标映射。
 */
function curveOf(
  input: HistogramInput,
  rows: number,
  at: Bounds,
  scale: Scale,
): string {
  const curve = input.curve
  if (
    curve === null ||
    !(curve.sd > 0) ||
    input.bins.length === 0 ||
    rows === 0
  )
    return ''
  const span = at.high - at.low
  const peak =
    (rows * (span / input.bins.length)) / (curve.sd * Math.sqrt(2 * Math.PI))
  const points: string[] = []
  for (let step = 0; step <= CURVE_STEPS; step += 1) {
    const value = at.low + (span * step) / CURVE_STEPS
    const away = (value - curve.mean) / curve.sd
    const count = peak * Math.exp(-(away * away) / 2)
    points.push(`${scale.x(value).toFixed(2)},${scale.y(count).toFixed(2)}`)
  }
  return points.join(' ')
}

/**
 * 生成离轴柱视图数据。
 * @param off 轴外计数柱数据。
 * @param scale 坐标映射。
 */
function offAxisOf(off: OffAxisBar | null, scale: Scale): OffAxisView | null {
  if (off === null || off.count <= 0) return null
  const height = heightOf(off.count, scale)
  return {
    label: off.label,
    left: WIDTH - PAD_RIGHT - OFF_AXIS_WIDTH + 12,
    width: OFF_AXIS_WIDTH - 24,
    top: BASELINE - height,
    height,
    title: `${off.label}：${grouped(off.count)} 行（不在这条轴上）`,
  }
}

/**
 * 生成坐标轴刻度视图列表。
 * @param values 刻度值列表。
 * @param as 刻度格式化函数。
 * @param place 坐标投影函数。
 */
function ticksOf(
  values: readonly number[],
  as: (value: number) => string,
  place: (value: number) => number,
): TickView[] {
  return values.map((value, index) => ({
    key: `${index}:${value}`,
    at: place(value),
    text: as(value),
  }))
}

/**
 * 生成直方图下方摘要文字。
 * @param input 直方图输入。
 * @param rows 轴上总行数。
 * @param dropped 被丢弃行数。
 * @param off 离轴柱视图数据。
 * @param crowded 未能绘制标签的参考线名称列表。
 */
function summaryOf(
  input: HistogramInput,
  rows: number,
  dropped: number,
  off: OffAxisView | null,
  crowded: readonly string[],
): string {
  const parts = [`轴上共 ${grouped(rows)} 行`]
  if (dropped > 0) {
    const share = percentText((dropped / rows) * 100)
    parts.push(`${input.droppedLabel} ${grouped(dropped)} 行（${share}）`)
  }
  if (off !== null) parts.push(off.title)
  if (crowded.length > 0) {
    parts.push(`${crowded.join('、')} 与相邻的线挤在一处，标签没画在图上`)
  }
  return parts.join('；')
}

/**
 * 划分轴内与越界参考线并计算所需顶部留白。
 * @param marks 参考线配置列表。
 * @param at 横轴数值范围。
 * @param across 横向坐标映射。
 */
function placeMarks(
  marks: readonly HistogramMark[],
  at: Bounds,
  across: Across,
): { inside: Slot[]; stray: Slot[]; padTop: number } {
  const slots = marks.map((mark, seat) => slotOf(mark, seat, at, across))
  const inside = slots.filter((slot) => slot.inside)
  return {
    inside,
    stray: slots.filter((slot) => !slot.inside),
    padTop: PAD_TOP + Math.max(stagger(inside) - 1, 0) * ROW_STEP,
  }
}

/**
 * 汇总直方图总行数与丢弃行数。
 * @param bins 分箱列表。
 */
function tallyOf(bins: readonly HistogramBin[]): {
  rows: number
  dropped: number
} {
  let rows = 0
  let dropped = 0
  for (const bin of bins) {
    rows += Math.max(bin.count, 0)
    dropped += droppedOf(bin)
  }
  return { rows, dropped }
}

/**
 * 将直方图数据转换为画幅几何视图。
 * @param input 直方图几何计算输入。
 */
export function histogramGeometry(input: HistogramInput): HistogramView {
  const off = input.offAxis
  const right =
    WIDTH - PAD_RIGHT - (off === null || off.count <= 0 ? 0 : OFF_AXIS_WIDTH)
  const at = bounds(input.bins.flatMap((bin) => [bin.low, bin.high]))
  const { rows, dropped } = tallyOf(input.bins)
  const tall = Math.max(
    1,
    ...input.bins.map((bin) => Math.max(bin.count, 0)),
    off === null ? 0 : off.count,
  )
  const across: Across = {
    right,
    x: (value) => project(value, at, right + PAD_LEFT, PAD_LEFT),
  }
  const marks = placeMarks(input.marks, at, across)
  const padTop = marks.padTop
  const ySpan = padTop + BASELINE
  const scale: Scale = {
    ...across,
    y: (count) => ySpan - project(count, { low: 0, high: tall }, ySpan, padTop),
  }
  const offView = offAxisOf(off, scale)
  return {
    viewBox: `0 0 ${WIDTH} ${HEIGHT}`,
    plot: { left: PAD_LEFT, right, top: padTop, baseline: BASELINE },
    bars: barsOf(input.bins, input.droppedLabel, scale),
    drawnMarks: marks.inside.map((slot) => markOf(slot, padTop)),
    strayMarks: marks.stray.map((slot) => markOf(slot, padTop)),
    curvePoints: curveOf(input, rows, at, scale),
    offAxis: offView,
    xTicks: ticksOf(niceTicks(at, 4), niceNumber, scale.x),
    yTicks: ticksOf(
      niceTicks({ low: 0, high: tall }, 3).filter(Number.isInteger),
      grouped,
      scale.y,
    ),
    hasDropped: dropped > 0,
    isBlank: input.bins.length === 0 && offView === null,
    summary: summaryOf(
      input,
      rows,
      dropped,
      offView,
      marks.inside.filter((slot) => slot.row < 0).map((slot) => slot.text),
    ),
  }
}
