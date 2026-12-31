/** @fileoverview 公式库列表的展示辅助逻辑，负责分类文案、关键词筛选、分组排序、引用行适配与保存提示。 */

import type {
  DatasetFormulaDef,
  DatasetFormulaUsage,
  DtSelectOption,
} from '@dt/contracts'

// 预设与默认公式分类选项
export const FORMULA_CATEGORIES: readonly DtSelectOption[] = [
  { value: 'trend', label: '趋势' },
  { value: 'basic', label: '基础' },
  { value: 'energy', label: '能源' },
  { value: 'stat', label: '统计' },
  { value: 'custom', label: '自定义' },
]

export const DEFAULT_CATEGORY = 'custom' // 新建公式默认分类

/** 按分类聚合后的公式分组。 */
export interface FormulaGroup {
  key: string
  label: string
  items: DatasetFormulaDef[]
}

/**
 * 获取分类对应的显示名称，未知分类保留原值。
 * @param key 分类标识
 */
export function categoryLabel(key: string): string {
  return FORMULA_CATEGORIES.find((one) => one.value === key)?.label ?? key
}

/**
 * 生成分类下拉选项，必要时补入当前已有但不在预设表中的分类。
 * @param current 当前选中的分类值
 */
export function categoryOptions(current: string): DtSelectOption[] {
  const known = FORMULA_CATEGORIES.some((one) => one.value === current)
  return known || current === ''
    ? [...FORMULA_CATEGORIES]
    : [...FORMULA_CATEGORIES, { value: current, label: current }]
}

/**
 * 判断公式的标识、名称、说明或公式体是否匹配搜索关键词。
 * @param formula 公式定义
 * @param keyword 搜索关键词
 */
export function matchesKeyword(
  formula: DatasetFormulaDef,
  keyword: string,
): boolean {
  const word = keyword.trim().toLowerCase()
  if (word === '') return true
  const fields = [
    formula.code,
    formula.name,
    formula.description ?? '',
    formula.expression,
  ]
  return fields.some((field) => field.toLowerCase().includes(word))
}

/**
 * 按关键词筛选公式并按分类分组及名称排序。
 * @param items 全部公式列表
 * @param keyword 搜索关键词，为空时不过滤
 */
export function groupFormulas(
  items: readonly DatasetFormulaDef[],
  keyword: string,
): FormulaGroup[] {
  const buckets = new Map<string, DatasetFormulaDef[]>()
  for (const formula of items) {
    if (!matchesKeyword(formula, keyword)) continue
    const bucket = buckets.get(formula.category) ?? []
    bucket.push(formula)
    buckets.set(formula.category, bucket)
  }
  return [...buckets.entries()]
    .map(([key, list]) => ({
      key,
      label: categoryLabel(key),
      items: [...list].sort((left, right) =>
        left.name.localeCompare(right.name, 'zh-CN'),
      ),
    }))
    .sort((left, right) => left.label.localeCompare(right.label, 'zh-CN'))
}

/** 引用反查列表展示行。 */
export interface FormulaUsageRow extends DatasetFormulaUsage {
  id: string
}

/**
 * 将公式引用记录映射为带唯一行标识的展示行。
 * @param usages 公式引用列表
 */
export function usageRows(
  usages: readonly DatasetFormulaUsage[],
): FormulaUsageRow[] {
  return usages.map((usage) => ({ ...usage, id: usage.column_id }))
}

/**
 * 统计受影响的台账列数量与台账数量。
 * @param usages 公式引用列表
 */
export function affectedCounts(usages: readonly DatasetFormulaUsage[]): {
  columns: number
  tables: number
} {
  return {
    columns: usages.length,
    tables: new Set(usages.map((usage) => usage.table_id)).size,
  }
}

/**
 * 生成公式保存成功后的影响范围提示文案。
 * @param usages 受影响的引用列表
 * @param isSemantic 是否变更了公式体或形参口径
 */
export function savedMessage(
  usages: readonly DatasetFormulaUsage[],
  isSemantic: boolean,
): string {
  const { columns, tables } = affectedCounts(usages)
  if (columns === 0) return '公式已更新，当前暂无台账列引用。'
  if (!isSemantic) {
    return `公式已更新。已有 ${columns} 个台账列引用此公式，本次修改不影响计算结果。`
  }
  return (
    `公式已更新，涉及 ${tables} 张台账中的 ${columns} 列。新记录按更新后的公式计算，` +
    '历史记录需重算后更新。'
  )
}
