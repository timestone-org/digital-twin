/** @fileoverview 正态 QQ 分位点解析模块，将分位点数据转换为散点序列与残差分布形态结论。 */
import { grouped } from './numbers'
import { recordOf } from './reportBlocks'
import type { ScatterSeries } from './scatterGeometry'

/** 通用键值记录类型。 */
type Item = Record<string, unknown>

/** 单个 QQ 分位点数据。 */
interface QqPoint {
  expected: number
  value: number
  ratio: number
}

/** 正态 QQ 图渲染视图模型。 */
export interface QqView {
  series: readonly ScatterSeries[]
  xLabel: string
  yLabel: string
  note: string
}

const X_LABEL = '正态分位（同均值同方差）' // 横轴标签
const Y_LABEL = '实测残差分位' // 纵轴标签
const SERIES_NAME = '残差分位' // 散点序列名称

const LOW_QUARTILE = 0.25 // 下四分位位置
const HALF = 0.5 // 中位数位置
const HIGH_QUARTILE = 0.75 // 上四分位位置
const FATTER = 0.3 // 厚尾或薄尾判定比例阈值
const LEANING = 0.3 // 左偏或右偏判定比例阈值
const MIN_POINTS = 2 // 绘图的最小有效点数
const STEADY_LOW = 0.1 // 稳定性评估分位下界
const STEADY_HIGH = 0.9 // 稳定性评估分位上界
const STEADY_STEP = 0.2 // 稳定性评估允许的斜率波动阈值
const MIN_STEADY_POINTS = 12 // 稳定性评估最小分位点数
const KEPT_STEPS = 0.8 // 稳定性评估保留的较小波动比例

// 接近正态分布时的结论提示。
const NEAR_LINE = '分位点接近对角线，残差分布与正态分布较为接近。'
// 无法判断分布形态时的结论提示。
const UNREADABLE = '实测分位数缺少变化，无法判断残差分布形态。'
// 厚尾分布结论提示。
const HEAVY_TAILS =
  '两端向对角线外侧偏离，中部接近对角线。残差分布呈厚尾特征，可能存在少数误差较大的样本。'
// 薄尾分布结论提示。
const LIGHT_TAILS =
  '两端向对角线内侧收缩，残差分布呈薄尾特征，极端误差相对较少。'
// 右偏分布结论提示。
const SKEW_HIGH =
  '分位点整体向上弯曲，残差呈右偏特征。预测偏低时的极端误差相对较大。'
// 左偏分布结论提示。
const SKEW_LOW =
  '分位点整体向下弯曲，残差呈左偏特征。预测偏高时的极端误差相对较大。'
// 样本波动过大时的保守结论提示。
const TOO_SHAKY =
  '分位点未明显偏离对角线，但样本波动较大，尚不足以判断残差分布形态。'
const HEDGE_HEAD = '初步判断，' // 保守结论前缀
const HEDGE_TAIL = '样本分位数波动较大，此结论仅供参考。' // 保守结论后缀

/**
 * 将未知值规范化为记录对象数组。
 * @param value 待转换的原始值
 */
function itemsOf(value: unknown): Item[] {
  return (Array.isArray(value) ? value : []).map((one) => recordOf(one))
}

/**
 * 从记录对象中读取有限数值字段。
 * @param item 源记录对象
 * @param key 字段名
 */
function numberOf(item: Item, key: string): number | null {
  const value = item[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * 提取有效分位点并按分位位置升序排列。
 * @param items 原始条目列表
 */
function pointsOf(items: readonly Item[]): QqPoint[] {
  const kept: QqPoint[] = []
  for (const item of items) {
    const expected = numberOf(item, 'expected')
    const value = numberOf(item, 'value')
    const ratio = numberOf(item, 'ratio')
    if (expected === null || value === null || ratio === null) continue
    kept.push({ expected, value, ratio })
  }
  return kept.sort((one, other) => one.ratio - other.ratio)
}

/**
 * 判断报告块载荷是否为正态 QQ 分位点数据。
 * @param payload 报告块载荷
 */
export function isQq(payload: Item): boolean {
  const [first] = itemsOf(payload['items'])
  if (first === undefined) return false
  return 'expected' in first && 'ratio' in first && 'value' in first
}

/**
 * 查找离目标分位位置最近的分位点。
 * @param points 分位点列表
 * @param ratio 目标分位位置
 * @param fallback 默认回退点
 */
function nearest(
  points: readonly QqPoint[],
  ratio: number,
  fallback: QqPoint,
): QqPoint {
  return points.reduce(
    (best, one) =>
      Math.abs(one.ratio - ratio) < Math.abs(best.ratio - ratio) ? one : best,
    fallback,
  )
}

/** 分位点曲线的相对尺度与偏斜度描述。 */
interface Shape {
  /** 中段相对尺度比。 */
  centre: number
  /** 两端相对尺度比。 */
  tail: number
  /** 上下半段长度偏移比例。 */
  lean: number
}

/**
 * 计算分位点曲线的形状特征。
 * @param points 分位点列表
 */
function shapeOf(points: readonly QqPoint[]): Shape | null {
  const first = points[0]
  const last = points[points.length - 1]
  if (first === undefined || last === undefined) return null
  const low = nearest(points, LOW_QUARTILE, first)
  const high = nearest(points, HIGH_QUARTILE, first)
  const mid = nearest(points, HALF, first)
  const centreSpan = high.expected - low.expected
  const tailSpan = last.expected - first.expected
  const width = last.value - first.value
  if (!(centreSpan > 0) || !(tailSpan > 0) || !(width > 0)) return null
  return {
    centre: (high.value - low.value) / centreSpan,
    tail: width / tailSpan,
    lean: (last.value + first.value - 2 * mid.value) / width,
  }
}

/**
 * 计算数值序列的中位数。
 * @param values 输入数值序列
 */
function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((one, other) => one - other)
  const seat = Math.floor(sorted.length / 2)
  const middle = sorted[seat] ?? null
  if (sorted.length % 2 === 1 || middle === null) return middle
  const before = sorted[seat - 1]
  return before === undefined ? middle : (before + middle) / 2
}

/**
 * 计算评估区间内相邻分位点之间的斜率序列。
 * @param points 分位点列表
 */
function slopesOf(points: readonly QqPoint[]): number[] {
  const band = points.filter(
    (one) => one.ratio >= STEADY_LOW && one.ratio <= STEADY_HIGH,
  )
  if (band.length < MIN_STEADY_POINTS) return []
  const slopes: number[] = []
  for (let seat = 1; seat < band.length; seat += 1) {
    const before = band[seat - 1]
    const one = band[seat]
    if (before === undefined || one === undefined) return []
    const span = one.expected - before.expected
    if (!(span > 0)) return []
    slopes.push((one.value - before.value) / span)
  }
  return slopes
}

/**
 * 评估分位点曲线斜率的相对波动程度。
 * @param points 分位点列表
 */
function shakinessOf(points: readonly QqPoint[]): number | null {
  const slopes = slopesOf(points)
  const steps: number[] = []
  for (let seat = 1; seat < slopes.length; seat += 1) {
    const before = slopes[seat - 1]
    const one = slopes[seat]
    if (before === undefined || one === undefined) return null
    steps.push(Math.abs(one - before))
  }
  const kept = [...steps]
    .sort((one, other) => one - other)
    .slice(0, Math.floor(steps.length * KEPT_STEPS))
  const base = medianOf(slopes)
  if (base === null || !(base > 0) || kept.length === 0) return null
  const step = kept.reduce((sum, one) => sum + one, 0) / kept.length
  return step > 0 ? step / base : null
}

/**
 * 根据稳定性标记为结论文本添加保守修饰。
 * @param core 核心结论文本
 * @param steady 是否满足稳定性条件
 */
function worded(core: string, steady: boolean): string {
  return steady ? core : `${HEDGE_HEAD}${core}${HEDGE_TAIL}`
}

/**
 * 生成分位点偏离形态的自然语言结论。
 * @param points 分位点列表
 */
function verdictOf(points: readonly QqPoint[]): string {
  const shape = shapeOf(points)
  if (shape === null || !(shape.centre > 0) || !(shape.tail > 0)) {
    return UNREADABLE
  }
  const shaky = shakinessOf(points)
  const steady = shaky !== null && shaky <= STEADY_STEP
  if (shape.lean > LEANING) return worded(SKEW_HIGH, steady)
  if (shape.lean < -LEANING) return worded(SKEW_LOW, steady)
  const stretch = shape.tail / shape.centre
  if (stretch > 1 + FATTER) return worded(HEAVY_TAILS, steady)
  if (stretch < 1 - FATTER) return worded(LIGHT_TAILS, steady)
  return steady ? NEAR_LINE : TOO_SHAKY
}

/**
 * 将正态 QQ 报告块载荷构建为散点视图数据。
 * @param payload 报告块载荷
 */
export function buildQq(payload: Item): QqView | null {
  const points = pointsOf(itemsOf(payload['items']))
  if (points.length < MIN_POINTS) return null
  return {
    series: [
      {
        name: SERIES_NAME,
        points: points.map((one) => [one.expected, one.value] as const),
        draw: 'dots',
      },
    ],
    xLabel: X_LABEL,
    yLabel: Y_LABEL,
    note: `${grouped(points.length)} 个分位点；${verdictOf(points)}`,
  }
}
