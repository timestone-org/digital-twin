/** @fileoverview 基础数据清洗与颜色规范化原语的单元测试。 */
import { describe, expect, it } from 'vitest'

import {
  clamp,
  finiteOr,
  finiteValue,
  isRecord,
  normalizeColorSpec,
  normalizeHexColor,
  stringList,
  toArray,
  toFiniteNumber,
  trimmedString,
} from '../src/sanitize'

/** 普通对象判定测试。 */
describe('isRecord', () => {
  /** 验证普通对象返回真。 */
  it('普通对象为真', () => {
    expect(isRecord({ a: 1 })).toBe(true)
  })

  /** 验证数组、空值及原始类型返回假。 */
  it('数组与 null 都不是普通对象', () => {
    expect(isRecord([])).toBe(false)
    expect(isRecord(null)).toBe(false)
    expect(isRecord('x')).toBe(false)
  })
})

/** 数组归一化测试。 */
describe('toArray', () => {
  /** 验证数组输入原样返回。 */
  it('数组原样返回', () => {
    const input = [1, 2]
    expect(toArray(input)).toBe(input)
  })

  /** 验证非数组输入返回共享空数组引用。 */
  it('非数组返回同一个空数组引用', () => {
    expect(toArray(undefined)).toEqual([])
    expect(toArray(undefined)).toBe(toArray('not-an-array'))
  })
})

/** 非有限数过滤测试。 */
describe('finiteValue', () => {
  /** 验证非有限数值被替换为未定义。 */
  it('NaN 与正负无穷都收成无值', () => {
    expect(finiteValue(Number.NaN)).toBeUndefined()
    expect(finiteValue(Number.POSITIVE_INFINITY)).toBeUndefined()
    expect(finiteValue(Number.NEGATIVE_INFINITY)).toBeUndefined()
  })

  /** 验证零与空值原样保留。 */
  it('合法 0 与 null 原样保留', () => {
    expect(finiteValue(0)).toBe(0)
    expect(finiteValue(null)).toBeNull()
  })

  /** 验证字符串不经过数值过滤。 */
  it('字符串不参与数值判断', () => {
    expect(finiteValue('NaN')).toBe('NaN')
  })
})

/** 有限数值转换测试。 */
describe('toFiniteNumber', () => {
  /** 验证有限数原样返回。 */
  it('有限数原样', () => {
    expect(toFiniteNumber(12.5)).toBe(12.5)
    expect(toFiniteNumber(0)).toBe(0)
  })

  /** 验证非有限数返回空值。 */
  it('非有限数为 null', () => {
    expect(toFiniteNumber(Number.NaN)).toBeNull()
    expect(toFiniteNumber(Number.POSITIVE_INFINITY)).toBeNull()
  })

  /** 验证数字字符串去空白后解析为数值。 */
  it('数字字符串按去空白后解析', () => {
    expect(toFiniteNumber('  12.5 ')).toBe(12.5)
  })

  /** 验证空字符串与非数字字符串返回空值。 */
  it('空串与非数字串为 null', () => {
    expect(toFiniteNumber('   ')).toBeNull()
    expect(toFiniteNumber('abc')).toBeNull()
  })

  /** 验证布尔值与对象返回空值。 */
  it('布尔与对象为 null', () => {
    expect(toFiniteNumber(true)).toBeNull()
    expect(toFiniteNumber({})).toBeNull()
  })
})

/** 有限数回退辅助函数测试。 */
describe('finiteOr', () => {
  /** 验证非有限输入回退至默认值。 */
  it('取不到有限数时用缺省顶上', () => {
    expect(finiteOr(Number.NaN, 7)).toBe(7)
    expect(finiteOr(3, 7)).toBe(3)
  })
})

/** 区间夹取函数测试。 */
describe('clamp', () => {
  /** 验证越界数值被夹取到上下界。 */
  it('两端都夹', () => {
    expect(clamp(-1, 0, 10)).toBe(0)
    expect(clamp(11, 0, 10)).toBe(10)
    expect(clamp(5, 0, 10)).toBe(5)
  })
})

/** 字符串裁剪函数测试。 */
describe('trimmedString', () => {
  /** 验证字符串裁剪及非字符串返回空串。 */
  it('非字符串一律空串', () => {
    expect(trimmedString('  a ')).toBe('a')
    expect(trimmedString(42)).toBe('')
  })
})

/** 字符串列表清洗测试。 */
describe('stringList', () => {
  /** 验证列表裁剪、过滤空值并保序去重。 */
  it('去空白、丢空串、按首次出现去重', () => {
    expect(stringList([' a ', 'b', 'a', '', 3, null])).toEqual(['a', 'b'])
  })

  /** 验证非数组输入返回空数组。 */
  it('非数组为空数组', () => {
    expect(stringList('a')).toEqual([])
  })
})

/** 十六进制颜色规范化测试。 */
describe('normalizeHexColor', () => {
  /** 验证三位缩写颜色展开为六位小写。 */
  it('缩写展开成六位小写', () => {
    expect(normalizeHexColor('#AbC')).toBe('#aabbcc')
  })

  /** 验证六位颜色统一转为小写并去空白。 */
  it('六位统一小写并去空白', () => {
    expect(normalizeHexColor(' #A1B2C3 ')).toBe('#a1b2c3')
  })

  /** 验证非法格式与非字符串返回空值。 */
  it('位数不对或非字符串为 null', () => {
    expect(normalizeHexColor('#12')).toBeNull()
    expect(normalizeHexColor('aabbcc')).toBeNull()
    expect(normalizeHexColor(42)).toBeNull()
  })
})

/** 颜色标识规范化测试。 */
describe('normalizeColorSpec', () => {
  /** 验证十六进制颜色按 hex 规则归一化。 */
  it('hex 走 hex 归一', () => {
    expect(normalizeColorSpec('#FFF')).toBe('#ffffff')
  })

  /** 验证 CSS 变量引用被提取为裸变量名。 */
  it('var 包装剥成裸 token', () => {
    expect(normalizeColorSpec('var( --Accent-Primary )')).toBe(
      '--accent-primary',
    )
  })

  /** 验证合法裸主题变量名原样保留。 */
  it('裸 token 直接收下', () => {
    expect(normalizeColorSpec('--flow-water')).toBe('--flow-water')
  })

  /** 验证命名颜色与空字符串返回空值。 */
  it('颜色名与空串都不认', () => {
    expect(normalizeColorSpec('red')).toBeNull()
    expect(normalizeColorSpec('')).toBeNull()
  })
})
