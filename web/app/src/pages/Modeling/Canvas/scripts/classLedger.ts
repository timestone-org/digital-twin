/** @fileoverview 逐类总账计算模块，将混淆矩阵整理为按支持度、F1 与最常误判统计的表格行并支持排序。 */
import type { ClassStat, MatrixCell, MatrixStats } from './matrixStats'

// 可排序的总账列键。
export const LEDGER_KEYS = ['support', 'f1', 'miss'] as const

/** 总账可排序列键联合类型。 */
export type LedgerKey = (typeof LEDGER_KEYS)[number]

/** 单个类目在逐类总账中的行数据。 */
export interface LedgerRow {
  readonly id: string
  readonly label: string
  /** 该类目的真实样本数。 */
  readonly support: number
  readonly f1: number | null
  /** 最常误判的目标类目名；无误判时为空串。 */
  readonly missLabel: string
  readonly missCount: number
}

// 默认按 F1 升序排列。
export const DEFAULT_LEDGER_SORT: { key: LedgerKey; desc: boolean } = {
  key: 'f1',
  desc: false,
}

/**
 * 判断字符串是否为合法的总账排序列键。
 * @param value 待判断的列键字符串
 */
export function isLedgerKey(value: string): value is LedgerKey {
  return LEDGER_KEYS.some((key) => key === value)
}

/**
 * 获取单行中误判次数最多的目标类目与次数。
 * @param cells 当前行的矩阵单元格列表
 * @param labels 矩阵列名列表
 */
function worstMissOf(
  cells: readonly MatrixCell[],
  labels: readonly string[],
): { label: string; count: number } {
  let seat = -1
  let peak = 0
  for (const [column, cell] of cells.entries()) {
    if (cell.isHit || cell.count <= peak) continue
    seat = column
    peak = cell.count
  }
  return { label: seat < 0 ? '' : (labels[seat] ?? ''), count: peak }
}

/**
 * 将单个类目统计及矩阵行构建为总账行。
 * @param stat 类目统计信息
 * @param index 类目在矩阵中的行索引
 * @param cells 当前行的矩阵单元格列表
 * @param labels 矩阵列名列表
 */
function rowOf(
  stat: ClassStat,
  index: number,
  cells: readonly MatrixCell[],
  labels: readonly string[],
): LedgerRow {
  const miss = worstMissOf(cells, labels)
  return {
    id: `class-${index}`,
    label: stat.label,
    support: stat.support,
    f1: stat.f1,
    missLabel: miss.label,
    missCount: miss.count,
  }
}

/**
 * 根据混淆矩阵统计生成逐类总账行列表。
 * @param stats 混淆矩阵统计结果
 */
export function buildClassLedger(stats: MatrixStats): LedgerRow[] {
  return stats.classes.map((stat, index) =>
    rowOf(stat, index, stats.cells[index] ?? [], stats.labels),
  )
}

/**
 * 读取总账行在指定排序列上的数值。
 * @param row 总账行数据
 * @param key 排序列键
 */
function valueOf(row: LedgerRow, key: LedgerKey): number | null {
  if (key === 'support') return row.support
  if (key === 'f1') return row.f1
  return row.missCount
}

/**
 * 按指定列与方向返回排序后的总账行副本，不修改原数组。
 * @param rows 原始总账行列表
 * @param sort 排序键与降序标记
 */
export function sortLedger(
  rows: readonly LedgerRow[],
  sort: { key: string; desc: boolean },
): LedgerRow[] {
  if (!isLedgerKey(sort.key)) return [...rows]
  const key = sort.key
  const turn = sort.desc ? -1 : 1
  return [...rows].sort((left, right) => {
    const one = valueOf(left, key)
    const other = valueOf(right, key)
    if (one === null || other === null) {
      return one === other ? 0 : one === null ? 1 : -1
    }
    return (one - other) * turn
  })
}
