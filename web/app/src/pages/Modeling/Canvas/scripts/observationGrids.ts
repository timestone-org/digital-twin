/** @fileoverview 生成热力矩阵与时间序列观察图的矢量图元。 */
import type { Drawing, Mark } from './observationGeometry'
import {
  finiteAxis,
  label,
  line,
  mark,
  scale,
  numberLabel,
  ticks as axisTicks,
} from './observationGeometry'
import type { HeatCell, Plot, SeriesRow } from './observationModel'

/** 热力矩阵绘图数据。 */
type Heat = Extract<Plot, { type: 'heat' }>
/** 时间序列绘图数据。 */
type Series = Extract<Plot, { type: 'series' }>
/**
 * 计算热力单元格的填充样式与透明度。
 * @param c 单元格数据
 * @param diverging 是否使用双向发散配色
 * @param peak 归一化峰值
 */
function heatFill(
  c: HeatCell,
  diverging: boolean,
  peak: number,
): { tone: string; opacity: number } {
  if (c.value === null) return { tone: 'track', opacity: 1 }
  if (!c.value) return { tone: 'surface', opacity: 1 }
  return {
    tone: diverging && c.value < 0 ? 'negative' : 'fill',
    opacity: 0.15 + 0.85 * Math.min(1, Math.abs(c.value) / peak),
  }
}
/**
 * 生成热力矩阵单行的标签与单元格图元。
 * @param p 热力矩阵窗口数据
 * @param i 行索引
 * @param step 单元格边长
 * @param peak 归一化峰值
 */
function heatRow(
  p: Heat & { rowLabels: string[] },
  i: number,
  step: number,
  peak: number,
): Mark[] {
  const y = 26 + i * step,
    row = p.cells[i] ?? []
  const labels = [label(65, y + step / 2 + 3, p.rowLabels[i] ?? '', 'end', 60)]
  const cells = row.flatMap((c, j) => {
    const x = 70 + j * step
    const { tone, opacity } = heatFill(c, p.diverging, peak)
    const name = p.rowLabels[i] + ' / ' + p.labels[j] + ' · ' + c.title
    const outline = mark(
      'rect',
      { x, y, width: step - 1, height: step - 1, class: tone, opacity },
      name,
    )
    const text =
      step >= 22
        ? label(x + step / 2, y + step / 2 + 3, c.text, 'middle', step - 3)
        : null
    return text ? [outline, { ...text, title: name }] : [outline]
  })
  return [...labels, ...cells]
}
export const HEAT_PAGE_SIZE = 8 // 热力矩阵单页展示的最大行列数
/**
 * 校验并规范化窗口起始偏移。
 * @param offset 请求的起始偏移
 * @param length 总长度
 */
function windowStart(offset: number, length: number): number {
  return offset >= 0 && offset < length ? offset : 0
}
/**
 * 生成分页热力矩阵矢量图。
 * @param p 热力矩阵数据
 * @param xOffset 列起始偏移
 * @param yOffset 行起始偏移
 */
export function heatPlot(p: Heat, xOffset = 0, yOffset = 0): Drawing {
  const limit = Math.min(HEAT_PAGE_SIZE, p.labels.length)
  const step = Math.min(52, 238 / limit)
  const x = windowStart(xOffset, p.labels.length),
    y = windowStart(yOffset, p.labels.length)
  const rowLabels = p.labels.slice(y, y + limit)
  const small = {
    ...p,
    labels: p.labels.slice(x, x + limit),
    rowLabels,
    cells: p.cells.slice(y, y + limit).map((row) => row.slice(x, x + limit)),
  }
  const peak = p.diverging
    ? 1
    : p.cells.reduce(
        (max, row) => row.reduce((v, c) => Math.max(v, c.value ?? 0), max),
        1,
      )
  const labels = small.labels.map((name, i) =>
    label(70 + (i + 0.5) * step, 18, name, 'middle', step - 3),
  )
  return {
    height: 30 + rowLabels.length * step,
    marks: [
      ...labels,
      ...rowLabels.flatMap((_, i) => heatRow(small, i, step, peak)),
    ],
  }
}
/**
 * 生成单路时间序列的折线与数据点图元。
 * @param rows 序列行数据
 * @param i 序列索引
 * @param x 横轴映射函数
 * @param y 纵轴映射函数
 */
function trace(
  rows: SeriesRow[],
  i: number,
  x: (v: number) => number,
  y: (v: number) => number,
): Mark[] {
  let path = '',
    next = 'M'
  const points: Mark[] = []
  for (const row of rows) {
    const v = row.values[i]
    if (v == null) {
      next = 'M'
      continue
    }
    const cx = x(row.time),
      cy = y(v)
    path += next + cx + ' ' + cy + ' '
    next = 'L'
    const title = new Date(row.time).toISOString() + ' · ' + v
    points.push(
      i === 0
        ? mark('circle', { cx, cy, r: 1.9, class: 'point' }, title)
        : mark(
            'rect',
            {
              x: cx - 1.7,
              y: cy - 1.7,
              width: 3.4,
              height: 3.4,
              class: 'second-point',
            },
            title,
          ),
    )
  }
  return [
    mark('path', { d: path, class: i === 0 ? 'trace' : 'second-trace' }),
    ...points,
  ]
}
/**
 * 生成时间序列观察图矢量图元。
 * @param p 时间序列数据
 */
export function timePlot(p: Series): Drawing {
  const values = p.rows.flatMap((r) =>
    r.values.filter((v): v is number => v !== null),
  )
  const stamps = p.rows.map((r) => r.time)
  const x = scale(finiteAxis(stamps), 59, 302),
    axis = finiteAxis(values),
    y = scale(axis, 106, 20)
  const ticks = axisTicks(axis, 3).flatMap((v) => [
    line(59, y(v), 302, y(v), 'grid'),
    numberLabel(55, y(v) + 3, v, 'end', 51),
  ])
  const start = p.rows[0],
    end = p.rows.at(-1)
  /**
   * 将时间戳格式化为简短 UTC 时间文案。
   * @param t 毫秒时间戳
   */
  const clock = (t: number) =>
    new Date(t).toISOString().slice(5, 19).replace('T', ' ')
  const times = start ? [label(44, 123, clock(start.time))] : []
  if (end && start?.time !== end.time)
    times.push(label(303, 123, clock(end.time), 'end'))
  const legend = p.labels.map((name, i) =>
    label(40 + 136 * i, 141, (i ? '□ ' : '● ') + name, 'start', 130),
  )
  return {
    height: 146,
    marks: [
      ...ticks,
      ...p.labels.flatMap((_, i) => trace(p.rows, i, x, y)),
      ...times,
      ...legend,
    ],
  }
}
