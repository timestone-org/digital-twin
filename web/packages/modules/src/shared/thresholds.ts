/** @fileoverview 告警阈值规则规整、匹配评估与主题语义色映射工具。 */
import type { ConfigOption } from '@dt/contracts'

import {
  readArray,
  readBoolean,
  readEnum,
  readNumber,
  readRecord,
  readTrimmedText,
} from './config'
import { isPresent } from './format'

export const THRESHOLD_LEVELS = ['normal', 'info', 'warning', 'danger'] as const // 严重度升序列表
/** 告警严重度等级类型。 */
export type ThresholdLevel = (typeof THRESHOLD_LEVELS)[number]

// 阈值比较运算符列表
export const THRESHOLD_OPS = [
  'lt',
  'lte',
  'gt',
  'gte',
  'between',
  'outside',
  'eq',
  'neq',
] as const
/** 阈值比较运算符类型。 */
export type ThresholdOp = (typeof THRESHOLD_OPS)[number]

/** 单条告警阈值规则。 */
export interface ThresholdRule {
  op: ThresholdOp
  value: number
  /** 区间上界，仅用于区间匹配运算符。 */
  value2?: number
  level: ThresholdLevel
  label?: string
  blink?: boolean
}

/** 阈值规则命中结果。 */
export interface ThresholdHit {
  level: ThresholdLevel
  /** 严重度对应的主题颜色 CSS 变量引用。 */
  color: string
  blink: boolean
  label?: string
}

// 严重度排序权重表
export const SEVERITY_RANK: Record<ThresholdLevel, number> = {
  normal: 0,
  info: 1,
  warning: 2,
  danger: 3,
}

// 严重度对应的主题颜色 CSS 变量
export const LEVEL_VAR: Record<ThresholdLevel, string> = {
  normal: 'var(--state-success)',
  info: 'var(--state-info)',
  warning: 'var(--state-warning)',
  danger: 'var(--state-danger)',
}

/**
 * 获取严重度等级对应的主题颜色 CSS 变量引用。
 * @param level 严重度等级
 */
export function levelColor(level: ThresholdLevel): string {
  return LEVEL_VAR[level]
}

/**
 * 判断严重度等级是否属于告警级别。
 * @param level 严重度等级
 */
export function isAlarmLevel(level: ThresholdLevel): boolean {
  return SEVERITY_RANK[level] > SEVERITY_RANK.normal
}

// 单值比较运算符映射表
const COMPARATORS: Partial<
  Record<ThresholdOp, (value: number, bound: number) => boolean>
> = {
  lt: (value, bound) => value < bound,
  lte: (value, bound) => value <= bound,
  gt: (value, bound) => value > bound,
  gte: (value, bound) => value >= bound,
  eq: (value, bound) => value === bound,
  neq: (value, bound) => value !== bound,
}

/**
 * 判断数值是否命中单条阈值规则，区间规则缺上界时不命中。
 * @param value 待评估数值
 * @param rule 已规整的阈值规则
 */
function matchRule(value: number, rule: ThresholdRule): boolean {
  const compare = COMPARATORS[rule.op]
  if (compare !== undefined) return compare(value, rule.value)
  const upper = rule.value2
  if (upper === undefined) return false
  const low = Math.min(rule.value, upper)
  const high = Math.max(rule.value, upper)
  return rule.op === 'between'
    ? value >= low && value <= high
    : value < low || value > high
}

/**
 * 按声明顺序评估阈值规则，返回首个命中结果；缺值或未命中返回 null。
 * @param value 待评估实时值
 * @param rules 已规整的阈值规则列表
 */
export function evaluateThresholds(
  value: unknown,
  rules: readonly ThresholdRule[],
): ThresholdHit | null {
  if (!isPresent(value)) return null
  for (const rule of rules) {
    if (!matchRule(value, rule)) continue
    return {
      level: rule.level,
      color: levelColor(rule.level),
      blink: rule.blink === true,
      ...(rule.label !== undefined ? { label: rule.label } : {}),
    }
  }
  return null
}

/**
 * 将单条原始配置项规整为阈值规则，无效项返回 null。
 * @param raw 原始规则配置项
 */
function toRule(raw: unknown): ThresholdRule | null {
  const row = readRecord(raw)
  const op = THRESHOLD_OPS.find((item) => item === row.op)
  if (op === undefined) return null
  const value = readNumber(row.value, Number.NaN)
  if (!Number.isFinite(value)) return null
  const upper = readNumber(row.value2, Number.NaN)
  const label = readTrimmedText(row.label)
  return {
    op,
    value,
    level: readEnum(row.level, THRESHOLD_LEVELS, 'warning'),
    blink: readBoolean(row.blink),
    ...(Number.isFinite(upper) ? { value2: upper } : {}),
    ...(label !== '' ? { label } : {}),
  }
}

/**
 * 将原始规则数组规整为有效阈值规则列表，过滤无效项。
 * @param raw 原始规则数组配置值
 */
export function normalizeRules(raw: unknown): ThresholdRule[] {
  const rules: ThresholdRule[] = []
  for (const row of readArray(raw)) {
    const rule = toRule(row)
    if (rule !== null) rules.push(rule)
  }
  return rules
}

// 阈值运算符下拉选项
export const OP_OPTIONS: ConfigOption[] = [
  { value: 'lt', label: '< 小于' },
  { value: 'lte', label: '≤ 小于等于' },
  { value: 'gt', label: '> 大于' },
  { value: 'gte', label: '≥ 大于等于' },
  { value: 'between', label: '区间内 [a,b]' },
  { value: 'outside', label: '区间外' },
  { value: 'eq', label: '= 等于' },
  { value: 'neq', label: '≠ 不等于' },
]

// 严重度等级下拉选项
export const LEVEL_OPTIONS: ConfigOption[] = [
  { value: 'normal', label: '正常（绿）' },
  { value: 'info', label: '提示（蓝）' },
  { value: 'warning', label: '警告（黄）' },
  { value: 'danger', label: '危险（红）' },
]
