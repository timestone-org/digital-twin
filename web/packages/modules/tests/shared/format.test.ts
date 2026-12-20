/**
 * @fileoverview 展示层数值与时间格式化工具函数的契约测试。
 */
import { describe, expect, it } from 'vitest'

import {
  NO_DATA,
  fmtClock,
  fmtDecimal,
  fmtFixed,
  fmtKwh,
  fmtNumber,
  fmtTrim,
  isPresent,
  toNumOrNull,
} from '../../src/shared/format'

/** 校验有效有限数值判定函数。 */
describe('isPresent', () => {
  /** 验证有限正数、零与负数均判定为有效值。 */
  it('有限数算有值，真实 0 也算', () => {
    expect(isPresent(12.5)).toBe(true)
    expect(isPresent(0)).toBe(true)
    expect(isPresent(-3)).toBe(true)
  })

  /** 验证空值与非有限数均判定为无效。 */
  it('缺值与非有限数都不算', () => {
    expect(isPresent(null)).toBe(false)
    expect(isPresent(undefined)).toBe(false)
    expect(isPresent(Number.NaN)).toBe(false)
    expect(isPresent(Number.POSITIVE_INFINITY)).toBe(false)
  })

  /** 验证数字字符串判定为无效。 */
  it('数字形状的字符串不算数', () => {
    expect(isPresent('12')).toBe(false)
  })
})

/** 校验可空数值转换函数。 */
describe('toNumOrNull', () => {
  /** 验证有效数值原样返回。 */
  it('有值取回数值', () => {
    expect(toNumOrNull(0)).toBe(0)
  })

  /** 验证缺失与非有限值返回 null。 */
  it('缺值给 null', () => {
    expect(toNumOrNull(Number.NaN)).toBeNull()
    expect(toNumOrNull(undefined)).toBeNull()
  })
})

/** 校验定点小数格式化函数。 */
describe('fmtFixed', () => {
  /** 验证按指定小数位格式化输出。 */
  it('按位数定点', () => {
    expect(fmtFixed(1.2345, 2)).toBe('1.23')
    expect(fmtFixed(1.5)).toBe('2')
  })

  /** 验证缺失与非有限值返回占位符。 */
  it('缺值给占位符', () => {
    expect(fmtFixed(null)).toBe(NO_DATA)
    expect(fmtFixed(Number.NaN, 2)).toBe(NO_DATA)
  })

  /** 验证负数或非有限小数位回落为 0。 */
  it('负位数钳到 0，非有限位数回落 0', () => {
    expect(fmtFixed(1.234, -3)).toBe('1')
    expect(fmtFixed(1.234, Number.NaN)).toBe('1')
  })

  /** 验证超出上界的小数位会被钳制而不抛错。 */
  it('位数超上界钳住而不是抛错', () => {
    expect(() => fmtFixed(1.5, 500)).not.toThrow()
  })
})

/** 校验千分位数值格式化函数。 */
describe('fmtNumber', () => {
  /** 验证输出结果包含千分位分隔符。 */
  it('带千分位', () => {
    expect(fmtNumber(1234567.891, 2)).toBe('1,234,567.89')
  })

  /** 验证精度小于等于 0 时四舍五入至整数。 */
  it('精度 ≤0 时先四舍五入到整数', () => {
    expect(fmtNumber(1234.6, 0)).toBe('1,235')
    expect(fmtNumber(1234.6, -2)).toBe('1,235')
  })

  /** 验证缺值显示占位符且真实 0 正常显示。 */
  it('缺值给占位符，真实 0 照显', () => {
    expect(fmtNumber(undefined)).toBe(NO_DATA)
    expect(fmtNumber(0)).toBe('0')
  })

  /** 验证负零输出归一化为 0。 */
  it('-0 归一成 0', () => {
    expect(fmtNumber(-0)).toBe('0')
  })

  /** 验证非有限精度回落为两位小数。 */
  it('非有限精度回落两位', () => {
    expect(fmtNumber(1.23456, Number.POSITIVE_INFINITY)).toBe('1.23')
  })

  /** 验证超出上界的精度会被钳制而不抛错。 */
  it('精度超上界钳住而不是抛错', () => {
    expect(fmtNumber(1.5, 500)).toBe('1.5')
  })
})

/** 校验去尾零数值格式化函数。 */
describe('fmtTrim', () => {
  /** 验证去除尾随零且不添加千分位分隔符。 */
  it('去尾随零且不带千分位', () => {
    expect(fmtTrim(1.5)).toBe('1.5')
    expect(fmtTrim(1234.567)).toBe('1234.57')
    expect(fmtTrim(2)).toBe('2')
  })

  /** 验证缺值返回占位符且负零归一化为 0。 */
  it('缺值给占位符，-0 归一成 0', () => {
    expect(fmtTrim(Number.NaN)).toBe(NO_DATA)
    expect(fmtTrim(-0)).toBe('0')
  })

  /** 验证非有限小数位回落为两位小数。 */
  it('非有限位数回落两位', () => {
    expect(fmtTrim(1.23456, Number.NaN)).toBe('1.23')
  })
})

/** 校验电量紧凑格式化函数。 */
describe('fmtKwh', () => {
  /** 验证缺值返回占位符。 */
  it('缺值给占位符', () => {
    expect(fmtKwh(null)).toBe(NO_DATA)
  })

  /** 验证未满千的数值显示为整数。 */
  it('不足千的显整数', () => {
    expect(fmtKwh(999.4)).toBe('999')
    expect(fmtKwh(0)).toBe('0')
  })

  /** 验证取整后达到千级时以 k 后缀表示。 */
  it('取整后满千的压成 k', () => {
    expect(fmtKwh(1234)).toBe('1.23k')
    expect(fmtKwh(12000)).toBe('12k')
  })

  /** 验证千级分档基于取整后的绝对值判定。 */
  it('分档看的是取整后的绝对值，999.6 与 1000 同档', () => {
    expect(fmtKwh(999.6)).toBe('1k')
    expect(fmtKwh(1000)).toBe('1k')
  })

  /** 验证负数格式化后保留负号。 */
  it('负值取绝对值再补回负号', () => {
    expect(fmtKwh(-1234)).toBe('-1.23k')
    expect(fmtKwh(-12)).toBe('-12')
  })

  /** 验证支持自定义压缩档的小数位数。 */
  it('压缩档的小数位可调', () => {
    expect(fmtKwh(1234, 1)).toBe('1.2k')
  })
})

/** 校验固定小数位格式化函数。 */
describe('fmtDecimal', () => {
  /** 验证保留固定小数位并补齐尾随零。 */
  it('位数固定、尾随零补齐：仪表读数要的是逐行对齐', () => {
    expect(fmtDecimal(63.4, 2)).toBe('63.40')
    expect(fmtDecimal(63, 1)).toBe('63.0')
  })

  /** 验证千分位仅在开关开启时添加。 */
  it('千分位由开关决定，缺省不加', () => {
    expect(fmtDecimal(12345.67, 1)).toBe('12345.7')
    expect(fmtDecimal(12345.67, 1, true)).toBe('12,345.7')
  })

  /** 验证真实 0 保留小数位且缺值返回占位符。 */
  it('真实 0 照显 0，缺值才给占位符', () => {
    expect(fmtDecimal(0, 2)).toBe('0.00')
    expect(fmtDecimal(null, 2)).toBe(NO_DATA)
    expect(fmtDecimal(Number.NaN, 2)).toBe(NO_DATA)
  })

  /** 验证越界小数位被钳制而不抛出 RangeError。 */
  it('配置来的小数位越界先夹后用，不抛 RangeError', () => {
    expect(() => fmtDecimal(1.234, -5)).not.toThrow()
    expect(() => fmtDecimal(1.234, 500)).not.toThrow()
  })

  /** 验证负零输出归一化为无符号零。 */
  it('-0 归一成 0，不显成「-0」', () => {
    expect(fmtDecimal(-0, 1)).toBe('0.0')
  })
})

/** 校验时间戳到时钟文本的格式化函数。 */
describe('fmtClock', () => {
  /** 验证按本地时区输出补零的时分秒格式。 */
  it('给出本地时的时:分:秒，逐位补零', () => {
    const at = new Date(2026, 0, 2, 3, 4, 5)

    expect(fmtClock(at.getTime())).toBe('03:04:05')
  })

  /** 验证缺失或无效时间戳返回占位符。 */
  it('缺值与非有限数一律给占位符，不编一个时刻出来', () => {
    expect(fmtClock(null)).toBe(NO_DATA)
    expect(fmtClock(undefined)).toBe(NO_DATA)
    expect(fmtClock(Number.NaN)).toBe(NO_DATA)
    expect(fmtClock('刚刚')).toBe(NO_DATA)
  })
})

/** 校验极小负数舍入归零后的符号一致性。 */
describe('舍入后归零的小负数', () => {
  /** 验证舍入结果为零时各格式化函数不输出负号。 */
  it.each([
    ['fmtNumber 取整', () => fmtNumber(-0.4, 0), '0'],
    ['fmtNumber 两位', () => fmtNumber(-0.001), '0'],
    ['fmtTrim 取整', () => fmtTrim(-0.4, 0), '0'],
    ['fmtTrim 两位', () => fmtTrim(-0.001), '0'],
    ['fmtDecimal 一位', () => fmtDecimal(-0.04), '0.0'],
    ['fmtDecimal 两位', () => fmtDecimal(-0.001, 2), '0.00'],
    ['fmtKwh', () => fmtKwh(-0.3), '0'],
  ])('%s 不带负号', (_name, format, expected) => {
    expect(format()).toBe(expected)
  })

  /** 验证舍入结果非零的负数保留负号。 */
  it.each([
    ['fmtNumber', () => fmtNumber(-1234.5, 1), '-1,234.5'],
    ['fmtTrim', () => fmtTrim(-0.05), '-0.05'],
    ['fmtDecimal', () => fmtDecimal(-0.06), '-0.1'],
    ['fmtKwh 整数档', () => fmtKwh(-0.6), '-1'],
    ['fmtKwh 压缩档', () => fmtKwh(-1500), '-1.5k'],
  ])('%s 的非零负数保留符号', (_name, format, expected) => {
    expect(format()).toBe(expected)
  })
})
