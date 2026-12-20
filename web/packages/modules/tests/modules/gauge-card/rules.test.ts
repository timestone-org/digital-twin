/**
 * @fileoverview 验证共享值规则表的规整校验、命中求值优先级及配置字段结构契约。
 */
import { describe, expect, it } from 'vitest'

import {
  evaluateValueRules,
  normalizeValueRules,
  valueRulesField,
} from '../../../src/shared/valueRules'

/**
 * 规整原始规则数组并对指定输入值执行求值。
 * @param value 待评估的读数值
 * @param rows 原始规则条目数组
 */
function hitOf(
  value: unknown,
  rows: unknown[],
): ReturnType<typeof evaluateValueRules> {
  return evaluateValueRules(value, normalizeValueRules(rows))
}

/** 校验值规则规整过滤与默认值补全。 */
describe('规整这道门', () => {
  /** 确认包含未知运算符的规则行被丢弃。 */
  it('认不出的运算符整行丢掉——留着它会掉进区间分支按 outside 误判', () => {
    expect(normalizeValueRules([{ op: 'nope', value: 1 }])).toEqual([])
  })

  /** 确认阈值非数字或缺失的规则行被丢弃。 */
  it('阈值不是数的整行丢掉', () => {
    expect(normalizeValueRules([{ op: 'gt', value: '不是数' }])).toEqual([])
    expect(normalizeValueRules([{ op: 'gt' }])).toEqual([])
  })

  /** 确认数字字符串阈值可被正确解析为数值。 */
  it('带引号的数字收得下——规则表是手填与 JSON 粘贴的地方', () => {
    expect(normalizeValueRules([{ op: 'gt', value: '80' }])[0]?.value).toBe(80)
  })

  /** 确认规整后的规则行补全标准默认字段值。 */
  it('一行的缺省：预警、无色、无文案、不闪', () => {
    expect(normalizeValueRules([{ op: 'gte', value: 0 }])[0]).toEqual({
      op: 'gte',
      value: 0,
      value2: null,
      level: 'warning',
      color: '',
      label: '',
      blink: false,
    })
  })

  /** 确认未知严重度回落为 warning。 */
  it('严重度只认白名单，认不出的回落预警', () => {
    expect(
      normalizeValueRules([{ op: 'gt', value: 1, level: 'fatal' }])[0]?.level,
    ).toBe('warning')
  })

  /** 确认颜色与文案字段去除首尾空白字符。 */
  it('颜色与文案两头空白都去掉', () => {
    const rule = normalizeValueRules([
      { op: 'gt', value: 1, color: ' var(--state-info) ', label: ' 偏高 ' },
    ])[0]

    expect(rule?.color).toBe('var(--state-info)')
    expect(rule?.label).toBe('偏高')
  })

  /** 确认非数组输入安全返回空规则表。 */
  it('不是数组的原值给空表，不抛', () => {
    expect(normalizeValueRules(undefined)).toEqual([])
    expect(normalizeValueRules('[]')).toEqual([])
  })
})

/** 校验值规则按声明顺序命中首条匹配项的求值契约。 */
describe('声明序取首个命中', () => {
  const pressure = [
    { op: 'gt', value: 90, level: 'danger', color: 'var(--state-danger)' },
    { op: 'gt', value: 75, level: 'warning', color: 'var(--state-warning)' },
    { op: 'lt', value: 20, level: 'info', color: 'var(--accent-primary)' },
    { op: 'between', value: 20, value2: 75, level: 'normal', color: '' },
  ]

  /** 确认多条规则同时满足时返回声明序靠前的命中项。 */
  it('两档都超时命中最严重的那一条——高危必须排在预警之前', () => {
    expect(hitOf(95, pressure)?.level).toBe('danger')
  })

  /** 确认仅满足单条规则时返回对应命中结果。 */
  it('只超一档时命中那一档', () => {
    expect(hitOf(80, pressure)?.color).toBe('var(--state-warning)')
  })

  /** 确认区间规则命中正常档并返回语义成功色。 */
  it('区间档也算命中，正常也是一档结论', () => {
    const hit = hitOf(50, pressure)

    expect(hit?.level).toBe('normal')
    expect(hit?.color).toBe('var(--state-success)')
  })

  /** 确认留空颜色时回落至严重度对应的语义色。 */
  it('颜色留空时回落该严重度的语义色', () => {
    expect(hitOf(10, [{ op: 'lt', value: 20, level: 'info' }])?.color).toBe(
      'var(--state-info)',
    )
  })

  /** 确认自定义颜色覆盖严重度默认语义色。 */
  it('严重度只管排序，颜色由规则自己说了算', () => {
    const hit = hitOf(95, [
      { op: 'gt', value: 90, level: 'normal', color: 'var(--chart-hot)' },
    ])

    expect(hit?.level).toBe('normal')
    expect(hit?.color).toBe('var(--chart-hot)')
  })

  /** 确认缺失上界的区间规则判定为不命中。 */
  it('区间档缺上界一律判不中：拿单值当区间比会让「10 到 20 报警」变成「≥10 就报警」', () => {
    expect(
      hitOf(15, [{ op: 'between', value: 10, level: 'danger' }]),
    ).toBeNull()
  })

  /** 确认区间外规则在双侧越界时命中、区间内不命中。 */
  it('区间外那一档两头都算', () => {
    const outside = [{ op: 'outside', value: 10, value2: 20, level: 'danger' }]

    expect(hitOf(5, outside)?.level).toBe('danger')
    expect(hitOf(25, outside)?.level).toBe('danger')
    expect(hitOf(15, outside)).toBeNull()
  })

  /** 确认等值规则正确匹配离散读数。 */
  it('等于那一档给档位量这类离散读数用', () => {
    const gears = [
      {
        op: 'eq',
        value: 0,
        level: 'normal',
        color: 'var(--state-warning)',
        label: '停机',
      },
      {
        op: 'eq',
        value: 1,
        level: 'normal',
        color: 'var(--state-info)',
        label: '低速',
      },
    ]

    expect(hitOf(1, gears)?.label).toBe('低速')
    expect(hitOf(2, gears)).toBeNull()
  })

  /** 确认缺失值或非数值输入返回 null。 */
  it('缺值与非数一律不命中：凭空一个绿色等于宣布「一切正常」', () => {
    const rules = [{ op: 'lt', value: 100, level: 'normal' }]

    expect(hitOf(undefined, rules)).toBeNull()
    expect(hitOf('80', rules)).toBeNull()
    expect(hitOf(Number.NaN, rules)).toBeNull()
  })

  /** 确认空规则列表直接返回 null。 */
  it('一条规则都没有时给 null，不给兜底色', () => {
    expect(evaluateValueRules(80, [])).toBeNull()
  })

  /** 确认命中结果完整透传闪烁标志与文案。 */
  it('闪烁与文案跟着命中的那一条走', () => {
    const hit = hitOf(99, [{ op: 'gt', value: 90, label: '超限', blink: true }])

    expect(hit).toEqual({
      level: 'warning',
      color: 'var(--state-warning)',
      label: '超限',
      blink: true,
    })
  })
})

/** 校验值规则配置字段工厂的默认属性与子字段结构。 */
describe('配置字段', () => {
  const field = valueRulesField()

  /** 确认默认生成的字段键名、标签、类型与说明。 */
  it('缺省的键、标签与说明', () => {
    expect(field.key).toBe('rules')
    expect(field.label).toBe('值规则')
    expect(field.type).toBe('array')
    expect(field.help).toContain('高危规则放前面')
  })

  /** 确认可自定义字段键名、标签和说明文本。 */
  it('键与标签可以改，同一块上摆两张表时用得着', () => {
    const other = valueRulesField('targetRules', '完成率规则', '判完成率')

    expect(other.key).toBe('targetRules')
    expect(other.label).toBe('完成率规则')
    expect(other.help).toBe('判完成率')
  })

  /** 确认行内包含颜色类型子字段且默认空串。 */
  it('行里有颜色——这正是不复用 shared/thresholds 那张表的理由', () => {
    const color = field.itemSchema?.find((item) => item.key === 'color')

    expect(color?.type).toBe('color')
    expect(color?.default).toBe('')
  })

  /** 确认行内子字段列表包含预期七项。 */
  it('七个子字段一个不多一个不少', () => {
    expect(field.itemSchema?.map((item) => item.key)).toEqual([
      'op',
      'value',
      'value2',
      'level',
      'color',
      'label',
      'blink',
    ])
  })

  /** 确认上界字段仅在区间运算档位显示。 */
  it('上界只在区间两档露面，其余档摆出来就是个不生效的输入框', () => {
    const upper = field.itemSchema?.find((item) => item.key === 'value2')

    expect(upper?.when).toEqual({ key: 'op', in: ['between', 'outside'] })
  })

  /** 确认行标签键与空数组默认值配置。 */
  it('行名取文案，缺省是空表', () => {
    expect(field.itemLabelKey).toBe('label')
    expect(field.default).toEqual([])
  })
})
