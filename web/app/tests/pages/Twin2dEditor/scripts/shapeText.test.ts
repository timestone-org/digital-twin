/**
 * @fileoverview 验证折线数字格式化、点串文本互转与 SVG 路径生成的纯函数契约。
 */
import { describe, expect, it } from 'vitest'

import {
  twin2dNumText,
  twin2dParsePoints,
  twin2dPointsPath,
  twin2dPointsText,
} from '@/pages/Twin2dEditor/scripts/shapeText'

/** 验证数值文本格式化规则。 */
describe('写出去的数', () => {
  /** 验证浮点数输出去除二进制舍入噪声。 */
  it('抹掉浮点噪声', () => {
    expect(twin2dNumText(0.1 + 0.2)).toBe('0.3')
  })

  /** 验证整数输出不附加多余小数点。 */
  it('整数不补小数点', () => {
    expect(twin2dNumText(24)).toBe('24')
  })

  /** 验证负数与小数截断保留至三位小数。 */
  it('负数与小数原样保留三位', () => {
    expect(twin2dNumText(-1.2345)).toBe('-1.234')
  })
})

/** 验证点串与文本之间的序列化和解析规则。 */
describe('点串与文本', () => {
  /** 验证点串序列化为逗号分隔坐标对并以空格连接。 */
  it('点串写成逗号加空格的一行', () => {
    expect(
      twin2dPointsText([
        [0, 0],
        [12, 0],
      ]),
    ).toBe('0,0 12,0')
  })

  /** 验证空点串序列化为空字符串。 */
  it('空点串写成空串', () => {
    expect(twin2dPointsText([])).toBe('')
  })

  /** 验证解析同时支持逗号与空白作为分隔符。 */
  it('逗号与空白都当分隔符', () => {
    expect(twin2dParsePoints('0,0 12 4')).toEqual([
      [0, 0],
      [12, 4],
    ])
  })

  /** 验证无法解析为数字的片段会被跳过且后续数值重新配对。 */
  it('认不出的数整个丢掉', () => {
    expect(twin2dParsePoints('0,0 a,3 5,6')).toEqual([
      [0, 0],
      [3, 5],
    ])
  })

  /** 验证末尾无法配对的单个数会被丢弃。 */
  it('落单的末位配不成对，一并丢掉', () => {
    expect(twin2dParsePoints('0,0 12')).toEqual([[0, 0]])
  })

  /** 验证纯空白字符串解析为空数组。 */
  it('空串解析成一个点都没有', () => {
    expect(twin2dParsePoints('   ')).toEqual([])
  })
})

/** 验证点串到 SVG 路径命令的转换。 */
describe('点串与路径', () => {
  /** 验证首点使用 M 命令且后续点使用 L 命令连接。 */
  it('首点提笔，其余连线', () => {
    expect(
      twin2dPointsPath([
        [0, 0],
        [3, 4],
      ]),
    ).toBe('M 0 0 L 3 4')
  })

  /** 验证空点串生成空路径字符串。 */
  it('空点串拼出空 d', () => {
    expect(twin2dPointsPath([])).toBe('')
  })

  /** 验证路径中的数值复用同一格式化规则。 */
  it('路径里的数与框里的数同一台格式化器', () => {
    expect(twin2dPointsPath([[0.1 + 0.2, 1]])).toBe('M 0.3 1')
  })
})
