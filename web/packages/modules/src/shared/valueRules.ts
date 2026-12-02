/**
 * @fileoverview 值规则表：行比 `shared/thresholds.ts` 的多一个 `color`，求值口径仍是
 * 那一份——逐条调 `evaluateThresholds` 取声明序里的首个命中，再用规则自己的颜色盖掉
 * 语义色（MODULE_INFO_CARD_DESIGN §3）。列表族与卡片族共用这一份。
 * ⚠ 求值器假定规则已规整：认不出的 `op` 在它那里查不到比较器，会掉进区间分支按 `outside`
 * 算（`value2` 缺席时则一律判不中），两种误判都不报错。这道门只能由本文件把住。
 */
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

/** 一条值规则。`color` 空串 = 跟随 `level` 的语义色。 */
export interface ValueRule {
  op: ThresholdOp
  value: number
  /** 区间上界，只有 `between` / `outside` 用得上；`null` = 没配。 */
  value2: number | null
  /** 只管严重度排序与「算不算告警」，不决定颜色。 */
  level: ThresholdLevel
  color: string
  label: string
  blink: boolean
}

/** 命中一条规则的结论。 */
export interface ValueHit {
  level: ThresholdLevel
  /** 规则自己的颜色，留空时回落该 `level` 的语义色。 */
  color: string
  label: string
  blink: boolean
}

/**
 * 一条值规则摊成求值器认的形状。
 * ⚠ `value2` 只在有值时写键：`exactOptionalPropertyTypes` 下写 `undefined` 与不写键
 * 不是一回事，而求值器判的正是「键在不在」。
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
 * 把配置里的一行规整成规则；认不出运算符或阈值就丢掉这一行。
 * ⚠ 阈值走 `readLooseNumber` 而不是 `readNumber`：规则表是手填与 JSON 粘贴的地方，
 * 带引号的 `'80'` 在 `readNumber` 眼里不是数，整条规则会被静默丢掉。
 * @param raw 配置数组里的一行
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
 * 把 `type: 'array'` 字段的原值规整成强类型规则表，脏行直接丢。
 * @param raw 配置里读出来的原值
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
 * 逐条求值，取声明序里的首个命中。
 * ⚠ 一条一条地调求值器而不是自己重写匹配：区间档缺上界判不中、`normal` 档也算命中、
 * 声明序取首个这三条口径因此只有一份真源。规则数 ≤8，多调几次的代价可以忽略。
 * @param value 实时值；缺值与非数一律不命中
 * @param rules 已经过 `normalizeValueRules` 规整的规则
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

/** 规则命中的运算符、阈值与区间上界。 */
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

/** 命中时采用的文案与闪烁效果。 */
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
 * 生成「值规则」配置字段，模块直接铺进自己的 `configSchema`。
 * ⚠ 颜色只填 `var(--…)` 引用：算出来的色值会原地钉死在一套配色上，换肤时不跟着走。
 * @param key 字段键
 * @param label 字段标签
 * @param help 标签旁的说明
 * @param colorHelp 规则行「颜色」一项的说明，模块按自己的配色场景举例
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
