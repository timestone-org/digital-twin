/** @fileoverview 折外预测汇总统计：计算平均绝对误差、分折统计及误差最大记录。 */

import type { ModelPrediction } from '@dt/contracts'

import { signedError } from '@/features/hvac/modelView'

const TOP_ERROR_COUNT = 5 // 最大误差榜单条数

/** 单折预测稳定性统计。 */
export interface FoldStat {
  fold: number
  hotMae: number | null
  count: number
}

/**
 * 计算预测记录的平均绝对误差，空集返回空值。
 * @param rows 预测记录列表
 */
export function meanAbsError(rows: readonly ModelPrediction[]): number | null {
  if (rows.length === 0) return null
  const sum = rows.reduce((acc, row) => acc + Math.abs(signedError(row)), 0)
  return sum / rows.length
}

/**
 * 按折号升序汇总预测样本数量及热行平均绝对误差。
 * @param rows 预测记录列表
 */
export function foldStatsOf(rows: readonly ModelPrediction[]): FoldStat[] {
  const byFold = new Map<number, ModelPrediction[]>()
  for (const row of rows) {
    const bucket = byFold.get(row.fold)
    if (bucket === undefined) byFold.set(row.fold, [row])
    else bucket.push(row)
  }
  return [...byFold.entries()]
    .sort(([left], [right]) => left - right)
    .map(([fold, items]) => ({
      fold,
      hotMae: meanAbsError(items.filter((row) => row.actual_minutes > 0)),
      count: items.length,
    }))
}

/**
 * 提取绝对误差最大的若干条预测记录。
 * @param rows 预测记录列表
 */
export function topErrorsOf(
  rows: readonly ModelPrediction[],
): ModelPrediction[] {
  return [...rows]
    .sort(
      (left, right) =>
        Math.abs(signedError(right)) - Math.abs(signedError(left)),
    )
    .slice(0, TOP_ERROR_COUNT)
}
