/** @fileoverview 时间带图表的布局几何、刻度标签、断档与汇总说明计算。 */
import { formatLocalMinute } from '@dt/ui'

import { grouped, percentText } from './numbers'
import type { Bounds } from './svgScale'
import { niceTicks, project } from './svgScale'

/** 横轴度量尺度：时刻或行序。 */
export type TimelineScale = 'time' | 'index'

/** 时间段的语义色调。 */
export type TimelineTone = 'primary' | 'secondary' | 'requested' | 'shuffled'

/** 单个原始时间段定义。 */
export interface TimelineSegment {
  since: number
  until: number
  label: string
  tone: TimelineTone
}

/** 单行时间带输入数据。 */
export interface TimelineRow {
  name: string
  segments: readonly TimelineSegment[]
  /** 是否显示段间断档。 */
  showGaps?: boolean
  /** 断档与覆盖率统计使用的实际区间。 */
  coverageBounds?: Bounds
}

/** 时间带几何计算输入。 */
export interface TimelineInput {
  scale: TimelineScale
  rows: readonly TimelineRow[]
  /** 请求覆盖范围，用于确定共用横轴下界与上界。 */
  span: { low: number; high: number } | null
}

/** 单条渲染柱的几何与展示信息。 */
interface BarView {
  key: string
  left: number
  width: number
  /** 柱条语义样式档。 */
  tone: string
  label: string
  title: string
}

/** 单行时间带的渲染视图数据。 */
interface RowView {
  key: string
  name: string
  fullName: string
  top: number
  labelTop: number
  bars: BarView[]
  gaps: BarView[]
}

/** 图例项展示数据。 */
interface LegendView {
  key: string
  tone: string
  text: string
}

/** 坐标轴刻度展示数据。 */
interface TickView {
  key: string
  at: number
  text: string
}

/** 时间带图表完整视图几何。 */
export interface TimelineView {
  viewBox: string
  /** 绘图区域四边坐标。 */
  plot: { left: number; right: number; top: number; baseline: number }
  rowHeight: number
  rows: RowView[]
  xTicks: TickView[]
  legend: LegendView[]
  /** 是否没有可绘制的时间带内容。 */
  isBlank: boolean
  summary: string
  notes: string[]
}

const WIDTH = 360 // 画幅宽度
const PAD_LEFT = 62 // 左侧标签列宽度
const PAD_RIGHT = 8 // 右侧留白
const PAD_TOP = 10 // 顶部留白
const ROW_H = 12 // 单行条带高度
const ROW_GAP = 6 // 行间距
const AXIS_GAP = 6 // 横轴与末行间距
const AXIS_ROOM = 16 // 刻度文字预留高度
const MIN_BAR = 1 // 最小柱条宽度
const MAX_ROWS = 24 // 最大显示行数
const MAX_SEGMENTS = 200 // 单行最大显示段数
const NAME_CHARS = 7 // 行名展示字符上限
const TICK_COUNT = 4 // 目标刻度数量
const MAX_TICKS = 32 // 刻度数量上限

const MINUTE = 60_000 // 一分钟毫秒数
const HOUR = 60 * MINUTE // 一小时毫秒数
const DAY = 24 * HOUR // 一天毫秒数
// 时刻轴候选步长
const STEPS: readonly number[] = [
  MINUTE,
  5 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  3 * HOUR,
  6 * HOUR,
  12 * HOUR,
  DAY,
  2 * DAY,
  7 * DAY,
  14 * DAY,
  30 * DAY,
  90 * DAY,
  180 * DAY,
  365 * DAY,
]
const MONTH_STEP = 300 * DAY // 按月显示刻度的步长阈值
const STAMP_STEP = 6 * HOUR // 显示日期与时分的步长阈值

/** 归一化后的时间段。 */
interface Span {
  since: number
  until: number
  label: string
  tone: TimelineTone
  merged: number
}

/**
 * 规范化时间段起止顺序并按起点排序。
 * @param segments 原始时间段列表
 */
function tidy(segments: readonly TimelineSegment[]): Span[] {
  const spans: Span[] = []
  for (const one of segments) {
    if (!Number.isFinite(one.since) || !Number.isFinite(one.until)) continue
    spans.push({
      since: Math.min(one.since, one.until),
      until: Math.max(one.since, one.until),
      label: one.label,
      tone: one.tone,
      merged: 1,
    })
  }
  return spans.sort((left, right) => left.since - right.since)
}

/**
 * 合并同语义且相邻或重叠的时间段。
 * @param spans 已排序的时间段列表
 */
function fused(spans: readonly Span[]): Span[] {
  const kept: Span[] = []
  for (const one of spans) {
    const last = kept[kept.length - 1]
    if (
      last !== undefined &&
      last.tone === one.tone &&
      one.since <= last.until
    ) {
      last.until = Math.max(last.until, one.until)
      last.merged += one.merged
      continue
    }
    kept.push({ ...one })
  }
  return kept
}

/**
 * 将时间段数量限制在显示上限内并保留跨度最长的段。
 * @param spans 已合并的时间段列表
 */
function capped(spans: readonly Span[]): Span[] {
  if (spans.length <= MAX_SEGMENTS) return [...spans]
  /**
   * 计算单个时间段的跨度长度。
   * @param one 时间段
   */
  const lengthOf = (one: Span): number => one.until - one.since
  return [...spans]
    .sort((left, right) => lengthOf(right) - lengthOf(left))
    .slice(0, MAX_SEGMENTS)
    .sort((left, right) => left.since - right.since)
}

/**
 * 忽略语义合并全部时间段以供覆盖与断档统计。
 * @param spans 时间段列表
 */
function merged(spans: readonly Span[]): Span[] {
  return fused(spans.map((one) => ({ ...one, tone: 'primary' as const })))
}

/**
 * 计算区间内未被覆盖的断档段。
 * @param spans 时间段列表
 * @param at 统计区间上下界
 */
function gapsOf(spans: readonly Span[], at: Bounds): Span[] {
  const gaps: Span[] = []
  /**
   * 构造断档占位段。
   * @param since 断档起点
   * @param until 断档终点
   */
  const blank = (since: number, until: number): Span => ({
    since,
    until,
    label: '断档',
    tone: 'primary',
    merged: 1,
  })
  let edge = at.low
  for (const one of merged(spans)) {
    if (one.since > edge) gaps.push(blank(edge, one.since))
    edge = Math.max(edge, one.until)
  }
  if (edge < at.high) gaps.push(blank(edge, at.high))
  return gaps
}

/**
 * 计算坐标轴上下界，单点值按尺度扩展为可见区间。
 * @param values 参与定界的数值集合
 * @param scale 横轴度量尺度
 */
function axisOf(values: readonly number[], scale: TimelineScale): Bounds {
  let low = Number.POSITIVE_INFINITY
  let high = Number.NEGATIVE_INFINITY
  for (const value of values) {
    if (!Number.isFinite(value)) continue
    low = Math.min(low, value)
    high = Math.max(high, value)
  }
  const reach = scale === 'time' ? MINUTE : 1
  if (low > high) return { low: 0, high: reach }
  if (high > low) return { low, high }
  return { low: low - reach / 2, high: high + reach / 2 }
}

/**
 * 选择适配当前跨度的时刻刻度步长。
 * @param span 时间跨度
 */
function stepOf(span: number): number {
  for (const step of STEPS) {
    if (span / step <= TICK_COUNT) return step
  }
  let step = STEPS[STEPS.length - 1] ?? DAY
  while (span / step > TICK_COUNT) step *= 2
  return step
}

/**
 * 按步长格式化时刻刻度文本。
 * @param stamp 时间戳
 * @param step 当前刻度步长
 * @param crossesYear 区间是否跨年
 */
function textOf(stamp: number, step: number, crossesYear: boolean): string {
  const full = formatLocalMinute(stamp)
  if (step >= MONTH_STEP) return full.slice(0, 7)
  if (step >= DAY) return crossesYear ? full.slice(0, 10) : full.slice(5, 10)
  if (step >= STAMP_STEP) return full.slice(5, 16)
  return full.slice(11, 16)
}

/**
 * 生成本地时区时刻刻度列表。
 * @param at 横轴上下界
 * @param place 数据值到画幅坐标的投影函数
 */
function timeTicks(at: Bounds, place: (value: number) => number): TickView[] {
  const step = stepOf(at.high - at.low)
  const shift = new Date(at.low).getTimezoneOffset() * MINUTE
  /**
   * 提取时间戳对应的本地年份文本。
   * @param stamp 时间戳
   */
  const year = (stamp: number): string => formatLocalMinute(stamp).slice(0, 4)
  const crossesYear = year(at.low) !== year(at.high)
  /**
   * 构造单个刻度视图项。
   * @param stamp 时间戳
   * @param index 刻度序号
   */
  const tick = (stamp: number, index: number): TickView => ({
    key: `${index}:${stamp}`,
    at: place(stamp),
    text: textOf(stamp, step, crossesYear),
  })
  const ticks: TickView[] = []
  const first = Math.ceil((at.low - shift) / step) * step + shift
  for (let index = 0; index < MAX_TICKS; index += 1) {
    const stamp = first + index * step
    if (stamp > at.high) break
    ticks.push(tick(stamp, index))
  }
  return ticks.length > 0 ? ticks : [tick(at.low, 0)]
}

/**
 * 生成行序刻度列表。
 * @param at 横轴上下界
 * @param place 数据值到画幅坐标的投影函数
 */
function indexTicks(at: Bounds, place: (value: number) => number): TickView[] {
  return niceTicks(at, TICK_COUNT).map((value, index) => ({
    key: `${index}:${value}`,
    at: place(value),
    text: grouped(Math.round(value)),
  }))
}

/**
 * 格式化完整时刻或行序说明文本。
 * @param value 时间戳或行序值
 * @param scale 横轴度量尺度
 */
function fullText(value: number, scale: TimelineScale): string {
  if (scale === 'index') return `第 ${grouped(Math.round(value))} 行`
  return formatLocalMinute(value)
}

/**
 * 将时间段列表转换为柱条渲染视图。
 * @param spans 时间段列表
 * @param scale 横轴度量尺度
 * @param place 数据值到画幅坐标的投影函数
 * @param as 柱条键前缀与可选色调覆盖
 */
function barsOf(
  spans: readonly Span[],
  scale: TimelineScale,
  place: (value: number) => number,
  as: { prefix: string; tone?: string },
): BarView[] {
  return spans.map((one, index) => {
    const left = place(one.since)
    const tail = one.merged > 1 ? ` 等 ${grouped(one.merged)} 段` : ''
    const range = `${fullText(one.since, scale)} ~ ${fullText(one.until, scale)}`
    return {
      key: `${as.prefix}:${index}:${one.since}`,
      left,
      width: Math.max(MIN_BAR, place(one.until) - left),
      tone: as.tone ?? one.tone,
      label: one.label,
      title: `${one.label}${tail}：${range}`,
    }
  })
}

/**
 * 计算时间段在指定区间内的覆盖百分比。
 * @param spans 时间段列表
 * @param at 统计区间上下界
 */
function coverageOf(spans: readonly Span[], at: Bounds): number {
  const whole = at.high - at.low
  if (!(whole > 0)) return 0
  let covered = 0
  for (const one of merged(spans)) {
    covered += Math.min(one.until, at.high) - Math.max(one.since, at.low)
  }
  return (Math.max(covered, 0) / whole) * 100
}

/**
 * 生成单行覆盖情况与断档数量结论文本。
 * @param row 原始行定义
 * @param spans 保留展示的时间段
 * @param gaps 断档时间段
 * @param at 统计区间上下界
 */
function noteOf(
  row: TimelineRow,
  spans: readonly Span[],
  gaps: readonly Span[],
  at: Bounds,
): string {
  if (row.showGaps !== true) return ''
  if (spans.length === 0) return `${row.name}：整段一行数据都没有`
  if (gaps.length === 0) return `${row.name}：整段都有数据`
  const share = percentText(coverageOf(spans, at))
  return `${row.name}：覆盖 ${share}，${grouped(gaps.length)} 段断档`
}

/**
 * 提取实际出现的图例项列表。
 * @param rows 行视图列表
 */
function legendOf(rows: readonly RowView[]): LegendView[] {
  const seen = new Map<string, LegendView>()
  for (const row of rows) {
    for (const bar of [...row.bars, ...row.gaps]) {
      const key = `${bar.tone}:${bar.label}`
      if (!seen.has(key))
        seen.set(key, { key, tone: bar.tone, text: bar.label })
    }
  }
  return [...seen.values()]
}

/**
 * 截断过长行名以适配标签列宽度。
 * @param name 原始行名
 */
function shortName(name: string): string {
  return name.length > NAME_CHARS ? `${name.slice(0, NAME_CHARS)}…` : name
}

/** 单行归一化后的段统计与展示列表。 */
interface RowSpans {
  all: number
  kept: Span[]
}

/**
 * 归一化单行的时间段并应用显示上限。
 * @param row 原始行定义
 */
function spansOf(row: TimelineRow): RowSpans {
  const clean = fused(tidy(row.segments))
  return { all: clean.length, kept: capped(clean) }
}

/** 各行共用的横轴比例与投影上下文。 */
interface Frame {
  scale: TimelineScale
  at: Bounds
  place: (value: number) => number
}

/**
 * 构建单行时间带的渲染视图与说明文本。
 * @param row 原始行定义
 * @param spans 归一化后的时间段集合
 * @param index 行序号
 * @param frame 共用坐标框架
 */
function rowViewOf(
  row: TimelineRow,
  spans: RowSpans,
  index: number,
  frame: Frame,
): { view: RowView; notes: string[] } {
  const bounds = row.coverageBounds ?? frame.at
  const gaps = row.showGaps === true ? gapsOf(spans.kept, bounds) : []
  const top = PAD_TOP + index * (ROW_H + ROW_GAP)
  const notes: string[] = []
  const note = noteOf(row, spans.kept, gaps, bounds)
  if (note !== '') notes.push(note)
  if (spans.all > spans.kept.length) {
    notes.push(
      `${row.name}：段太多，最短的那些没画（合并重叠后共 ${grouped(spans.all)} 段，画了 ${grouped(spans.kept.length)} 段）`,
    )
  }
  return {
    view: {
      key: `${index}:${row.name}`,
      name: shortName(row.name),
      fullName: row.name,
      top,
      labelTop: top + ROW_H - 3,
      bars: barsOf(spans.kept, frame.scale, frame.place, {
        prefix: `b${index}`,
      }),
      gaps: barsOf(gaps, frame.scale, frame.place, {
        prefix: `g${index}`,
        tone: 'gap',
      }),
    },
    notes,
  }
}

/**
 * 将时间带输入数据转换为共用横轴的完整渲染几何。
 * @param input 时间带输入数据
 */
export function timelineGeometry(input: TimelineInput): TimelineView {
  const right = WIDTH - PAD_RIGHT
  const rows = input.rows.slice(0, MAX_ROWS)
  const tidied = rows.map(spansOf)
  const edges = tidied.flatMap(({ kept }) =>
    kept.flatMap((one) => [one.since, one.until]),
  )
  if (input.span !== null) edges.push(input.span.low, input.span.high)
  const at = axisOf(edges, input.scale)
  const frame: Frame = {
    scale: input.scale,
    at,
    place: (value) => project(value, at, right + PAD_LEFT, PAD_LEFT),
  }
  const notes: string[] = []
  const views: RowView[] = rows.map((row, index) => {
    const built = rowViewOf(
      row,
      tidied[index] ?? { all: 0, kept: [] },
      index,
      frame,
    )
    notes.push(...built.notes)
    return built.view
  })
  if (input.rows.length > rows.length) {
    notes.push(`还有 ${grouped(input.rows.length - rows.length)} 行没有画出来`)
  }
  const baseline =
    PAD_TOP + Math.max(rows.length, 1) * (ROW_H + ROW_GAP) - ROW_GAP + AXIS_GAP
  const hasBars = tidied.some(({ kept }) => kept.length > 0)
  const range = `${fullText(at.low, input.scale)} ~ ${fullText(at.high, input.scale)}`
  return {
    viewBox: `0 0 ${WIDTH} ${baseline + AXIS_ROOM}`,
    plot: { left: PAD_LEFT, right, top: PAD_TOP, baseline },
    rowHeight: ROW_H,
    rows: views,
    xTicks:
      input.scale === 'time'
        ? timeTicks(at, frame.place)
        : indexTicks(at, frame.place),
    legend: legendOf(views),
    isBlank: rows.length === 0 || (!hasBars && input.span === null),
    summary:
      input.scale === 'time' ? `轴上 ${range}（本机时区）` : `轴上 ${range}`,
    notes,
  }
}
