/** @fileoverview 将 ROC、PR 与校准曲线报告数据转换为散点图视图模型。 */
import type { CurveKind, ProbabilityItem } from './reportBlocks'
import { breakdownOf, probabilityItemsOf } from './reportBlocks'
import type { ScatterRule, ScatterSeries } from './scatterGeometry'

/** 通用数据对象字典。 */
type Item = Record<string, unknown>

/** 可绘制的概率曲线类型。 */
export type DrawnCurve = Exclude<CurveKind, 'grid'>

/** 概率曲线展示视图数据。 */
export interface CurveView {
  series: ScatterSeries[]
  rules: ScatterRule[]
  xLabel: string
  yLabel: string
  diagonal: boolean // 是否显示对角参考线
  note: string // 图表下方补充说明文本
}

// 各曲线对应的轴名与序列名
const AXES: Record<DrawnCurve, { x: string; y: string; name: string }> = {
  roc: { x: '假正率', y: '真正率', name: 'ROC' },
  pr: { x: '召回率', y: '精确率', name: 'PR' },
  calibration: { x: '平均预测概率', y: '实际正类率', name: '校准' },
}

const DOTTED_POINTS = 20 // 同时绘制点与线的最大点数阈值

/** 曲线上的单个数据点。 */
interface Spot {
  x: number
  y: number
  isHollow: boolean
}

/**
 * 提取单个报告项在指定曲线上的坐标点。
 * @param item 概率分箱或阈值报告项
 * @param kind 曲线类型
 */
function spotOf(item: ProbabilityItem, kind: DrawnCurve): Spot | null {
  const pair =
    kind === 'roc'
      ? [item.fpr, item.tpr]
      : kind === 'pr'
        ? [item.recall, item.precision]
        : [item.predicted, item.actual]
  const [x, y] = pair
  if (x === null || x === undefined || y === null || y === undefined) {
    return null
  }
  return { x, y, isHollow: kind === 'calibration' && item.isSparse }
}

/**
 * 生成缺失数据点的说明文案。
 * @param kind 曲线类型
 * @param missing 被省略的数据点数
 */
function missingText(kind: DrawnCurve, missing: number): string {
  if (missing === 0) return ''
  if (kind === 'pr') {
    return `有 ${missing} 个阈值下未预测出正类样本，精确率无定义，图中已省略这些点。`
  }
  return `有 ${missing} 档的坐标算不出来，没画`
}

/**
 * 生成校准曲线低样本分箱的说明文案。
 * @param hollow 空心点数量
 * @param total 总点数
 */
function hollowText(hollow: number, total: number): string {
  if (hollow === 0) return ''
  return `共 ${total} 个分箱，其中 ${hollow} 个不足 10 个样本。空心标记表示样本量较少，实际正类比例的稳定性有限。`
}

/**
 * 组合图表下方的说明文字。
 * @param kind 曲线类型
 * @param spots 有效数据点列表
 * @param missing 被省略的数据点数
 */
function noteOf(
  kind: DrawnCurve,
  spots: readonly Spot[],
  missing: number,
): string {
  const hollow = spots.filter((spot) => spot.isHollow).length
  const lines = [
    kind === 'calibration'
      ? hollowText(hollow, spots.length)
      : `每个点是一个阈值：越往右上角，判成正类的门槛越低`,
    missingText(kind, missing),
  ]
  return lines.filter((line) => line !== '').join('；')
}

/**
 * 构建指定曲线需要的参考线列表。
 * @param payload 报告块载荷
 * @param kind 曲线类型
 */
function rulesOf(payload: Item, kind: DrawnCurve): ScatterRule[] {
  if (kind !== 'pr') return []
  const base = breakdownOf(payload).baseline
  if (base === null) return []
  return [{ at: base, label: '正类占比', intent: 'reference' }]
}

/**
 * 将报告块数据转换为指定概率曲线的视图对象。
 * @param payload 报告块载荷
 * @param kind 曲线类型
 */
export function buildCurve(payload: Item, kind: DrawnCurve): CurveView {
  const items = probabilityItemsOf(payload)
  const spots: Spot[] = []
  for (const item of items) {
    const spot = spotOf(item, kind)
    if (spot !== null) spots.push(spot)
  }
  const axes = AXES[kind]
  return {
    series: [
      {
        name: axes.name,
        points: spots.map((spot) => [spot.x, spot.y] as const),
        hollow: spots.map((spot) => spot.isHollow),
        draw: spots.length > DOTTED_POINTS ? 'line' : 'both',
      },
    ],
    rules: rulesOf(payload, kind),
    xLabel: axes.x,
    yLabel: axes.y,
    diagonal: kind !== 'pr',
    note: noteOf(kind, spots, items.length - spots.length),
  }
}
