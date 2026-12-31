/** @fileoverview 混淆矩阵单元格透明度、表宽计算与读数格式化。 */
import type { MatrixCell } from './matrixStats'
import { grouped, niceNumber } from './numbers'

const MIN_ALPHA = 0.12 // 非空热力格最小透明度
const MAX_ALPHA = 0.72 // 对角格最大透明度
const MISS_MAX_ALPHA = 0.7 // 判错格最大透明度
export const DEEP_ALPHA = 0.45 // 对角格切换深色文字的透明度阈值

export const TRUTH_WIDTH = 8 // 真实类别行头列宽（rem）
export const CLASS_WIDTH = 5.5 // 预测类别列宽（rem）
export const RECALL_WIDTH = 5.5 // 召回率列宽（rem）
export const SUPPORT_WIDTH = 5 // 样本支持度列宽（rem）

/**
 * 计算混淆矩阵单元格的热力透明度。
 * @param heat 0–1 的归一化热度值，0 表示空单元格
 * @param isHit 是否位于对角线上
 */
export function alphaOf(heat: number, isHit: boolean): number {
  if (heat <= 0) return 0
  const top = isHit ? MAX_ALPHA : MISS_MAX_ALPHA
  return MIN_ALPHA + heat * (top - MIN_ALPHA)
}

/**
 * 计算整张混淆矩阵表格的总宽度（rem）。
 * @param columnCount 类别列数量
 */
export function boardWidthRem(columnCount: number): number {
  return TRUTH_WIDTH + CLASS_WIDTH * columnCount + RECALL_WIDTH + SUPPORT_WIDTH
}

/**
 * 格式化 0–1 比率数值。
 * @param value 比率值，无定义时为 null
 */
export function rate(value: number | null): string {
  return niceNumber(value)
}

/**
 * 生成单个混淆矩阵单元格的悬浮提示文案。
 * @param cell 单元格统计数据
 * @param truth 实际类别名称
 * @param guess 预测类别名称
 */
export function hintOf(cell: MatrixCell, truth: string, guess: string): string {
  return `实际为「${truth}」、预测为「${guess}」的样本共 ${grouped(cell.count)} 个，占该实际类别的 ${rate(cell.share)}`
}
