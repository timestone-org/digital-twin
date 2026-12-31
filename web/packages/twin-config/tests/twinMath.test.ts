/** @fileoverview 锚点读值缝合与展示文本格式化的单元测试。 */
import { describe, expect, it } from 'vitest'

import {
  EMPTY_ANCHOR_VALUES,
  formatAnchorText,
  stitchAnchorValues,
} from '../src/twinMath'
import { normalizeTwinConfig } from '../src/normalize'
import type { TwinAnchor } from '../src/types'

// 包含双锚点的基础测试配置
const CONFIG = normalizeTwinConfig({
  anchors: [
    { id: 'a-in', label: '进口', unit: '℃', decimals: 1 },
    { id: 'a-out', label: '出口' },
  ],
})

/**
 * 按索引获取测试配置中的锚点定义。
 *
 * @param index 锚点索引。
 */
function anchorAt(index: number): TwinAnchor {
  const anchor = CONFIG.anchors[index]
  if (anchor === undefined) throw new Error(`夹具缺第 ${index} 个锚点`)
  return anchor
}

/** 锚点读值缝合测试。 */
describe('stitchAnchorValues', () => {
  /** 验证输入行按文档顺序对齐至锚点标识。 */
  it('第 i 行喂给文档序第 i 个锚点', () => {
    expect(
      stitchAnchorValues(CONFIG.anchors, [{ value: 25.5 }, { value: 0 }]),
    ).toEqual({ 'a-in': { value: 25.5 }, 'a-out': { value: 0 } })
  })

  /** 验证输入行数不足时剩余锚点缺席。 */
  it('行数少于锚点数时后面的锚点没有值', () => {
    expect(stitchAnchorValues(CONFIG.anchors, [{ value: 1 }])).toEqual({
      'a-in': { value: 1 },
    })
  })

  /** 验证多余输入行被忽略。 */
  it('多出来的行不产生条目', () => {
    const stitched = stitchAnchorValues(
      [anchorAt(0)],
      [{ value: 1 }, { value: 2 }],
    )
    expect(Object.keys(stitched)).toEqual(['a-in'])
  })

  /** 验证非对象输入行按无值处理。 */
  it('行不是对象时按无值处理', () => {
    expect(stitchAnchorValues(CONFIG.anchors, ['nope', null])).toBe(
      EMPTY_ANCHOR_VALUES,
    )
  })

  /** 验证含非有限数值的锚点不生成条目。 */
  it('非有限数在读值处就被清掉，于是该锚点没有条目', () => {
    expect(
      stitchAnchorValues(CONFIG.anchors, [
        { value: Number.POSITIVE_INFINITY },
        { value: 1 },
      ]),
    ).toEqual({ 'a-out': { value: 1 } })
  })

  /** 验证全空输入返回共享冻结空对象。 */
  it('一个值都没有时返回同一个冻结空引用', () => {
    expect(stitchAnchorValues(CONFIG.anchors, undefined)).toBe(
      EMPTY_ANCHOR_VALUES,
    )
    expect(stitchAnchorValues(undefined, [{ value: 1 }])).toBe(
      EMPTY_ANCHOR_VALUES,
    )
    expect(stitchAnchorValues(CONFIG.anchors, [])).toBe(
      stitchAnchorValues([], undefined),
    )
  })
})

/** 锚点展示文本格式化测试。 */
describe('formatAnchorText', () => {
  /** 验证前缀、格式化数值与单位拼接结果。 */
  it('前缀、数值、单位三段拼接', () => {
    expect(formatAnchorText(anchorAt(0), 25.46)).toBe('进口 25.5 ℃')
  })

  /** 验证极大数值在指定小数位时以科学计数法格式化。 */
  it('已选显示精度的极大读数使用三位有效数字', () => {
    const meter = { ...anchorAt(0), label: '累计量', unit: 't', decimals: 0 }
    expect(formatAnchorText(meter, '3.0469173084769315e+22')).toBe(
      '累计量 3.05e+22 t',
    )
    expect(formatAnchorText(meter, -1e21)).toBe('累计量 -1.00e+21 t')
    expect(formatAnchorText(meter, 1e20)).toBe('累计量 100000000000000000000 t')
    expect(
      formatAnchorText({ ...meter, decimals: null }, '3.0469173084769315e+22'),
    ).toBe('累计量 3.0469173084769315e+22 t')
  })

  /** 验证非有限数值不输出到展示文本中。 */
  it('非有限数不上屏，只剩前缀与单位', () => {
    expect(formatAnchorText(anchorAt(0), Number.NaN)).toBe('进口 ℃')
    expect(formatAnchorText(anchorAt(0), Number.NEGATIVE_INFINITY)).toBe(
      '进口 ℃',
    )
  })

  /** 验证空值仅保留前缀与单位。 */
  it('缺值时只剩前缀与单位', () => {
    expect(formatAnchorText(anchorAt(0), null)).toBe('进口 ℃')
    expect(formatAnchorText(anchorAt(0), undefined)).toBe('进口 ℃')
  })

  /** 验证未指定小数位时保留字符串数值原文。 */
  it('不定位数时原样上屏后端的精确小数字符串', () => {
    expect(formatAnchorText(anchorAt(1), ' 12.500 ')).toBe('出口 12.500')
  })

  /** 验证未指定小数位时数字按原值展示。 */
  it('不定位数的数字按原值上屏', () => {
    expect(formatAnchorText(anchorAt(1), 12.5)).toBe('出口 12.5')
  })

  /** 验证非数值文本原样展示。 */
  it('非数值文本原样上屏', () => {
    expect(formatAnchorText(anchorAt(1), '停机')).toBe('出口 停机')
  })

  /** 验证布尔读数按字面字符串展示。 */
  it('布尔读数按字面上屏', () => {
    expect(formatAnchorText(anchorAt(1), true)).toBe('出口 true')
  })

  /** 验证对象读数不展示到文本中。 */
  it('对象读数不上屏', () => {
    expect(formatAnchorText(anchorAt(1), { a: 1 })).toBe('出口')
  })
})
