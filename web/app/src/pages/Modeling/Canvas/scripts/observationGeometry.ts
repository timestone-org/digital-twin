/** @fileoverview 观察图共用的 SVG 标尺与图元。坐标使用视图单位。 */
import { axisNumber, fitLabel } from './observationLabels'
import type { Bar, Bin, Box, Pair } from './observationModel'
import { percent } from './observationModel'
import type { Bounds } from './svgScale'
import { bounds, niceTicks, project } from './svgScale'

/** SVG 图元属性映射类型。 */
type Attributes = Record<string, string | number>
/** 单个 SVG 图元描述。 */
export interface Mark {
  tag: 'text' | 'line' | 'rect' | 'circle' | 'path'
  attrs: Attributes
  title: string
  label: string
}
/** 观察图绘制结果，包含画布高度与图元列表。 */
export interface Drawing {
  height: number
  marks: Mark[]
}
/** 数值到绘图坐标的线性映射函数。 */
export type Scale = (v: number) => number

/**
 * 构建通用 SVG 图元描述。
 * @param tag 图元标签名
 * @param attrs 图元属性对象
 * @param title 完整提示标题
 * @param label 可见文本标签
 */
export function mark(
  tag: Mark['tag'],
  attrs: Attributes,
  title = '',
  label = '',
): Mark {
  return { tag, attrs, title, label }
}
/**
 * 构建线段图元描述。
 * @param x1 起点横坐标
 * @param y1 起点纵坐标
 * @param x2 终点横坐标
 * @param y2 终点纵坐标
 * @param tone 样式类名
 */
export function line(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  tone = 'axis',
): Mark {
  return mark('line', { x1, y1, x2, y2, class: tone })
}
/** 文本水平对齐锚点类型。 */
type Anchor = 'start' | 'middle' | 'end'
/**
 * 计算给定锚点与横坐标在画布内的可用文本宽度。
 * @param x 文本锚点横坐标
 * @param anchor 文本对齐方式
 */
function visibleWidth(x: number, anchor: Anchor): number {
  if (anchor === 'end') return x - 3
  if (anchor === 'start') return 317 - x
  return Math.min(x - 3, 317 - x) * 2
}
/**
 * 构建自动裁切宽度并保留完整标题的文本图元。
 * @param x 文本锚点横坐标
 * @param y 文本纵坐标
 * @param value 原始文本内容
 * @param anchor 文本对齐方式
 * @param width 最大允许宽度
 */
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
/**
 * 构建自动适配宽度的数值标签图元。
 * @param x 文本锚点横坐标
 * @param y 文本纵坐标
 * @param value 数值
 * @param anchor 文本对齐方式
 * @param width 最大允许宽度
 */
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
/**
 * 计算有限浮点表示范围内的坐标轴上下界。
 * @param values 输入数值序列
 */
export function finiteAxis(values: readonly number[]): Bounds {
  const box = bounds(values)
  return {
    low: Math.max(-Number.MAX_VALUE, box.low),
    high: Math.min(Number.MAX_VALUE, box.high),
  }
}
/**
 * 计算指定坐标轴的刻度位置列表。
 * @param axis 坐标轴范围
 * @param desired 期望刻度数量
 */
export function ticks(axis: Bounds, desired: number): number[] {
  const span = axis.high - axis.low
  if (span < 1e-96 || span > 1e300) return [axis.low, axis.high]
  return niceTicks(axis, desired)
}
/**
 * 创建从数据域到像素区间的线性比例尺。
 * @param domain 数据值域范围
 * @param start 目标起点坐标
 * @param end 目标终点坐标
 */
export function scale(domain: Bounds, start: number, end: number): Scale {
  const factor = Number.isFinite(domain.high - domain.low)
    ? 1
    : Number.MAX_VALUE
  const axis = { low: domain.low / factor, high: domain.high / factor }
  return (value) => start + project(value / factor, axis, 1, 0) * (end - start)
}
const X0 = 111, // 散点图原点横坐标
  Y0 = 135, // 散点图原点纵坐标
  SIZE = 108 // 散点图坐标轴边长
/**
 * 生成散点图网格线与刻度标签图元。
 * @param axis 坐标轴范围
 * @param x 横轴比例尺
 * @param y 纵轴比例尺
 */
function scatterTicks(axis: Bounds, x: Scale, y: Scale): Mark[] {
  return ticks(axis, 3).flatMap((v) => [
    line(X0, y(v), X0 + SIZE, y(v), 'grid'),
    numberLabel(X0 - 6, y(v) + 3, v, 'end', 78),
    numberLabel(x(v), Y0 + 13, v, 'middle', 34),
  ])
}
/**
 * 生成预测值与真实值散点图绘制结果。
 * @param points 散点坐标列表
 * @param unit 数值单位
 */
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
/**
 * 生成横向条形图绘制结果。
 * @param bars 条目数据列表
 * @param expanded 是否展开全部条目
 */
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
/**
 * 生成残差直方图绘制结果。
 * @param bins 分桶计数列表
 */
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
/**
 * 生成单个箱线图的 SVG 图元列表。
 * @param box 箱线统计数据
 * @param i 垂直序号索引
 */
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
/**
 * 生成多组箱线图绘制结果。
 * @param boxes 箱线统计列表
 * @param expanded 是否展开全部条目
 */
export function boxPlot(boxes: Box[], expanded: boolean): Drawing {
  const selected = expanded ? boxes : boxes.slice(0, 4)
  return { height: selected.length * 51, marks: selected.flatMap(boxMarks) }
}

/**
 * 为列表项分配唯一稳定键。
 * @param values 输入值列表
 */
export function keyed<T>(values: readonly T[]): { key: string; value: T }[] {
  const occurrences = new Map<string, number>()
  return values.map((value) => {
    const id = JSON.stringify(value),
      n = occurrences.get(id) ?? 0
    occurrences.set(id, n + 1)
    return { key: id + '#' + n, value }
  })
}
