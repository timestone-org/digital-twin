/** @fileoverview 带自定义颜色的值规则表规整、评估与配置字段生成工具。 */
import type { ConfigField } from '@dt/contracts'

import {
  readArray,
  readBoolean,
  readEnum,
  readLooseNumber,
  readRecord,
  readTrimmedText,
} from './config'
import {
  evaluateThresholds,
  LEVEL_OPTIONS,
  OP_OPTIONS,
  THRESHOLD_LEVELS,
  THRESHOLD_OPS,
  type ThresholdLevel,
  type ThresholdOp,
  type ThresholdRule,
} from './thresholds'

/** 单条值规则配置，颜色为空时使用严重度语义色。 */
export interface ValueRule {
  op: ThresholdOp
  value: number
  /** 区间上界，无上界时为 null。 */
  value2: number | null
  /** 规则严重度等级。 */
  level: ThresholdLevel
  color: string
  label: string
  blink: boolean
}

/** 值规则命中结果。 */
export interface ValueHit {
  level: ThresholdLevel
  /** 生效颜色，未配置时取严重度语义色。 */
  color: string
  label: string
  blink: boolean
}

/**
 * 将值规则转换为阈值评估规则。
 * @param rule 已规整的值规则
 */
function toThresholdRule(rule: ValueRule): ThresholdRule {
  return {
    op: rule.op,
    value: rule.value,
    level: rule.level,
    blink: rule.blink,
    ...(rule.value2 === null ? {} : { value2: rule.value2 }),
  }
}

/**
 * 将单条原始配置项规整为值规则，无效项返回 null。
 * @param raw 原始规则配置项
 */
function toValueRule(raw: unknown): ValueRule | null {
  const row = readRecord(raw)
  const op = THRESHOLD_OPS.find((item) => item === row.op)
  if (op === undefined) return null
  const value = readLooseNumber(row.value)
  if (value === null) return null
  return {
    op,
    value,
    value2: readLooseNumber(row.value2),
    level: readEnum(row.level, THRESHOLD_LEVELS, 'warning'),
    color: readTrimmedText(row.color),
    label: readTrimmedText(row.label),
    blink: readBoolean(row.blink),
  }
}

/**
 * 将原始规则数组规整为有效值规则列表，过滤无效项。
 * @param raw 原始规则数组配置值
 */
export function normalizeValueRules(raw: unknown): ValueRule[] {
  const rules: ValueRule[] = []
  for (const row of readArray(raw)) {
    const rule = toValueRule(row)
    if (rule !== null) rules.push(rule)
  }
  return rules
}

/**
 * 按声明顺序评估值规则，返回首个命中结果；缺值或未命中返回 null。
 * @param value 待评估实时值
 * @param rules 已规整的值规则列表
 */
export function evaluateValueRules(
  value: unknown,
  rules: readonly ValueRule[],
): ValueHit | null {
  for (const rule of rules) {
    const hit = evaluateThresholds(value, [toThresholdRule(rule)])
    if (hit === null) continue
    return {
      level: hit.level,
      color: rule.color === '' ? hit.color : rule.color,
      label: rule.label,
      blink: hit.blink,
    }
  }
  return null
}

// 值规则命中条件配置字段
const CONDITION_FIELDS: readonly ConfigField[] = [
  {
    key: 'op',
    group: '命中条件',
    label: '判断',
    type: 'enum',
    default: 'gt',
    options: OP_OPTIONS,
    help: '选择读数与阈值的关系。区间内包含两个端点，区间外仅匹配小于较小端点或大于较大端点的读数。',
  },
  {
    key: 'value',
    group: '命中条件',
    label: '阈值',
    type: 'number',
    default: 0,
    help: '按绑定读数的单位填写，比较使用原始数值。例如温度达到 80 ℃ 时告警，选择「大于等于」并填 80。',
  },
  {
    key: 'value2',
    group: '命中条件',
    label: '阈值上界',
    type: 'number',
    when: { key: 'op', in: ['between', 'outside'] },
    help: '填写区间的另一端。例如 10 到 20 包含 10 和 20。缺少任一端点时，此条区间规则不参与匹配。',
  },
]

// 值规则命中展示配置字段
const RULE_PRESENTATION_FIELDS: readonly ConfigField[] = [
  {
    key: 'label',
    group: '命中后显示',
    label: '文案',
    type: 'string',
    help: '例如“压力偏高”。填入的文字也会成为配置列表中这一条规则的名称。',
    default: '',
  },
  {
    key: 'blink',
    group: '命中后显示',
    label: '闪烁',
    type: 'boolean',
    help: '该条规则命中时，用闪烁强调对应读数或数据行。',
    default: false,
  },
]

/**
 * 生成值规则数组配置字段定义。
 * @param key 字段键名
 * @param label 字段标签文本
 * @param help 字段说明文案
 * @param colorHelp 规则颜色子项说明文案
 */
export function valueRulesField(
  key = 'rules',
  label = '值规则',
  help = '规则从上到下匹配，只采用第一条命中结果。多个条件可能重叠时，将高危规则放前面。',
  colorHelp = '留空使用严重度的主题色，也可指定颜色，例如给不同温度区间使用不同色阶。',
): ConfigField {
  return {
    key,
    label,
    type: 'array',
    help,
    itemSchema: [
      ...CONDITION_FIELDS,
      {
        key: 'level',
        group: '命中后显示',
        label: '严重度',
        type: 'enum',
        default: 'warning',
        options: LEVEL_OPTIONS,
        help: '决定命中的严重度与默认颜色。「正常」也算命中，会阻止继续匹配后续规则。',
      },
      {
        key: 'color',
        group: '命中后显示',
        label: '颜色',
        type: 'color',
        default: '',
        help: colorHelp,
      },
      ...RULE_PRESENTATION_FIELDS,
    ],
    itemLabelKey: 'label',
    default: [],
  }
}
