/**
 * @fileoverview 验证 2D 孪生连线取值归一的活跃与流向词表，以及布尔值不表示流向的规则。
 */
import { describe, expect, it } from 'vitest'

import {
  boolFromValue,
  reverseFromValue,
} from '../../../src/modules/twin-2d-view/edgeState'

// 表示活跃状态的真值词表
const TRUTHY_WORDS = [
  '1',
  'true',
  'on',
  'open',
  'run',
  'running',
  'active',
  'enable',
  'enabled',
  'yes',
  'y',
]

// 表示非活跃状态的假值词表
const FALSY_WORDS = [
  '0',
  'false',
  'off',
  'close',
  'closed',
  'stop',
  'stopped',
  'inactive',
  'disable',
  'disabled',
  'no',
  'n',
]

// 表示反向流动的词表
const REVERSE_WORDS = [
  'reverse',
  'reversed',
  'backward',
  'back',
  'rev',
  'ccw',
  'left',
  '反向',
  '逆向',
]

// 表示正向流动的词表
const FORWARD_WORDS = [
  'forward',
  'forwards',
  'normal',
  'front',
  'fwd',
  'cw',
  'right',
  '正向',
  '顺向',
]

/** 验证连线活跃状态的布尔归一化规则。 */
describe('活跃词表', () => {
  /** 验证全部真值词忽略大小写与首尾空白后返回 true。 */
  it('十一个真词全认，且不挑大小写与首尾空白', () => {
    const read = TRUTHY_WORDS.map((word) => boolFromValue(` ${word} `, false))

    expect(read).toEqual(TRUTHY_WORDS.map(() => true))
    expect(boolFromValue('RUNNING', false)).toBe(true)
  })

  /** 验证全部假值词归一化为 false。 */
  it('十二个假词全认', () => {
    expect(FALSY_WORDS.map((word) => boolFromValue(word, true))).toEqual(
      FALSY_WORDS.map(() => false),
    )
  })

  /** 验证原生布尔值原样返回。 */
  it('原生 boolean 原样返回', () => {
    expect([boolFromValue(true, false), boolFromValue(false, true)]).toEqual([
      true,
      false,
    ])
  })

  /** 验证数字按零与非零判断真假。 */
  it('数字按零与非零判', () => {
    expect([boolFromValue(0, true), boolFromValue(-2, false)]).toEqual([
      false,
      true,
    ])
  })

  /** 验证无法识别的非空词回落到默认值。 */
  it('认不出的非空词回落缺省', () => {
    expect([
      boolFromValue('说不好', true),
      boolFromValue('说不好', false),
    ]).toEqual([true, false])
  })

  /** 验证空值、空白串与非字符串对象回落到默认值。 */
  it('空值、空串与不是字符串的脏值一律回落缺省', () => {
    const read = [null, undefined, '', '   ', { a: 1 }].map((raw) =>
      boolFromValue(raw, true),
    )

    expect(read).toEqual([true, true, true, true, true])
  })
})

/** 验证连线流向的反向归一化规则。 */
describe('流向词表', () => {
  /** 验证原生布尔值一律不判定为反向。 */
  it('原生 boolean 一律不表方向', () => {
    expect([reverseFromValue(true), reverseFromValue(false)]).toEqual([
      false,
      false,
    ])
  })

  /** 验证仅负数判定为反向，零与正数为正向。 */
  it('数字只有负数才算反向，零不算', () => {
    const read = [-0.5, 0, 3].map((raw) => reverseFromValue(raw))

    expect(read).toEqual([true, false, false])
  })

  /** 验证数字字符串优先按数值规则判定方向。 */
  it('数字串先当数字读，不去查词表', () => {
    const read = ['-1', ' -2.5 ', '4', '0'].map((raw) => reverseFromValue(raw))

    expect(read).toEqual([true, true, false, false])
  })

  /** 验证全部反向词归一化为 true。 */
  it('九个反向词全认', () => {
    expect(REVERSE_WORDS.map((word) => reverseFromValue(word))).toEqual(
      REVERSE_WORDS.map(() => true),
    )
  })

  /** 验证全部正向词忽略大小写归一化为 false。 */
  it('九个正向词全认，且不挑大小写', () => {
    expect(FORWARD_WORDS.map((word) => reverseFromValue(word))).toEqual(
      FORWARD_WORDS.map(() => false),
    )
    expect(reverseFromValue('Forward')).toBe(false)
  })

  /** 验证无法识别的值及脏值一律判定为非反向。 */
  it('认不出的词、空值与不是字符串的脏值都不算反向', () => {
    const read = [null, undefined, '', '  ', '说不好', { a: 1 }].map((raw) =>
      reverseFromValue(raw),
    )

    expect(read).toEqual([false, false, false, false, false, false])
  })
})
