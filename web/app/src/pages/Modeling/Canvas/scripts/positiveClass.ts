/** @fileoverview 按配置或分类评估指标判定二分类结果中的正类标签。 */
import type { ClassStat } from './matrixStats'

/** 正类判定结果的状态分类。 */
export type PositiveClassKind = 'found' | 'absent' | 'ambiguous' | 'unknown'

/** 正类判定结果及其标签文本。 */
export interface PositiveClass {
  readonly kind: PositiveClassKind
  /** 状态为 found 之外时为空串。 */
  readonly label: string
}

const CLOSE = 1e-12 // 比较两个浮点比率是否相等的容差
const NOTHING: PositiveClass = { kind: 'unknown', label: '' } // 无法判定正类时的默认结果

/**
 * 按显式配置的正类取值在类别统计中查找对应标签。
 *
 * @param classes 各类别的统计结果列表
 * @param configuredLabel 配置指定的正类标签数值
 */
function configuredClass(
  classes: readonly ClassStat[],
  configuredLabel: number,
): PositiveClass {
  const known = classes.find(
    (item) =>
      item.label.trim() !== '' && Number(item.label) === configuredLabel,
  )
  return known === undefined
    ? { kind: 'absent', label: '' }
    : { kind: 'found', label: known.label }
}

/**
 * 判断两个可空比率数值是否在容差内相等。
 *
 * @param left 左侧比率值
 * @param right 右侧比率值
 */
function same(left: number | null, right: number | null): boolean {
  if (left === null || right === null) return left === right
  return Math.abs(left - right) <= CLOSE * Math.max(1, Math.abs(left))
}

/**
 * 确定分类评估指标对应的正类标签及判定状态。
 *
 * @param classes 各类别的统计结果列表
 * @param metrics 汇总评估指标键值对列表
 * @param configuredLabel 配置指定的正类标签数值
 */
export function positiveClassOf(
  classes: readonly ClassStat[],
  metrics: readonly (readonly [string, number | null])[],
  configuredLabel?: number | null,
): PositiveClass {
  if (classes.length === 0) return NOTHING
  if (typeof configuredLabel === 'number') {
    return configuredClass(classes, configuredLabel)
  }
  const table = new Map(metrics)
  if (!['precision', 'recall'].every((key) => table.has(key))) return NOTHING
  const precision = table.get('precision') ?? null
  const recall = table.get('recall') ?? null
  if (precision === null && recall === null)
    return { kind: 'absent', label: '' }
  const hit = classes.filter(
    (item) => same(item.precision, precision) && same(item.recall, recall),
  )
  const only = hit.length === 1 ? hit[0] : undefined
  if (only === undefined) return { kind: 'ambiguous', label: '' }
  return { kind: 'found', label: only.label }
}
