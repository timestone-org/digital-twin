/**
 * @fileoverview 验证 info-list 阈值规则表的算子契约、输入规整、求值语义与字段定义。
 */
import { describe, expect, it } from 'vitest'

import {
  evaluateValueRules,
  normalizeValueRules,
  valueRulesField,
} from '../../../src/modules/info-list/rules'
import {
  levelColor,
  OP_OPTIONS,
  THRESHOLD_OPS,
} from '../../../src/shared/thresholds'

/** 验证八种比较算子的定义一致性与边界判定。 */
describe('八档算子', () => {
  /** 验证规则表字段算子选项与共享求值器算子列表一致。 */
  it('规则表提供的算子与求值器认得的逐字相同', () => {
    const field = valueRulesField()
    const op = field.itemSchema?.find((item) => item.key === 'op')

    expect(OP_OPTIONS.map((option) => option.value)).toEqual([...THRESHOLD_OPS])
    expect(op?.options?.map((option) => option.value)).toEqual([
      ...THRESHOLD_OPS,
    ])
  })

  /** 验证区间内与区间外算子均按闭区间边界判定。 */
  it('区间两档都是闭区间：端点算在区间内、不算在区间外', () => {
    const inside = normalizeValueRules([
      { op: 'between', value: 35, value2: 45, level: 'warning' },
    ])
    const outside = normalizeValueRules([
      { op: 'outside', value: 35, value2: 45, level: 'danger' },
    ])

    expect(evaluateValueRules(35, inside)).not.toBeNull()
    expect(evaluateValueRules(45, inside)).not.toBeNull()
    expect(evaluateValueRules(34.9, inside)).toBeNull()
    expect(evaluateValueRules(35, outside)).toBeNull()
    expect(evaluateValueRules(45, outside)).toBeNull()
    expect(evaluateValueRules(45.1, outside)).not.toBeNull()
  })

  /** 验证上下界倒置的区间仍可正确归一化判定。 */
  it('区间上下界倒着填也认，内部先归一', () => {
    const rules = normalizeValueRules([
      { op: 'between', value: 45, value2: 35, level: 'info' },
    ])

    expect(evaluateValueRules(40, rules)).not.toBeNull()
  })

  /** 验证缺少上界的区间规则一律判定为未命中。 */
  it('区间缺上界一律判不中——拿单值当区间比会让「10 到 20 报警」变成「≥10 就报警」', () => {
    const rules = normalizeValueRules([{ op: 'between', value: 10 }])

    expect(rules[0]?.value2).toBeNull()
    expect(evaluateValueRules(15, rules)).toBeNull()
    expect(evaluateValueRules(10, rules)).toBeNull()
  })

  /** 验证六个单值比较算子的命中结果。 */
  it('六个单值算子逐个认得出来', () => {
    const cases: [string, number, number, boolean][] = [
      ['lt', 10, 9, true],
      ['lte', 10, 10, true],
      ['gt', 10, 11, true],
      ['gte', 10, 10, true],
      ['eq', 10, 10, true],
      ['neq', 10, 10, false],
    ]

    for (const [op, bound, value, hits] of cases) {
      const rules = normalizeValueRules([{ op, value: bound }])
      expect(evaluateValueRules(value, rules) !== null).toBe(hits)
    }
  })
})

/** 验证规则列表归一化时的过滤与默认值回落。 */
describe('规整这道门', () => {
  /** 验证无法识别算子的规则被丢弃。 */
  it('认不出的算子整行丢掉——求值器会把它当区间比而静默错判', () => {
    const rules = normalizeValueRules([
      { op: 'approx', value: 10, value2: 20 },
      { op: 'gt', value: 10 },
    ])

    expect(rules).toHaveLength(1)
    expect(rules[0]?.op).toBe('gt')
  })

  /** 验证阈值为非有限数值的规则被丢弃。 */
  it('阈值非有限数整行丢掉', () => {
    expect(normalizeValueRules([{ op: 'gt', value: 'abc' }])).toEqual([])
    expect(normalizeValueRules([{ op: 'gt' }])).toEqual([])
    expect(normalizeValueRules([{ op: 'gt', value: Number.NaN }])).toEqual([])
  })

  /** 验证数字字符串格式的阈值可被解析为数值。 */
  it('带引号的数字也收——规则表是 JSON 粘贴的地方', () => {
    const rules = normalizeValueRules([
      { op: 'between', value: '35', value2: '45' },
    ])

    expect(rules[0]?.value).toBe(35)
    expect(rules[0]?.value2).toBe(45)
  })

  /** 验证非数组输入和脏元素返回空规则列表。 */
  it('非数组与脏行都不炸，只是空表', () => {
    expect(normalizeValueRules(undefined)).toEqual([])
    expect(normalizeValueRules('nope')).toEqual([])
    expect(normalizeValueRules([null, 3])).toEqual([])
  })

  /** 验证未知严重度回落为警告并保留裁剪后的文案与闪烁标志。 */
  it('严重度认不出时落到警告，闪烁与文案原样收下', () => {
    const rules = normalizeValueRules([
      { op: 'gt', value: 1, level: 'unknown', label: ' 偏高 ', blink: true },
    ])

    expect(rules[0]?.level).toBe('warning')
    expect(rules[0]?.label).toBe('偏高')
    expect(rules[0]?.blink).toBe(true)
  })
})

/** 验证命中颜色解析、优先级顺序与空值不命中语义。 */
describe('颜色与严重度是两件事', () => {
  /** 验证颜色留空时回落到严重度对应语义色。 */
  it('color 空串回落该 level 的语义色', () => {
    const rules = normalizeValueRules([
      { op: 'gt', value: 1, level: 'danger', color: '' },
    ])

    expect(evaluateValueRules(2, rules)?.color).toBe(levelColor('danger'))
  })

  /** 验证显式配置颜色覆盖语义色且保留原有严重度。 */
  it('填了 color 就用它，level 只管排序与算不算告警', () => {
    const rules = normalizeValueRules([
      {
        op: 'lt',
        value: 30,
        level: 'normal',
        color: 'var(--accent-primary)',
        label: '低温',
      },
    ])
    const hit = evaluateValueRules(25, rules)

    expect(hit?.color).toBe('var(--accent-primary)')
    expect(hit?.level).toBe('normal')
    expect(hit?.label).toBe('低温')
  })

  /** 验证多条规则同时满足时返回声明序中的首条规则。 */
  it('取声明序里的首个命中，所以高危必须排在预警之前', () => {
    const rules = normalizeValueRules([
      { op: 'gte', value: 90, level: 'danger', label: '超标' },
      { op: 'gte', value: 80, level: 'warning', label: '预警' },
    ])
    const flipped = normalizeValueRules([
      { op: 'gte', value: 80, level: 'warning', label: '预警' },
      { op: 'gte', value: 90, level: 'danger', label: '超标' },
    ])

    expect(evaluateValueRules(95, rules)?.level).toBe('danger')
    expect(evaluateValueRules(95, flipped)?.level).toBe('warning')
  })

  /** 验证空值、字符串及 NaN 均不触发规则命中。 */
  it('缺值与非数一律不命中，不给兜底色', () => {
    const rules = normalizeValueRules([{ op: 'gte', value: 0 }])

    expect(evaluateValueRules(null, rules)).toBeNull()
    expect(evaluateValueRules(undefined, rules)).toBeNull()
    expect(evaluateValueRules('80', rules)).toBeNull()
    expect(evaluateValueRules(Number.NaN, rules)).toBeNull()
  })

  /** 验证空规则列表不命中任何输入值。 */
  it('一条规则都没配时不命中', () => {
    expect(evaluateValueRules(80, [])).toBeNull()
  })

  /** 验证数值 0 正常参与规则判定。 */
  it('真实 0 参与判定', () => {
    const rules = normalizeValueRules([{ op: 'eq', value: 0, label: '停机' }])

    expect(evaluateValueRules(0, rules)?.label).toBe('停机')
  })
})

/** 验证规则表配置字段的结构定义。 */
describe('规则表字段', () => {
  /** 验证规则条目包含七个子字段且上界仅在区间算子下显示。 */
  it('行内七个子字段齐全，上界只在区间两档出现', () => {
    const field = valueRulesField()
    const keys = field.itemSchema?.map((item) => item.key)
    const upper = field.itemSchema?.find((item) => item.key === 'value2')

    expect(keys).toEqual([
      'op',
      'value',
      'value2',
      'level',
      'color',
      'label',
      'blink',
    ])
    expect(upper?.when).toEqual({ key: 'op', in: ['between', 'outside'] })
  })

  /** 验证自定义键名和标题的数组字段默认值及条目显示键。 */
  it('整块缺省是空表，行标题跟着文案走', () => {
    const field = valueRulesField('alarmRules', '告警规则')

    expect(field.key).toBe('alarmRules')
    expect(field.label).toBe('告警规则')
    expect(field.type).toBe('array')
    expect(field.default).toEqual([])
    expect(field.itemLabelKey).toBe('label')
  })

  /** 验证规则颜色字段类型为 color 且默认为空串。 */
  it('颜色那一格给的是取色控件且缺省留空', () => {
    const color = valueRulesField().itemSchema?.find(
      (item) => item.key === 'color',
    )

    expect(color?.type).toBe('color')
    expect(color?.default).toBe('')
  })
})
