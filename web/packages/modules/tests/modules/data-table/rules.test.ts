/**
 * @fileoverview 验证数据表格值规则的列筛选归一化、求值与字段定义契约。
 */
import { describe, expect, it } from 'vitest'

import {
  evaluateTableRules,
  normalizeTableRules,
  TABLE_RULES_KEY,
  tableRulesField,
  withColumnPicker,
} from '../../../src/modules/data-table/rules'

const LOW = { op: 'lt', value: 90, level: 'danger', label: '偏低' } // 偏低示例规则
const HIGH = { op: 'gt', value: 120, level: 'warning', label: '偏高' } // 偏高示例规则

/** 校验表格规则数组的归一化与脏行丢弃语义。 */
describe('规则的归一化', () => {
  /** 校验指定列与缺省全部列的归一化结果。 */
  it('挑了列就记下列键，没挑的记成空串（管全部列）', () => {
    const rules = normalizeTableRules([{ ...LOW, column: 'c3' }, { ...HIGH }])

    expect(rules.map((entry) => entry.column)).toEqual(['c3', ''])
  })

  /** 校验未知列键回落为全部列。 */
  it('列键认不出的回落成「全部列」，不静默挑走一列', () => {
    expect(normalizeTableRules([{ ...LOW, column: 'zzz' }])[0]?.column).toBe('')
  })

  /** 校验非法运算符或阈值的规则被过滤。 */
  it('判不出运算符或阈值的那一行整条丢掉', () => {
    expect(
      normalizeTableRules([
        { ...LOW, op: '???' },
        { ...LOW, value: 'x' },
        { ...LOW, column: 'c2' },
      ]).map((entry) => entry.column),
    ).toEqual(['c2'])
  })

  /** 校验丢弃非法规则时不造成后续规则列错位。 */
  it('脏行被丢掉时它挑的列一起丢，其后的规则不改判别人的列', () => {
    const rules = normalizeTableRules([
      { ...LOW, column: 'c1', op: '???' },
      { ...LOW, column: 'c2' },
      { ...HIGH, column: 'c3' },
    ])

    expect(rules.map((entry) => entry.column)).toEqual(['c2', 'c3'])
  })

  /** 校验非法顶层输入返回空规则列表。 */
  it('认不出的整表原值给空表，不抛', () => {
    expect(normalizeTableRules(undefined)).toEqual([])
    expect(normalizeTableRules('不是数组')).toEqual([])
  })
})

/** 校验表格规则按列匹配与优先级求值行为。 */
describe('求值', () => {
  const RULES = normalizeTableRules([
    { ...LOW, column: 'c1' },
    { ...HIGH, column: '' },
  ])

  /** 校验指定列规则仅对目标列生效。 */
  it('挑了列的规则只判那一列', () => {
    expect(evaluateTableRules(80, 'c1', RULES)?.label).toBe('偏低')
    expect(evaluateTableRules(80, 'c2', RULES)).toBeNull()
  })

  /** 校验全部列规则匹配任意列。 */
  it('挑「全部列」的规则每一列都判', () => {
    expect(evaluateTableRules(130, 'c5', RULES)?.label).toBe('偏高')
  })

  /** 校验多条规则命中时返回首条命中规则。 */
  it('按声明序取首个命中', () => {
    const ordered = normalizeTableRules([
      { ...HIGH, column: '', value: 10 },
      { ...LOW, column: '', op: 'gt', value: 20 },
    ])

    expect(evaluateTableRules(50, 'c1', ordered)?.label).toBe('偏高')
  })

  /** 校验空值与非数值输入不触发规则。 */
  it('缺值与非数一律不命中', () => {
    expect(evaluateTableRules(null, 'c1', RULES)).toBeNull()
    expect(evaluateTableRules('80', 'c1', RULES)).toBeNull()
  })

  /** 校验显式规则颜色优先于级别默认色。 */
  it('规则自己的颜色压过严重度语义色', () => {
    const painted = normalizeTableRules([
      { ...LOW, column: '', color: 'var(--accent-secondary)' },
    ])

    expect(evaluateTableRules(1, 'c1', painted)?.color).toBe(
      'var(--accent-secondary)',
    )
  })
})

/** 校验表格值规则配置字段的生成契约。 */
describe('配置字段', () => {
  /** 校验规则每个子字段均提供说明文案。 */
  it('规则的条件、上下界与命中结果均可在字段旁查看说明', () => {
    const fields = tableRulesField().itemSchema ?? []
    expect(
      fields.filter((field) => !field.help?.trim()).map((field) => field.key),
    ).toEqual([])
  })

  /** 校验规则字段沿用共享键名。 */
  it('用的是共用那一份的键，不另起一个', () => {
    expect(tableRulesField().key).toBe(TABLE_RULES_KEY)
  })

  /** 校验列选择字段置于规则子字段首位。 */
  it('「管哪一列」插在最前面，后面仍是共用那一份的判据字段', () => {
    const keys = (tableRulesField().itemSchema ?? []).map((field) => field.key)

    expect(keys[0]).toBe('column')
    expect(keys).toContain('op')
    expect(keys).toContain('value')
    expect(keys).toContain('color')
  })

  /** 校验空子字段定义下仍可安全插入列选择项。 */
  it('底子里一格子字段都没有时，插出来的就只有「管哪一列」这一格', () => {
    const bare = withColumnPicker({ key: 'x', label: '空底子', type: 'array' })

    expect((bare.itemSchema ?? []).map((item) => item.key)).toEqual(['column'])
  })

  /** 校验列下拉选项包含全部列与全部固定列键。 */
  it('列的下拉里第一项是「全部列」，其余是八个列键', () => {
    const [column] = tableRulesField().itemSchema ?? []
    const values = (column?.options ?? []).map((option) => option.value)

    expect(values).toEqual(['', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'])
  })
})
