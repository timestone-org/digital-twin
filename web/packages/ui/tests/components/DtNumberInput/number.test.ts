/** @fileoverview DtNumberInput 数值解析、夹取、舍入、格式化与步进的边界契约测试。 */
import { describe, expect, it } from 'vitest'

import {
  applyPrecision,
  clamp,
  formatValue,
  normalize,
  parseInput,
  stepFrom,
} from '../../../src/components/DtNumberInput/number'

/** 验证字符串到数值的解析行为。 */
describe('parseInput', () => {
  /** 验证有效数值字符串会被正确解析。 */
  it.each([
    ['12', 12],
    ['1.5', 1.5],
    ['-3', -3],
    ['  7  ', 7],
    ['1e3', 1000],
    ['0', 0],
  ])('把 %j 读成 %j', (text, expected) => {
    expect(parseInput(text)).toBe(expected)
  })

  /** 验证空串或非有限数值字符串返回 undefined。 */
  it.each(['', '   ', 'abc', '1.2.3', 'Infinity', '-Infinity', 'NaN'])(
    '%j 读不出数字',
    (text) => {
      expect(parseInput(text)).toBeUndefined()
    },
  )
})

/** 验证数值上下限夹取行为。 */
describe('clamp', () => {
  /** 验证低于下限的数值被抬升到下限。 */
  it('低于下限抬到下限', () => {
    expect(clamp(-5, { min: 0 })).toBe(0)
  })

  /** 验证高于上限的数值被限制到上限。 */
  it('高于上限压到上限', () => {
    expect(clamp(120, { max: 100 })).toBe(100)
  })

  /** 验证处于区间内的数值保持不变。 */
  it('区间内原样返回', () => {
    expect(clamp(50, { min: 0, max: 100 })).toBe(50)
  })

  /** 验证恰好落在边界上的数值保持不变。 */
  it('恰好落在边界上不动', () => {
    expect(clamp(0, { min: 0, max: 100 })).toBe(0)
    expect(clamp(100, { min: 0, max: 100 })).toBe(100)
  })

  /** 验证未指定上下限时不对数值进行夹取。 */
  it('没给上下限就不夹', () => {
    expect(clamp(-999, {})).toBe(-999)
  })

  /** 验证下限为 0 时仍会正常生效。 */
  it('下限为 0 时仍然生效，不被当成缺省', () => {
    expect(clamp(-1, { min: 0 })).toBe(0)
  })
})

/** 验证小数精度舍入行为。 */
describe('applyPrecision', () => {
  /** 验证按指定小数位四舍五入。 */
  it('按小数位四舍五入', () => {
    expect(applyPrecision(1.2345, { precision: 2 })).toBe(1.23)
  })

  /** 验证 precision 为 0 时舍入为整数。 */
  it('precision=0 收成整数', () => {
    expect(applyPrecision(1.6, { precision: 0 })).toBe(2)
  })

  /** 验证未指定 precision 时保留原始数值。 */
  it('没给 precision 时原样返回', () => {
    expect(applyPrecision(1.23456789, {})).toBe(1.23456789)
  })
})

/** 验证精度舍入与边界夹取的组合归一行为。 */
describe('normalize', () => {
  /** 验证先舍入再夹取后仍保持在边界范围内。 */
  it('先舍入再夹取：舍入后越界的值仍被拉回边界', () => {
    expect(normalize(9.99, { max: 9.9, precision: 1 })).toBe(9.9)
  })

  /** 验证未指定精度和边界时返回原值。 */
  it('两者都不给就是恒等', () => {
    expect(normalize(3.14, {})).toBe(3.14)
  })
})

/** 验证数值格式化输出行为。 */
describe('formatValue', () => {
  /** 验证按指定精度补足小数位。 */
  it('按 precision 补足小数位', () => {
    expect(formatValue(1.5, { precision: 3 })).toBe('1.500')
  })

  /** 验证未指定精度时输出最短字符串表示。 */
  it('没给 precision 时用最短表示', () => {
    expect(formatValue(1.5, {})).toBe('1.5')
  })

  /** 验证缺失或非有限数值格式化为空字符串。 */
  it.each([undefined, Number.NaN, Number.POSITIVE_INFINITY])(
    '%j 渲染成空串而不是文字 NaN',
    (value) => {
      expect(formatValue(value, {})).toBe('')
    },
  )

  /** 验证数值 0 格式化为字符串 0。 */
  it('0 渲染成 "0"，不被当成空', () => {
    expect(formatValue(0, {})).toBe('0')
  })
})

/** 验证步进增减与边界限制行为。 */
describe('stepFrom', () => {
  /** 验证未指定步长时默认步进 1。 */
  it('缺省步长是 1', () => {
    expect(stepFrom(3, 1, {})).toBe(4)
  })

  /** 验证按指定步长执行增减。 */
  it('按 step 增减', () => {
    expect(stepFrom(10, -1, { step: 4 })).toBe(6)
  })

  /** 验证小数步进结果保持十进制精确表示。 */
  it('小数步进不留浮点尾巴', () => {
    expect(stepFrom(0.2, 1, { step: 0.1 })).toBe(0.3)
  })

  /** 验证科学计数法步长步进后结果准确。 */
  it('科学计数法的步长也按十进制收敛', () => {
    expect(stepFrom(0, 1, { step: 1e-7 })).toBe(1e-7)
  })

  /** 验证向上步进超过上限时停在上限。 */
  it('步到上限外时停在上限', () => {
    expect(stepFrom(99, 1, { max: 99.5 })).toBe(99.5)
  })

  /** 验证向下步进低于下限时停在下限。 */
  it('步到下限外时停在下限', () => {
    expect(stepFrom(1, -1, { min: 0.5 })).toBe(0.5)
  })

  /** 验证指定精度时步进结果按精度舍入。 */
  it('给了 precision 就按它定点', () => {
    expect(stepFrom(1, 1, { step: 0.333, precision: 2 })).toBe(1.33)
  })
})
