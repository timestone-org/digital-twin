/** @fileoverview 计算散点图系列路径、参考线、误差带、坐标轴刻度与结论摘要。 */
import { grouped, niceNumber } from './numbers'
import type { Bounds } from './svgScale'
import { bounds, niceTicks, project } from './svgScale'

/** 散点图展示模式。 */
export type ScatterMode = 'pairs' | 'residual' | 'series' | 'qq' | 'curve'

/** 二维数值坐标点。 */
export type ScatterPoint = readonly [number, number]

/** 散点系列绘制方式。 */
export type ScatterDraw = 'dots' | 'line' | 'both'

/** 单条散点系列输入数据。 */
export interface ScatterSeries {
  name: string
  points: readonly ScatterPoint[]
  draw?: ScatterDraw
  isBefore?: boolean
  /** 与点位同序的空心标记开关。 */
  hollow?: readonly boolean[]
}

/** 横向参考线定义。 */
export interface ScatterRule {
  at: number
  label: string
  intent: 'reference' | 'threshold'
}

/** 纵向参考区间带定义。 */
export interface ScatterBand {
  low: number
  high: number
  label: string
}

/** 散点图几何计算输入参数。 */
export interface ScatterInput {
  mode: ScatterMode
  series: readonly ScatterSeries[]
  rules: readonly ScatterRule[]
  band: ScatterBand | null
  /** 曲线模式是否绘制对角基准线。 */
  diagonal?: boolean
}

/** 散点标记形状类别。 */
export type ScatterShape = 'circle' | 'square' | 'diamond'

/** 单条系列的可渲染视图数据。 */
interface SeriesView {
  key: string
  name: string
  /** 系列样式色调标识。 */
  tone: string
  shape: ScatterShape
  dotsPath: string
  /** 空心标记独立绘制路径。 */
  hollowPath: string
  linePoints: string
}

/** 参考线渲染描述。 */
interface RuleView {
  key: string
  intent: ScatterRule['intent']
  top: number
  labelTop: number
  text: string
}

/** 参考区间带渲染描述。 */
interface BandView {
  top: number
  height: number
  labelTop: number
  label: string
}

/** 单根坐标刻度渲染描述。 */
interface TickView {
  key: string
  at: number
  text: string
}

/** 对角线端点坐标。 */
interface DiagonalView {
  x1: number
  y1: number
  x2: number
  y2: number
}

/** 散点图完整可渲染视图模型。 */
export interface ScatterView {
  viewBox: string
  /** 绘图区四边坐标。 */
  plot: { left: number; right: number; top: number; baseline: number }
  series: SeriesView[]
  /** 对角理想线或基准线坐标。 */
  diagonal: DiagonalView | null
  drawnRules: RuleView[]
  /** 超出当前纵轴范围的参考线列表。 */
  strayRules: RuleView[]
  band: BandView | null
  xTicks: TickView[]
  yTicks: TickView[]
  hasLegend: boolean
  /** 当前是否存在有效数据点。 */
  isBlank: boolean
  summary: string
  sampledNote: string
}

const WIDTH = 360 // 画幅宽度
const HEIGHT = 182 // 常规模式画幅高度
const PAD_LEFT = 38 // 左侧留白宽度
const PAD_RIGHT = 8 // 右侧留白宽度
const PAD_TOP = 14 // 顶部留白高度
const BASELINE = 148 // 常规模式横轴基线纵坐标
const CURVE_HEIGHT = 240 // 曲线模式画幅高度
const CURVE_BASELINE = 206 // 曲线模式横轴基线纵坐标
const RATE_AXIS: Bounds = { low: 0, high: 1 } // 比率轴固定量程
const DOT_R = 2.2 // 散点标记半径
const MAX_POINTS = 500 // 单系列最大绘制点数
const TONES = 6 // 系列色轮档位数
const SHAPES: readonly ScatterShape[] = ['circle', 'square', 'diamond'] // 标记形状轮换列表
const LABEL_KEEPOUT = 10 // 上边界参考线标签避让距离
const TICKS = 4 // 常规模式目标刻度数
const CURVE_TICKS = 5 // 曲线模式目标刻度数

/** 数据值到画幅坐标的双向映射函数对。 */
interface Scale {
  x: (value: number) => number
  y: (value: number) => number
}

/** 带空心标记属性的单个散点。 */
interface Spot {
  point: ScatterPoint
  isHollow: boolean
}

/**
 * 将系列数据展开为逐点对象列表。
 * @param one 单条散点系列
 */
function spotsOf(one: ScatterSeries): Spot[] {
  return one.points.map((point, seat) => ({
    point,
    isHollow: one.hollow?.[seat] === true,
  }))
}

/**
 * 过滤非有限点位并按上限抽样。
 * @param spots 原始散点列表
 */
function sampled(spots: readonly Spot[]): {
  kept: Spot[]
  total: number
} {
  const clean = spots.filter(
    ({ point: [x, y] }) => Number.isFinite(x) && Number.isFinite(y),
  )
  if (clean.length <= MAX_POINTS) return { kept: clean, total: clean.length }
  const stride = (clean.length - 1) / (MAX_POINTS - 1)
  const kept: Spot[] = []
  for (let index = 0; index < MAX_POINTS; index += 1) {
    const spot = clean[Math.round(index * stride)]
    if (spot !== undefined) kept.push(spot)
  }
  return { kept, total: clean.length }
}

/**
 * 生成单个散点标记的矢量路径片段。
 * @param shape 标记形状类别
 * @param left 横坐标
 * @param top 纵坐标
 */
function marker(shape: ScatterShape, left: number, top: number): string {
  const x = Number(left.toFixed(2))
  const y = Number(top.toFixed(2))
  const wide = DOT_R * 2
  if (shape === 'square') {
    return `M${x - DOT_R},${y - DOT_R}h${wide}v${wide}h${-wide}Z`
  }
  if (shape === 'diamond') {
    return `M${x},${y - DOT_R}L${x + DOT_R},${y}L${x},${y + DOT_R}L${x - DOT_R},${y}Z`
  }
  return `M${x - DOT_R},${y}a${DOT_R},${DOT_R} 0 1,0 ${wide},0a${DOT_R},${DOT_R} 0 1,0 ${-wide},0`
}

/**
 * 解析系列实际采用的绘制模式。
 * @param one 单条散点系列
 * @param mode 图表展示模式
 * @param count 有效点数量
 */
function drawOf(
  one: ScatterSeries,
  mode: ScatterMode,
  count: number,
): ScatterDraw {
  const wanted = one.draw ?? (mode === 'series' ? 'line' : 'dots')
  return wanted === 'line' && count < 2 ? 'dots' : wanted
}

/** 完成过滤与抽样后的系列数据。 */
interface Prepared {
  one: ScatterSeries
  kept: Spot[]
  total: number
}

/**
 * 预处理所有输入系列并返回抽样结果。
 * @param series 原始系列列表
 */
function prepare(series: readonly ScatterSeries[]): Prepared[] {
  return series.map((one) => {
    const { kept, total } = sampled(spotsOf(one))
    return { one, kept, total }
  })
}

/**
 * 将一组画幅坐标点拼接为复合标记路径。
 * @param spots 坐标与空心标记列表
 * @param shape 标记形状类别
 */
function markersOf(
  spots: readonly (readonly [number, number, boolean])[],
  shape: ScatterShape,
): string {
  return spots.map(([x, y]) => marker(shape, x, y)).join('')
}

/**
 * 生成全部系列的渲染视图数据。
 * @param ready 预处理后的系列列表
 * @param mode 图表展示模式
 * @param scale 坐标映射函数对
 */
function seriesOf(
  ready: readonly Prepared[],
  mode: ScatterMode,
  scale: Scale,
): SeriesView[] {
  const views: SeriesView[] = []
  let ordinal = 0
  ready.forEach(({ one, kept }, index) => {
    if (kept.length === 0) return
    const draw = drawOf(one, mode, kept.length)
    const shape = SHAPES[ordinal % SHAPES.length] ?? 'circle'
    const tone = one.isBefore === true ? 'before' : `t${ordinal % TONES}`
    if (one.isBefore !== true) ordinal += 1
    const spots = kept.map(
      ({ point: [x, y], isHollow }) =>
        [scale.x(x), scale.y(y), isHollow] as const,
    )
    const solid = spots.filter(([, , isHollow]) => !isHollow)
    const hollow = spots.filter(([, , isHollow]) => isHollow)
    views.push({
      key: `${index}:${one.name}`,
      name: one.name,
      tone,
      shape,
      dotsPath: draw === 'line' ? '' : markersOf(solid, shape),
      hollowPath: draw === 'line' ? '' : markersOf(hollow, shape),
      linePoints:
        draw === 'dots'
          ? ''
          : spots.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(' '),
    })
  })
  return views
}

/**
 * 汇总需要展示的横向参考线列表。
 * @param input 散点图输入参数
 */
function rulesOf(input: ScatterInput): ScatterRule[] {
  if (input.mode !== 'residual') return [...input.rules]
  return [{ at: 0, label: '零残差', intent: 'reference' }, ...input.rules]
}

/**
 * 将参考线划分为画幅内与越界两组并计算显示位置。
 * @param rules 参考线定义列表
 * @param at 纵轴数值范围
 * @param scale 坐标映射函数对
 */
function placeRules(
  rules: readonly ScatterRule[],
  at: Bounds,
  scale: Scale,
): { drawn: RuleView[]; stray: RuleView[] } {
  const drawn: RuleView[] = []
  const stray: RuleView[] = []
  rules.forEach((rule, index) => {
    const top = scale.y(rule.at)
    const tight = top < PAD_TOP + LABEL_KEEPOUT
    const view: RuleView = {
      key: `${index}:${rule.label}`,
      intent: rule.intent,
      top,
      labelTop: top + (tight ? 9 : -3),
      text: `${rule.label} ${niceNumber(rule.at)}`,
    }
    if (rule.at >= at.low && rule.at <= at.high) drawn.push(view)
    else stray.push(view)
  })
  return { drawn, stray }
}

/**
 * 计算参考区间带的渲染描述。
 * @param band 区间带定义
 * @param scale 坐标映射函数对
 */
function bandOf(band: ScatterBand | null, scale: Scale): BandView | null {
  if (band === null || !(band.high > band.low)) return null
  const top = scale.y(band.high)
  return {
    top,
    height: scale.y(band.low) - top,
    labelTop: top - 2,
    label: band.label,
  }
}

/**
 * 计算横纵坐标轴的数值上下界。
 * @param input 散点图输入参数
 * @param ready 预处理后的系列列表
 */
function axesOf(
  input: ScatterInput,
  ready: readonly Prepared[],
): { x: Bounds; y: Bounds } {
  if (input.mode === 'curve') return { x: RATE_AXIS, y: RATE_AXIS }
  const xs: number[] = []
  const ys: number[] = []
  for (const { kept } of ready) {
    for (const { point } of kept) {
      xs.push(point[0])
      ys.push(point[1])
    }
  }
  if (input.mode === 'pairs' || input.mode === 'qq') {
    const both = bounds([...xs, ...ys])
    return { x: both, y: both }
  }
  const extra = input.mode === 'residual' ? [0] : []
  if (input.band !== null) extra.push(input.band.low, input.band.high)
  return { x: bounds(xs), y: bounds([...ys, ...extra]) }
}

/**
 * 将刻度数值映射为刻度视图列表。
 * @param values 刻度数值数组
 * @param place 数值到坐标的映射函数
 */
function ticksOf(
  values: readonly number[],
  place: (value: number) => number,
): TickView[] {
  return values.map((value, index) => ({
    key: `${index}:${value}`,
    at: place(value),
    text: niceNumber(value),
  }))
}

/**
 * 生成散点图下方的摘要结论文本。
 * @param input 散点图输入参数
 * @param drawn 实际绘制的点总数
 * @param at 横纵坐标轴范围
 */
function summaryOf(
  input: ScatterInput,
  drawn: number,
  at: { x: Bounds; y: Bounds },
): string {
  if (drawn === 0) return '共 0 个点'
  const count = `共 ${grouped(drawn)} 个点`
  if (input.mode === 'curve') {
    const line = input.diagonal === true ? '，对角线是基准' : ''
    return `${count}；两轴都是 0 ~ 1 的比率${line}`
  }
  if (input.mode === 'pairs' || input.mode === 'qq') {
    const range = `${niceNumber(at.x.low)} ~ ${niceNumber(at.x.high)}`
    return `${count}；两轴同尺 ${range}，对角线是理想线`
  }
  const across = `横轴 ${niceNumber(at.x.low)} ~ ${niceNumber(at.x.high)}`
  const up = `纵轴 ${niceNumber(at.y.low)} ~ ${niceNumber(at.y.high)}`
  return `${count}；${across}，${up}`
}

/** 指定模式对应的画幅高度、基线与目标刻度数。 */
interface Frame {
  height: number
  baseline: number
  ticks: number
}

/**
 * 获取指定模式对应的画幅参数配置。
 * @param mode 图表展示模式
 */
function frameOf(mode: ScatterMode): Frame {
  if (mode === 'curve') {
    return {
      height: CURVE_HEIGHT,
      baseline: CURVE_BASELINE,
      ticks: CURVE_TICKS,
    }
  }
  return { height: HEIGHT, baseline: BASELINE, ticks: TICKS }
}

/**
 * 统计实际绘制点数与抽样前总点数。
 * @param ready 预处理后的系列列表
 */
function countOf(ready: readonly Prepared[]): { drawn: number; total: number } {
  let drawn = 0
  let total = 0
  for (const { kept, total: all } of ready) {
    if (kept.length === 0) continue
    drawn += kept.length
    total += all
  }
  return { drawn, total }
}

/**
 * 判断当前图表是否需要绘制对角参考线。
 * @param input 散点图输入参数
 */
function wantsDiagonal(input: ScatterInput): boolean {
  if (input.mode === 'curve') return input.diagonal === true
  return input.mode === 'pairs' || input.mode === 'qq'
}

/**
 * 根据散点图输入计算完整的几何与视图模型。
 * @param input 散点图输入参数
 */
export function scatterGeometry(input: ScatterInput): ScatterView {
  const right = WIDTH - PAD_RIGHT
  const { height, baseline, ticks } = frameOf(input.mode)
  const ySpan = PAD_TOP + baseline
  const ready = prepare(input.series)
  const at = axesOf(input, ready)
  const scale: Scale = {
    x: (value) => project(value, at.x, right + PAD_LEFT, PAD_LEFT),
    y: (value) => ySpan - project(value, at.y, ySpan, PAD_TOP),
  }
  const views = seriesOf(ready, input.mode, scale)
  const rules = placeRules(rulesOf(input), at.y, scale)
  const { drawn, total } = countOf(ready)
  return {
    viewBox: `0 0 ${WIDTH} ${height}`,
    plot: { left: PAD_LEFT, right, top: PAD_TOP, baseline },
    series: views,
    diagonal: wantsDiagonal(input)
      ? {
          x1: scale.x(at.x.low),
          y1: scale.y(at.y.low),
          x2: scale.x(at.x.high),
          y2: scale.y(at.y.high),
        }
      : null,
    drawnRules: rules.drawn,
    strayRules: rules.stray,
    band: bandOf(input.band, scale),
    xTicks: ticksOf(niceTicks(at.x, ticks), scale.x),
    yTicks: ticksOf(niceTicks(at.y, ticks), scale.y),
    hasLegend: views.length > 1 || views.some((one) => one.tone === 'before'),
    isBlank: drawn === 0,
    summary: summaryOf(input, drawn, at),
    sampledNote:
      total > drawn
        ? `共 ${grouped(total)} 个数据点，已在完整范围内等距抽取 ${grouped(drawn)} 个用于绘图。`
        : '',
  }
}
