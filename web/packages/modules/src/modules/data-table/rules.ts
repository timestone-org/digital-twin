/**
 * @fileoverview 数据表格值规则定义与求值函数，用于按列匹配阈值规则并返回命中样式。
 */
import type { ConfigField } from '@dt/contracts'

import { readArray, readEnum, readRecord } from '../../shared/config'
import {
  evaluateValueRules,
  normalizeValueRules,
  valueRulesField,
  type ValueHit,
  type ValueRule,
} from '../../shared/valueRules'
import {
  TABLE_RULE_COLUMN_VALUES,
  TABLE_RULE_COLUMNS,
  type TableRuleColumn,
} from './options'

export type { ValueHit, ValueRule } from '../../shared/valueRules'

export const TABLE_RULES_KEY = 'rules' // 值规则配置键

/** 指定适用列的数据表格值规则。 */
export interface TableRule {
  column: TableRuleColumn
  rule: ValueRule
}

/**
 * 将原始规则配置规整为带适用列的值规则列表。
 * @param raw 原始规则配置
 */
export function normalizeTableRules(raw: unknown): TableRule[] {
  const rules: TableRule[] = []
  for (const row of readArray(raw)) {
    const [rule] = normalizeValueRules([row])
    if (rule === undefined) continue
    rules.push({
      column: readEnum(readRecord(row).column, TABLE_RULE_COLUMN_VALUES, ''),
      rule,
    })
  }
  return rules
}

/**
 * 按声明顺序匹配指定单元格的首条命中规则。
 * @param value 单元格原始读数
 * @param column 单元格所属列键
 * @param rules 已规整的值规则列表
 */
export function evaluateTableRules(
  value: unknown,
  column: string,
  rules: readonly TableRule[],
): ValueHit | null {
  const scoped = rules
    .filter((entry) => entry.column === '' || entry.column === column)
    .map((entry) => entry.rule)
  return evaluateValueRules(value, scoped)
}

// 规则适用列选择器字段
const COLUMN_FIELD: ConfigField = {
  key: 'column',
  group: '命中条件',
  label: '适用列',
  type: 'enum',
  default: '',
  options: [...TABLE_RULE_COLUMNS],
  help: '按列键选择，例如 c2 只检查第二个绑定子槽。选择「全部列」会对每个数值单元格应用同一阈值。',
}

/**
 * 在规则字段的项配置前添加适用列选择字段。
 * @param base 基础值规则字段定义
 */
export function withColumnPicker(base: ConfigField): ConfigField {
  const rest = base.itemSchema
  return {
    ...base,
    itemSchema: rest === undefined ? [COLUMN_FIELD] : [COLUMN_FIELD, ...rest],
  }
}

/** 生成包含适用列选择的数据表格值规则字段定义。 */
export function tableRulesField(): ConfigField {
  return withColumnPicker(
    valueRulesField(
      TABLE_RULES_KEY,
      '值规则',
      '每个单元格按列键和原始数值从上到下匹配规则。命中首条后改变文字颜色，可开启闪烁；鼠标悬停可查看规则文案。',
    ),
  )
}
