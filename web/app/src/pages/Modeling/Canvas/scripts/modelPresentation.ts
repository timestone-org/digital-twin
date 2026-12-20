/** @fileoverview 基于算子配置 Schema 生成算法选项、检索文本与展示名称。 */
import type { ModelingOperator } from '@dt/contracts'
import { fieldsOf } from '@/features/modeling-config/scripts/schemaForm'

// 常见算法品牌检索别名映射
const BRAND_SEARCH_ALIASES: Readonly<Record<string, string>> = {
  xgboost: 'xgb xgboost',
  lightgbm: 'lgb lgbm lightgbm',
  catboost: 'catboost',
}

/**
 * 提取算子配置中的算法选项列表。
 * @param operator 算子定义
 */
export function algorithmOptions(operator: ModelingOperator) {
  return (
    fieldsOf(operator.config_schema).find((field) => field.key === 'algorithm')
      ?.options ?? []
  )
}
/**
 * 构建用于算子检索的小写关键字文本。
 * @param operator 算子定义
 */
export function operatorSearchText(operator: ModelingOperator): string {
  return [
    operator.name,
    operator.code,
    operator.description,
    ...algorithmOptions(operator).flatMap((option) => [
      option.value,
      option.value.replaceAll('_', ' '),
      option.value.replaceAll('_', ''),
      option.label,
      BRAND_SEARCH_ALIASES[option.value] ?? '',
    ]),
  ]
    .join(' ')
    .toLowerCase()
}
/**
 * 解析模型或算子配置对应的算法展示名称。
 * @param operator 算子定义
 * @param config 算子配置字典
 * @param raw 原始算法或算子标识
 */
export function modelAlgorithmName(
  operator: ModelingOperator | undefined,
  config: Readonly<Record<string, unknown>>,
  raw: string,
): string {
  if (!operator) return raw
  const fields = fieldsOf(operator.config_schema)
  const selector = fields.find(
    (field) => field.key === 'algorithm' || field.key === 'shape',
  )
  const selected = selector ? config[selector.key] : undefined
  const label = selector?.options.find(
    (option) => option.value === selected || option.value === raw,
  )?.label
  if (label) return label
  if (typeof selected === 'string' && selected !== '' && raw === operator.code)
    return selected
  return operator.code === raw ? operator.name : raw
}
