/**
 * @fileoverview 验证数据清洗辅助原语的数值解析、边界夹取、字符串归一、标识符提取、去重与长度格式校验契约。
 */
import { describe, expect, it } from 'vitest'

import {
  boolOr,
  clamp,
  finiteOr,
  idOf,
  intIn,
  isRecord,
  isTwin2dLen,
  lenOr,
  oneOf,
  posDim,
  stringList,
  toArray,
  toFiniteNumber,
  trimmedString,
  uniqueBy,
} from '../src/sanitize'

/** 验证 isRecord 对普通对象与非普通对象值的判定。 */
describe('isRecord', () => {
  /** 验证普通对象被判定为真。 */
  it('普通对象为真', () => {
    expect(isRecord({ a: 1 })).toBe(true)
  })

  /** 验证数组、null 与标量不被判定为普通对象。 */
  it('数组、null 与标量都不是普通对象', () => {
    expect(isRecord([])).toBe(false)
    expect(isRecord(null)).toBe(false)
    expect(isRecord('x')).toBe(false)
  })
})

/** 验证 toArray 的数组透传与空数组兜底。 */
describe('toArray', () => {
  /** 验证数组输入原样返回原引用。 */
  it('数组原样返回', () => {
    const input = [1, 2]
    expect(toArray(input)).toBe(input)
  })

  /** 验证非数组输入返回共享空数组。 */
  it('非数组返回同一个空数组引用', () => {
    expect(toArray(undefined)).toEqual([])
    expect(toArray(undefined)).toBe(toArray('not-an-array'))
  })
})

/** 验证 toFiniteNumber 对有限数、异常数值与字符串输入的解析口径。 */
describe('toFiniteNumber', () => {
  /** 验证有限数包括零值均原样返回。 */
  it('有限数原样返回，含显式 0', () => {
    expect(toFiniteNumber(0)).toBe(0)
    expect(toFiniteNumber(-3.5)).toBe(-3.5)
  })

  /** 验证 NaN 与正负无穷返回 null。 */
  it('NaN 与正负无穷都收成无值', () => {
    expect(toFiniteNumber(Number.NaN)).toBeNull()
    expect(toFiniteNumber(Number.POSITIVE_INFINITY)).toBeNull()
    expect(toFiniteNumber(Number.NEGATIVE_INFINITY)).toBeNull()
  })

  /** 验证带前后空白的数字字符串可解析为数值。 */
  it('数字字符串宽松收下，前后空白不算数', () => {
    expect(toFiniteNumber(' 12 ')).toBe(12)
  })

  /** 验证空白串、非数字串与非标量返回 null。 */
  it('空串、非数字串与非标量都取不到数', () => {
    expect(toFiniteNumber('   ')).toBeNull()
    expect(toFiniteNumber('abc')).toBeNull()
    expect(toFiniteNumber({})).toBeNull()
  })
})

/** 验证 finiteOr 的有限数提取与缺省值回退。 */
describe('finiteOr', () => {
  /** 验证可解析为有限数时返回解析结果。 */
  it('取到数就用数', () => {
    expect(finiteOr('7', 1)).toBe(7)
  })

  /** 验证无法解析为有限数时返回缺省值。 */
  it('取不到数才用缺省', () => {
    expect(finiteOr(Number.NaN, 1)).toBe(1)
  })
})

/** 验证 clamp 的上下界夹取行为。 */
describe('clamp', () => {
  /** 验证低于下界时返回下界。 */
  it('低于下界抬到下界', () => {
    expect(clamp(-5, 0, 10)).toBe(0)
  })

  /** 验证高于上界时返回上界。 */
  it('高于上界压到上界', () => {
    expect(clamp(50, 0, 10)).toBe(10)
  })

  /** 验证区间内数值原样返回。 */
  it('区间内原样', () => {
    expect(clamp(4, 0, 10)).toBe(4)
  })
})

/** 验证 trimmedString 的空白裁剪与非字符串兜底。 */
describe('trimmedString', () => {
  /** 验证字符串去除首尾空白。 */
  it('字符串去掉前后空白', () => {
    expect(trimmedString('  a  ')).toBe('a')
  })

  /** 验证非字符串输入返回空串。 */
  it('非字符串一律空串', () => {
    expect(trimmedString(42)).toBe('')
  })
})

/** 验证 stringList 的清洗、去空与去重行为。 */
describe('stringList', () => {
  /** 验证元素去除空白、剔除空串并按首次出现顺序去重。 */
  it('去空白、丢空串、按首次出现去重', () => {
    expect(stringList([' a ', 'a', '', 'b', 3])).toEqual(['a', 'b'])
  })

  /** 验证非数组输入返回空数组。 */
  it('非数组给空表', () => {
    expect(stringList('a')).toEqual([])
  })
})

/** 验证 posDim 对正数尺寸与非法尺寸的处理。 */
describe('posDim', () => {
  /** 验证正数输入原样返回。 */
  it('正数原样', () => {
    expect(posDim(24, 8)).toBe(24)
  })

  /** 验证零与负数输入回退缺省值。 */
  it('0 与负数一律回缺省', () => {
    expect(posDim(0, 8)).toBe(8)
    expect(posDim(-1, 8)).toBe(8)
  })

  /** 验证非数值输入回退缺省值。 */
  it('取不到数回缺省', () => {
    expect(posDim('auto', 8)).toBe(8)
  })

  /** 验证正数字符串被解析并保留。 */
  it('正数字符串照收', () => {
    expect(posDim('12', 8)).toBe(12)
  })
})

/** 验证 intIn 的取整、区间夹取与缺省回退。 */
describe('intIn', () => {
  /** 验证数值四舍五入后落在指定区间内。 */
  it('四舍五入后落在区间内', () => {
    expect(intIn(4.6, 2, 200, 20)).toBe(5)
  })

  /** 验证越界数值被夹取到区间边界。 */
  it('低于下界抬到下界，高于上界压到上界', () => {
    expect(intIn(1, 2, 200, 20)).toBe(2)
    expect(intIn(999, 2, 200, 20)).toBe(200)
  })

  /** 验证非数值输入直接返回缺省值且不再次夹取。 */
  it('取不到数时用缺省，缺省本身不再夹取', () => {
    expect(intIn('x', 2, 200, 999)).toBe(999)
  })
})

/** 验证 boolOr 对布尔值与非布尔值的判定。 */
describe('boolOr', () => {
  /** 验证布尔值输入原样返回。 */
  it('真正的布尔原样', () => {
    expect(boolOr(false, true)).toBe(false)
  })

  /** 验证数字与字符串等伪布尔值回退缺省值。 */
  it('`0` 与 `"true"` 这类一律回缺省', () => {
    expect(boolOr(0, true)).toBe(true)
    expect(boolOr('true', false)).toBe(false)
  })
})

/** 验证 oneOf 的白名单匹配与缺省回退。 */
describe('oneOf', () => {
  const KINDS = ['box', 'vec'] as const

  /** 验证白名单内字符串原样返回。 */
  it('命中白名单原样返回', () => {
    expect(oneOf('vec', KINDS, 'box')).toBe('vec')
  })

  /** 验证不在白名单内的输入回退缺省值。 */
  it('未命中回缺省', () => {
    expect(oneOf('tank', KINDS, 'box')).toBe('box')
    expect(oneOf(undefined, KINDS, 'box')).toBe('box')
  })

  /** 验证数字白名单同样按严格相等匹配。 */
  it('数字取值域同样管用', () => {
    expect(oneOf(90, [0, 90, 180, 270] as const, 0)).toBe(90)
    expect(oneOf('90', [0, 90, 180, 270] as const, 0)).toBe(0)
  })
})

/** 验证 idOf 对字符串与数字标识的归一化规则。 */
describe('idOf', () => {
  /** 验证非空字符串去除首尾空白后返回。 */
  it('非空字符串取 trim 后的值', () => {
    expect(idOf('  n1 ')).toBe('n1')
  })

  /** 验证有限数字转换为字符串标识。 */
  it('有限数字走 String() 化', () => {
    expect(idOf(3)).toBe('3')
    expect(idOf(0)).toBe('0')
  })

  /** 验证非有限数、空白串与其他类型返回空串。 */
  it('非有限数、空串与其余类型都给空串', () => {
    expect(idOf(Number.NaN)).toBe('')
    expect(idOf('   ')).toBe('')
    expect(idOf(null)).toBe('')
    expect(idOf(true)).toBe('')
  })
})

/** 验证 uniqueBy 按键去重并丢弃空键条目的行为。 */
describe('uniqueBy', () => {
  /**
   * 提取测试条目的标识键。
   * @param item 待提取键的测试条目
   */
  const keyOf = (item: { id: string }): string => item.id

  /** 验证重复键仅保留首次出现的条目。 */
  it('同一个键只留第一条，后来者丢弃', () => {
    expect(uniqueBy([{ id: 'a' }, { id: 'b' }, { id: 'a' }], keyOf)).toEqual([
      { id: 'a' },
      { id: 'b' },
    ])
  })

  /** 验证键为空串的条目被丢弃。 */
  it('空键的条目整条丢弃', () => {
    expect(uniqueBy([{ id: '' }, { id: 'a' }], keyOf)).toEqual([{ id: 'a' }])
  })

  /** 验证空数组输入返回空数组。 */
  it('空表进空表出', () => {
    expect(uniqueBy([], keyOf)).toEqual([])
  })
})

/** 验证 isTwin2dLen 对合法长度格式的判定。 */
describe('isTwin2dLen', () => {
  /** 验证有限数、百分比、em 与 auto 四种合法形状返回真。 */
  it('有限数、百分比、em 与 auto 四种形状为真', () => {
    expect(isTwin2dLen(12)).toBe(true)
    expect(isTwin2dLen('50%')).toBe(true)
    expect(isTwin2dLen('-1.5em')).toBe(true)
    expect(isTwin2dLen('auto')).toBe(true)
  })

  /** 验证非有限数、px 字符串与非标量返回假。 */
  it('非有限数、带单位 px 的串与非标量都为假', () => {
    expect(isTwin2dLen(Number.NaN)).toBe(false)
    expect(isTwin2dLen('12px')).toBe(false)
    expect(isTwin2dLen(null)).toBe(false)
  })
})

/** 验证 lenOr 的长度归一化与缺省回退规则。 */
describe('lenOr', () => {
  /** 验证有限数原样返回且非有限数回退缺省值。 */
  it('有限数原样，非有限数回缺省', () => {
    expect(lenOr(12, 'auto')).toBe(12)
    expect(lenOr(Number.POSITIVE_INFINITY, 'auto')).toBe('auto')
  })

  /** 验证百分比、em 与 auto 字符串忽略首尾空白并原样返回。 */
  it('三种串形照收，前后空白不算数', () => {
    expect(lenOr(' 50% ', 0)).toBe('50%')
    expect(lenOr('0.78em', 0)).toBe('0.78em')
    expect(lenOr(' auto ', 0)).toBe('auto')
  })

  /** 验证纯数字字符串解析为数值。 */
  it('裸数字串按设计像素收下', () => {
    expect(lenOr('12', 'auto')).toBe(12)
  })

  /** 验证非法字符串与非标量回退缺省值。 */
  it('不合口径的串与非标量回缺省', () => {
    expect(lenOr('12px', 'auto')).toBe('auto')
    expect(lenOr('', 'auto')).toBe('auto')
    expect(lenOr({}, 'auto')).toBe('auto')
  })
})
