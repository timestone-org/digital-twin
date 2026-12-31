/** @fileoverview 根据类别标签与混淆矩阵计算分类统计指标、行列占比与热力强度。 */

export const MAX_MATRIX_CLASSES = 20 // 热力矩阵允许展示的类别数上限

/** 混淆矩阵单个单元格的统计与热力信息。 */
export interface MatrixCell {
  readonly count: number
  /** 占所在行合计的比例，行合计为零时为 null。 */
  readonly share: number | null
  readonly isHit: boolean
  /** 归一化后的热力强度，取值范围 0 至 1。 */
  readonly heat: number
}

/** 单个类别的混淆矩阵统计结果。 */
export interface ClassStat {
  readonly label: string
  /** 真实与预测均属于该类的样本数。 */
  readonly hit: number
  /** 真实属于该类的样本总数。 */
  readonly support: number
  /** 被预测为该类的样本总数。 */
  readonly predicted: number
  readonly precision: number | null
  readonly recall: number | null
  readonly f1: number | null
  readonly actualShare: number | null
  readonly predictedShare: number | null
}

/** 混淆矩阵的完整汇总统计结果。 */
export interface MatrixStats {
  readonly labels: readonly string[]
  readonly cells: readonly (readonly MatrixCell[])[]
  readonly classes: readonly ClassStat[]
  readonly total: number
  readonly correct: number
  readonly accuracy: number | null
  /** 误判单元格中的最大样本数，全部分类正确时为 0。 */
  readonly missPeak: number
  /** 矩阵校验失败时的说明文本，有效时为空串。 */
  readonly issue: string
}

/** 混淆矩阵原始数据的解析结果。 */
interface Reading {
  readonly rows: readonly (readonly number[])[]
  readonly issue: string
}

/**
 * 安全读取指定下标的数值，越界时返回 0。
 *
 * @param values 数值数组
 * @param index 目标下标
 */
function at(values: readonly number[], index: number): number {
  return values[index] ?? 0
}

/**
 * 计算数值数组的总和。
 *
 * @param values 待求和的数值数组
 */
function sumOf(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0)
}

/**
 * 计算两数之比，分母非正时返回 null。
 *
 * @param part 分子数值
 * @param whole 分母数值
 */
function ratio(part: number, whole: number): number | null {
  return whole > 0 ? part / whole : null
}

/**
 * 根据精确率与召回率计算 F1 分数，无定义时返回 null。
 *
 * @param precision 精确率
 * @param recall 召回率
 */
function f1Of(precision: number | null, recall: number | null): number | null {
  if (precision === null || recall === null) return null
  const sum = precision + recall
  return sum > 0 ? (2 * precision * recall) / sum : null
}

/**
 * 查找非对角误判单元格中的最大计数。
 *
 * @param counts 计数方阵
 */
function missPeakOf(counts: readonly (readonly number[])[]): number {
  let peak = 0
  for (const [index, row] of counts.entries()) {
    for (const [column, count] of row.entries()) {
      if (column !== index && count > peak) peak = count
    }
  }
  return peak
}

/**
 * 计算单个单元格用于着色的热力强度。
 *
 * @param count 单元格样本数
 * @param share 单元格行内占比
 * @param isHit 是否位于对角线
 * @param peak 全表误判单元格的最大样本数
 */
function heatOf(
  count: number,
  share: number | null,
  isHit: boolean,
  peak: number,
): number {
  if (count <= 0) return 0
  if (isHit) return share ?? 0
  return peak > 0 ? Math.sqrt(count / peak) : 0
}

/**
 * 计算计数方阵各列合计。
 *
 * @param counts 计数方阵
 */
function columnTotals(counts: readonly (readonly number[])[]): number[] {
  const totals = counts.map(() => 0)
  for (const row of counts) {
    for (const [column, count] of row.entries()) {
      totals[column] = at(totals, column) + count
    }
  }
  return totals
}

/**
 * 校验并规整混淆矩阵为非负方阵。
 *
 * @param labels 类别标签列表
 * @param matrix 原始混淆矩阵
 */
function readCounts(
  labels: readonly string[],
  matrix: readonly (readonly (number | null)[])[],
): Reading {
  const size = labels.length
  if (matrix.length !== size) {
    return {
      rows: [],
      issue: `类别数为 ${size}，混淆矩阵行数为 ${matrix.length}，数量不一致，无法绘制矩阵。`,
    }
  }
  const rows: number[][] = []
  for (const [index, row] of matrix.entries()) {
    if (row.length !== size) {
      return {
        rows: [],
        issue: `第 ${index + 1} 行有 ${row.length} 格，${size} 个类目要 ${size} 格`,
      }
    }
    const counts: number[] = []
    for (const cell of row) {
      if (cell === null || !Number.isFinite(cell) || cell < 0) {
        return { rows: [], issue: `第 ${index + 1} 行有一格不是行数` }
      }
      counts.push(cell)
    }
    rows.push(counts)
  }
  return { rows, issue: '' }
}

/**
 * 构建包含占比与热力强度的混淆矩阵单元格二维表。
 *
 * @param counts 计数方阵
 * @param supports 各行合计列表
 * @param peak 全表误判单元格的最大样本数
 */
function cellsOf(
  counts: readonly (readonly number[])[],
  supports: readonly number[],
  peak: number,
): MatrixCell[][] {
  return counts.map((row, index) =>
    row.map((count, column) => {
      const share = ratio(count, at(supports, index))
      const isHit = column === index
      return { count, share, isHit, heat: heatOf(count, share, isHit, peak) }
    }),
  )
}

/**
 * 汇总单个类别的精确率、召回率、F1 与分布占比。
 *
 * @param label 类别名称
 * @param support 真实样本总数
 * @param predicted 预测样本总数
 * @param hit 命中样本数
 * @param total 全部样本总数
 */
function statOf(
  label: string,
  support: number,
  predicted: number,
  hit: number,
  total: number,
): ClassStat {
  const precision = ratio(hit, predicted)
  const recall = ratio(hit, support)
  return {
    label,
    hit,
    support,
    predicted,
    precision,
    recall,
    f1: f1Of(precision, recall),
    actualShare: ratio(support, total),
    predictedShare: ratio(predicted, total),
  }
}

/**
 * 由类别标签与混淆矩阵计算完整的分类统计结果。
 *
 * @param labels 类别标签列表
 * @param matrix 混淆矩阵二维数组
 */
export function buildMatrixStats(
  labels: readonly string[],
  matrix: readonly (readonly (number | null)[])[],
): MatrixStats {
  const reading = readCounts(labels, matrix)
  if (reading.issue !== '') {
    return {
      labels,
      cells: [],
      classes: [],
      total: 0,
      correct: 0,
      accuracy: null,
      missPeak: 0,
      issue: reading.issue,
    }
  }
  const counts = reading.rows
  const supports = counts.map(sumOf)
  const predicts = columnTotals(counts)
  const total = sumOf(supports)
  const correct = counts.reduce((sum, row, index) => sum + at(row, index), 0)
  const missPeak = missPeakOf(counts)
  return {
    labels,
    cells: cellsOf(counts, supports, missPeak),
    classes: counts.map((row, index) =>
      statOf(
        labels[index] ?? '',
        at(supports, index),
        at(predicts, index),
        at(row, index),
        total,
      ),
    ),
    total,
    correct,
    accuracy: ratio(correct, total),
    missPeak,
    issue: '',
  }
}
