/** @fileoverview 观察图共用的 SVG 标尺与图元。坐标使用视图单位。 */
import { axisNumber, fitLabel } from './observationLabels'
import type { Bar, Bin, Box, Pair } from './observationModel'
import { percent } from './observationModel'
import type { Bounds } from './svgScale'
import { bounds, niceTicks, project } from './svgScale'

type Attributes = Record<string, string | number>
export interface Mark {
  tag: 'text' | 'line' | 'rect' | 'circle' | 'path'
  attrs: Attributes
  title: string
  label: string
}
export interface Drawing {
  height: number
  marks: Mark[]
}
export type Scale = (v: number) => number

export function mark(
  tag: Mark['tag'],
  attrs: Attributes,
  title = '',
  label = '',
): Mark {
  return { tag, attrs, title, label }
}
export function line(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  tone = 'axis',
): Mark {
  return mark('line', { x1, y1, x2, y2, class: tone })
}
type Anchor = 'start' | 'middle' | 'end'
function visibleWidth(x: number, anchor: Anchor): number {
  if (anchor === 'end') return x - 3
  if (anchor === 'start') return 317 - x
  return Math.min(x - 3, 317 - x) * 2
}
/** SVG 文本分配独立的留白区；辅助提示保留其原始语义。 */
export function label(
  x: number,
  y: number,
  value: string,
  anchor: Anchor = 'start',
  width = 320,
): Mark {
  const available = Math.min(width, visibleWidth(x, anchor))
  return mark(
    'text',
    { x, y, 'text-anchor': anchor },
    value,
    fitLabel(value, available),
  )
}
export function numberLabel(
  x: number,
  y: number,
  value: number,
  anchor: Anchor = 'start',
  width = 320,
): Mark {
  const available = Math.min(width, visibleWidth(x, anchor))
  return mark(
    'text',
    { x, y, 'text-anchor': anchor },
    String(value),
    axisNumber(value, available),
  )
}
/** 单值轴向两端扩展时只保留可表示的端点。 */
export function finiteAxis(values: readonly number[]): Bounds {
  const box = bounds(values)
  return {
    low: Math.max(-Number.MAX_VALUE, box.low),
    high: Math.min(Number.MAX_VALUE, box.high),
  }
}
/** 超出定点刻度的范围直接标两端，避免舍入抛错或跨度溢出。 */
export function ticks(axis: Bounds, desired: number): number[] {
  const span = axis.high - axis.low
  if (span < 1e-96 || span > 1e300) return [axis.low, axis.high]
  return niceTicks(axis, desired)
}
export function scale(domain: Bounds, start: number, end: number): Scale {
  const factor = Number.isFinite(domain.high - domain.low)
    ? 1
    : Number.MAX_VALUE
  const axis = { low: domain.low / factor, high: domain.high / factor }
  return (value) => start + project(value / factor, axis, 1, 0) * (end - start)
}
const X0 = 111,
  Y0 = 135,
  SIZE = 108
function scatterTicks(axis: Bounds, x: Scale, y: Scale): Mark[] {
  return ticks(axis, 3).flatMap((v) => [
    line(X0, y(v), X0 + SIZE, y(v), 'grid'),
    numberLabel(X0 - 6, y(v) + 3, v, 'end', 78),
    numberLabel(x(v), Y0 + 13, v, 'middle', 34),
  ])
}
export function scatterPlot(points: Pair[], unit: string): Drawing {
  const axis = finiteAxis(points.flatMap((p) => [p.x, p.y]))
  const x = scale(axis, X0, X0 + SIZE),
    y = scale(axis, Y0, Y0 - SIZE)
  const dots = points.map((p) =>
    mark(
      'circle',
      { cx: x(p.x), cy: y(p.y), r: 2.5, class: 'point' },
      p.x + ' → ' + p.y,
    ),
  )
  const marks = [
    ...scatterTicks(axis, x, y),
    line(X0, Y0 - SIZE, X0, Y0),
    line(X0, Y0, X0 + SIZE, Y0),
    line(X0, Y0, X0 + SIZE, Y0 - SIZE, 'guide'),
    label(X0, 13, '预测值' + (unit ? ' · ' + unit : '')),
    label(X0 + SIZE, 165, '真实值' + (unit ? ' · ' + unit : ''), 'end'),
    ...dots,
  ]
  return { height: 172, marks }
}
export function barPlot(bars: Bar[], expanded: boolean): Drawing {
  const selected = expanded ? bars : bars.slice(0, 5)
  const marks = selected.flatMap((b, i) => {
    const y = 15 + i * 23
    return [
      label(4, y + 3, b.label, 'start', 96),
      mark('rect', { x: 106, y: y - 5, width: 143, height: 8, class: 'track' }),
      mark(
        'rect',
        { x: 106, y: y - 5, width: 143 * b.ratio, height: 8, class: 'fill' },
        b.label + ' ' + percent(b.ratio),
      ),
      label(310, y + 3, percent(b.ratio), 'end'),
    ]
  })
  return { height: selected.length * 23 + 5, marks }
}
export function histogramPlot(bins: Bin[]): Drawing {
  const domain = finiteAxis([0, ...bins.flatMap((b) => [b.low, b.high])])
  const x = scale(domain, 40, 306),
    peak = Math.max(1, ...bins.map((b) => b.count))
  const bars = bins.map((b) => {
    const h = (b.count / peak) * 92
    return mark(
      'rect',
      {
        x: x(b.low) - Number(b.low === b.high),
        y: 116 - h,
        width: Math.max(2, x(b.high) - x(b.low) - 1),
        height: h,
        class: 'fill',
      },
      b.low + ' 至 ' + b.high + '，' + b.count + ' 行',
    )
  })
  return {
    height: 153,
    marks: [
      label(5, 13, '行数'),
      numberLabel(34, 26, peak, 'end'),
      line(40, 24, 40, 116),
      line(40, 116, 306, 116),
      ...bars,
      line(x(0), 18, x(0), 116, 'guide'),
      ...ticks(domain, 4).map((v) =>
        numberLabel(x(v), 132, v, x(v) > 281 ? 'end' : 'middle', 54),
      ),
      label(306, 148, '残差', 'end'),
    ],
  }
}
function boxMarks(box: Box, i: number): Mark[] {
  const [min = 0, p25 = 0, med = 0, p75 = 0, max = 0] = box.values
  const x = scale(finiteAxis(box.values), 30, 297),
    y = 25 + i * 51
  const unit = box.unit || '单位未记录'
  const full = box.label + ' · ' + unit
  const display = fitLabel(box.label, 225) + ' · ' + fitLabel(unit, 71)
  const axis = { ...label(5, y - 12, display), title: full }
  return [
    axis,
    line(x(min), y, x(max), y, 'range'),
    line(x(min), y - 4, x(min), y + 4, 'range'),
    line(x(max), y - 4, x(max), y + 4, 'range'),
    mark('rect', {
      x: x(p25),
      y: y - 6,
      width: x(p75) - x(p25),
      height: 12,
      class: 'box',
    }),
    line(x(med), y - 8, x(med), y + 8, 'median'),
    numberLabel(x(min), y + 20, min, max === min ? 'middle' : 'start', 118),
    ...(max === min ? [] : [numberLabel(x(max), y + 20, max, 'end', 118)]),
  ]
}
export function boxPlot(boxes: Box[], expanded: boolean): Drawing {
  const selected = expanded ? boxes : boxes.slice(0, 4)
  return { height: selected.length * 51, marks: selected.flatMap(boxMarks) }
}

/** 同坐标的不同观测保留各自 DOM 身份。 */
export function keyed<T>(values: readonly T[]): { key: string; value: T }[] {
  const occurrences = new Map<string, number>()
  return values.map((value) => {
    const id = JSON.stringify(value),
      n = occurrences.get(id) ?? 0
    occurrences.set(id, n + 1)
    return { key: id + '#' + n, value }
  })
}
