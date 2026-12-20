/** @fileoverview 将阈值网格载荷转换为可查询表结构与单档混淆矩阵指标。 */
import { grouped, niceNumber } from './numbers'
import { probabilityItemsOf } from './reportBlocks'
import type { StatItem } from './statCards'

/** 通用键值记录对象。 */
type Item = Record<string, unknown>

export const POSITIVE_LABEL = '正类' // 正类展示标签
export const NEGATIVE_LABEL = '负类' // 负类展示标签

/** 单个阈值档位及其四格计数。 */
export interface ThresholdRow {
  /** 阈值展示文本。 */
  text: string
  threshold: number
  truePositive: number
  falsePositive: number
  trueNegative: number
  falseNegative: number
}

/** 阈值网格数据及默认参考档位。 */
export interface ThresholdGrid {
  /** 按阈值升序排列的档位列表。 */
  rows: ThresholdRow[]
  /** 原始评估参考阈值。 */
  trainedThreshold: number | null
  /** 默认选中的档位索引。 */
  trainedSeat: number
  /** 默认档位是否精确等于参考阈值。 */
  isExact: boolean
}

/** 阈值网格首尾端点展示文本。 */
export interface ThresholdEnds {
  low: string
  high: string
}

/** 选定阈值档位后的展示数据。 */
export interface ThresholdStand {
  text: string
  labels: readonly string[]
  matrix: number[][]
  cards: StatItem[]
  summary: string
  /** 当前阈值与评估参考阈值的差异说明。 */
  offset: string
}

// 无可用阈值档位时的默认展示数据
const EMPTY_STAND: ThresholdStand = {
  text: '',
  labels: [],
  matrix: [],
  cards: [],
  summary: '暂无可用阈值',
  offset: '',
}

/**
 * 计算两个数的比值，分母为零时返回 null。
 * @param top 分子数值
 * @param bottom 分母数值
 */
function ratio(top: number, bottom: number): number | null {
  return bottom === 0 ? null : top / bottom
}

/**
 * 计算精确率与召回率的调和均值，无定义时返回 null。
 * @param precision 精确率数值
 * @param recall 召回率数值
 */
function f1Of(precision: number | null, recall: number | null): number | null {
  if (precision === null || recall === null) return null
  const sum = precision + recall
  return sum > 0 ? (2 * precision * recall) / sum : null
}

/**
 * 从载荷中提取四格齐全的阈值档位并升序排列。
 * @param payload 报告块载荷对象
 */
function rowsOf(payload: Item): ThresholdRow[] {
  const found: ThresholdRow[] = []
  for (const item of probabilityItemsOf(payload)) {
    const { threshold, truePositive, falsePositive } = item
    const { trueNegative, falseNegative } = item
    if (threshold === null || truePositive === null) continue
    if (falsePositive === null || trueNegative === null) continue
    if (falseNegative === null) continue
    found.push({
      text: item.name,
      threshold,
      truePositive,
      falsePositive,
      trueNegative,
      falseNegative,
    })
  }
  return found.sort((left, right) => left.threshold - right.threshold)
}

/**
 * 查找最接近参考阈值的档位索引。
 * @param rows 阈值档位列表
 * @param trained 评估参考阈值
 */
function nearestSeat(
  rows: readonly ThresholdRow[],
  trained: number | null,
): number {
  if (rows.length === 0) return 0
  if (trained === null) return rows.length - 1
  let seat = 0
  let best = Number.POSITIVE_INFINITY
  for (const [index, row] of rows.entries()) {
    const gap = Math.abs(row.threshold - trained)
    if (gap < best) {
      best = gap
      seat = index
    }
  }
  return seat
}

/**
 * 构建阈值网格并定位默认参考档位。
 * @param payload 报告块载荷对象
 * @param trained 评估参考阈值
 */
export function buildThresholdGrid(
  payload: Item,
  trained: number | null,
): ThresholdGrid {
  const rows = rowsOf(payload)
  const seat = nearestSeat(rows, trained)
  const found = rows[seat]
  return {
    rows,
    trainedThreshold: trained,
    trainedSeat: seat,
    isExact:
      found !== undefined && trained !== null && found.threshold === trained,
  }
}

/**
 * 计算指定阈值档位的四项分类指标卡片数据。
 * @param row 目标阈值档位
 */
function cardsOf(row: ThresholdRow): StatItem[] {
  const total =
    row.truePositive + row.falsePositive + row.trueNegative + row.falseNegative
  const guessed = row.truePositive + row.falsePositive
  const real = row.truePositive + row.falseNegative
  const precision = ratio(row.truePositive, guessed)
  const recall = ratio(row.truePositive, real)
  return [
    {
      key: 'accuracy',
      label: '准确率',
      value: ratio(row.truePositive + row.trueNegative, total),
    },
    { key: 'precision', label: '精确率', value: precision },
    { key: 'recall', label: '召回率', value: recall },
    { key: 'f1', label: 'F1', value: f1Of(precision, recall) },
  ]
}

/**
 * 生成当前阈值档位与评估参考阈值的偏差说明文本。
 * @param row 目标阈值档位
 * @param grid 阈值网格对象
 */
function offsetOf(row: ThresholdRow, grid: ThresholdGrid): string {
  const trained = grid.trainedThreshold
  if (trained === null) {
    return '本次评估未预测出正类样本，无可比较的判定阈值。'
  }
  const gap = row.threshold - trained
  const original = grid.rows[grid.trainedSeat]
  const at =
    grid.isExact && original?.text === '全判负类'
      ? '原始评估将所有样本判为负类'
      : `评估时预测为正类的最低概率为 ${niceNumber(trained)}`
  if (gap === 0)
    return `${at}。当前阈值与评估参考值一致，四项指标均来自本次评估结果。`
  const way = gap > 0 ? '高' : '低'
  const more = gap > 0 ? '预测为正类的样本通常越少' : '预测为正类的样本通常越多'
  return `${at}，试算阈值比评估参考值${way} ${niceNumber(Math.abs(gap))}。阈值越${way}，${more}。`
}

/**
 * 生成指定档位索引处的混淆矩阵、指标卡与文字摘要。
 * @param grid 阈值网格对象
 * @param seat 档位索引
 */
export function standAt(grid: ThresholdGrid, seat: number): ThresholdStand {
  const row = grid.rows[seat]
  if (row === undefined) return EMPTY_STAND
  const total =
    row.truePositive + row.falsePositive + row.trueNegative + row.falseNegative
  const right = row.truePositive + row.trueNegative
  return {
    text: row.text,
    labels: [POSITIVE_LABEL, NEGATIVE_LABEL],
    matrix: [
      [row.truePositive, row.falseNegative],
      [row.falsePositive, row.trueNegative],
    ],
    cards: cardsOf(row),
    summary: `阈值为 ${row.text}。共 ${grouped(total)} 个样本，分类正确 ${grouped(right)} 个，预测为正类 ${grouped(row.truePositive + row.falsePositive)} 个。`,
    offset: offsetOf(row, grid),
  }
}

/**
 * 获取阈值网格首尾两个档位的展示文本。
 * @param grid 阈值网格对象
 */
export function endsOf(grid: ThresholdGrid): ThresholdEnds {
  const low = grid.rows[0]
  const high = grid.rows[grid.rows.length - 1]
  if (low === undefined || high === undefined) return { low: '', high: '' }
  return { low: low.text, high: high.text }
}
