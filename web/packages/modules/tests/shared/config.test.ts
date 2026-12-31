/**
 * @fileoverview 配置读取辅助函数与默认值展开函数的行为契约测试。
 */
import type { ConfigField } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  configDefaults,
  readArray,
  readBoolean,
  readEnum,
  readNumber,
  readRecord,
  readText,
  readTrimmedText,
} from '../../src/shared/config'

/** 校验字符串配置读取行为。 */
describe('readText', () => {
  /** 验证字符串输入原样返回。 */
  it('字符串原样取回', () => {
    expect(readText('大屏')).toBe('大屏')
  })

  /** 验证非字符串输入回落到默认值或空字符串。 */
  it('非字符串回落', () => {
    expect(readText(42, '兜底')).toBe('兜底')
    expect(readText(undefined)).toBe('')
    expect(readText(null)).toBe('')
  })
})

/** 校验布尔配置读取行为。 */
describe('readBoolean', () => {
  /** 验证仅真实布尔值被原样保留。 */
  it('只认真正的布尔', () => {
    expect(readBoolean(true)).toBe(true)
    expect(readBoolean(false)).toBe(false)
  })

  /** 验证字符串形式的 true 视为无效并回落为 false。 */
  it('字符串 true 不算真', () => {
    expect(readBoolean('true')).toBe(false)
  })

  /** 验证缺失输入返回指定的回落值或 false。 */
  it('缺键走回落', () => {
    expect(readBoolean(undefined)).toBe(false)
    expect(readBoolean(undefined, true)).toBe(true)
  })
})

/** 校验数值配置读取行为。 */
describe('readNumber', () => {
  /** 验证有限数值原样返回。 */
  it('有限数原样取回', () => {
    expect(readNumber(12.5, 0)).toBe(12.5)
    expect(readNumber(0, 8)).toBe(0)
  })

  /** 验证 NaN 与无穷大按缺失处理并回落。 */
  it('NaN 与无穷按缺失处理', () => {
    expect(readNumber(Number.NaN, 8)).toBe(8)
    expect(readNumber(Number.POSITIVE_INFINITY, 8)).toBe(8)
  })

  /** 验证数字字符串不视为有效数值并回落。 */
  it('数字形状的字符串不算数', () => {
    expect(readNumber('12', 8)).toBe(8)
  })
})

/** 校验去空白字符串配置读取行为。 */
describe('readTrimmedText', () => {
  /** 验证返回值会剔除首尾空白字符。 */
  it('去掉首尾空白', () => {
    expect(readTrimmedText('  大屏 ')).toBe('大屏')
  })

  /** 验证纯空白字符串视为空字符串。 */
  it('一串空格与空串等价，用来判「配了没有」', () => {
    expect(readTrimmedText('   ')).toBe('')
    expect(readTrimmedText('')).toBe('')
  })

  /** 验证非字符串输入返回回落值或空字符串。 */
  it('非字符串回落', () => {
    expect(readTrimmedText(42, '兜底')).toBe('兜底')
    expect(readTrimmedText(undefined)).toBe('')
  })
})

/** 校验枚举配置读取行为。 */
describe('readEnum', () => {
  const MODES = ['line', 'bar', 'pie'] as const

  /** 验证枚举名单内的值原样返回。 */
  it('名单内的原样取回', () => {
    expect(readEnum('bar', MODES, 'line')).toBe('bar')
  })

  /** 验证不在名单内的字符串回落到默认值。 */
  it('名单外的一律回落', () => {
    expect(readEnum('scatter', MODES, 'line')).toBe('line')
    expect(readEnum('', MODES, 'pie')).toBe('pie')
  })

  /** 验证空值与未定义输入回落到默认值。 */
  it('缺键走回落', () => {
    expect(readEnum(undefined, MODES, 'line')).toBe('line')
    expect(readEnum(null, MODES, 'line')).toBe('line')
  })

  /** 验证非字符串值不会隐式转换为枚举字符串。 */
  it('只认字符串字面量，不把别的类型字符串化', () => {
    expect(readEnum(0, ['0', '1'] as const, '1')).toBe('1')
    expect(readEnum(true, ['true'] as const, 'true')).toBe('true')
  })
})

/** 校验数组配置读取行为。 */
describe('readArray', () => {
  /** 验证数组输入原样返回同一引用。 */
  it('数组原样取回', () => {
    const rows = [{ key: 'a' }, { key: 'b' }]

    expect(readArray(rows)).toBe(rows)
  })

  /** 验证空数组作为有效值保留。 */
  it('空数组不被当成缺失', () => {
    expect(readArray([])).toEqual([])
  })

  /** 验证非数组输入一律返回空数组。 */
  it('非数组一律空数组', () => {
    expect(readArray(undefined)).toEqual([])
    expect(readArray({ 0: 'a', length: 1 })).toEqual([])
    expect(readArray('[]')).toEqual([])
  })
})

/** 校验普通对象配置读取行为。 */
describe('readRecord', () => {
  /** 验证普通对象原样返回。 */
  it('对象原样取回', () => {
    expect(readRecord({ pad: 4 })).toEqual({ pad: 4 })
  })

  /** 验证数组、null 与基础类型均返回空对象。 */
  it('数组与 null 都不算对象', () => {
    expect(readRecord([1, 2])).toEqual({})
    expect(readRecord(null)).toEqual({})
    expect(readRecord('pad')).toEqual({})
  })
})

/** 校验配置项默认值集合的生成规则。 */
describe('configDefaults', () => {
  const fields: ConfigField[] = [
    { key: 'title', label: '标题', type: 'string', default: '' },
    { key: 'showTitle', label: '标题条', type: 'boolean', default: false },
    { key: 'note', label: '备注', type: 'string' },
    {
      key: 'box',
      label: '内部布局',
      type: 'object',
      default: { pad: 8 },
      fields: [{ key: 'pad', label: '内边距', type: 'number', default: 4 }],
    },
  ]

  /** 验证仅包含声明了 default 属性的字段。 */
  it('只摊声明过 default 的字段', () => {
    expect(configDefaults(fields)).toEqual({
      title: '',
      showTitle: false,
      box: { pad: 8 },
    })
  })

  /** 验证对象字段直接使用自身声明的默认对象。 */
  it('object 字段取整块缺省，不从子字段另拼一份', () => {
    expect(configDefaults(fields).box).toEqual({ pad: 8 })
  })

  /** 验证多次生成的引用型默认值相互独立。 */
  it('两次摊出来的引用型缺省互不相干', () => {
    const first = configDefaults(fields)
    const second = configDefaults(fields)

    expect(first.box).not.toBe(second.box)
  })

  /** 验证空字段列表返回空对象。 */
  it('没有任何字段时是空配置', () => {
    expect(configDefaults([])).toEqual({})
  })
})
