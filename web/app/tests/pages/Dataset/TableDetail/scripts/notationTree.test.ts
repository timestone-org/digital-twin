/**
 * @fileoverview 记号树节点解析与字段读取助手的纯功能契约测试。
 */
import { describe, expect, it } from 'vitest'

import {
  asNode,
  nodeChild,
  nodeKind,
  nodeNumber,
  nodeSlots,
  nodeText,
} from '@/pages/Dataset/TableDetail/scripts/notationTree'

/** 验证节点归一化行为。 */
describe('收成节点', () => {
  /** 验证包含字符串类型标识的对象会被识别为有效节点。 */
  it('有字符串 t 才算一个可分派的节点', () => {
    expect(asNode({ t: 'num', v: '3' })).toEqual({ t: 'num', v: '3' })
  })

  const STRANGERS: [string, unknown][] = [
    ['null', null],
    ['undefined', undefined],
    ['裸字符串', 'num'],
    ['数字', 42],
    ['数组', [{ t: 'num' }]],
    ['没有 t', { v: '3' }],
    ['t 不是字符串', { t: 7 }],
  ]

  /** 验证无法识别的输入统一返回空值。 */
  it.each(STRANGERS)('认不出的一律给 null：%s', (_name, value) => {
    expect(asNode(value)).toBeNull()
    expect(nodeKind(value)).toBe('')
  })
})

/** 验证单字段读取与缺省降级行为。 */
describe('取字段', () => {
  const node = asNode({ t: 'agg', sym: 'Σ', n: 3, x: { t: 'num', v: '1' } })

  /** 验证字符串字段缺失或节点为空时返回空字符串。 */
  it('字符串字段读不到时给空串', () => {
    expect(nodeText(node, 'sym')).toBe('Σ')
    expect(nodeText(node, 'label')).toBe('')
    expect(nodeText(null, 'sym')).toBe('')
  })

  /** 验证数字字段缺失或类型不符时返回默认值。 */
  it('数字字段读不到时给缺省值', () => {
    expect(nodeNumber(node, 'n', 1)).toBe(3)
    expect(nodeNumber(node, 'missing', 1)).toBe(1)
    expect(nodeNumber(asNode({ t: 'prev', n: 'x' }), 'n', 1)).toBe(1)
  })

  /** 验证子节点字段缺失或节点为空时返回空值。 */
  it('子节点位读不到时给 null，渲染器据此画占位', () => {
    expect(nodeChild(node, 'x')).toEqual({ t: 'num', v: '1' })
    expect(nodeChild(node, 'y')).toBeNull()
    expect(nodeChild(null, 'x')).toBeNull()
  })
})

/** 验证子节点数组的位次保留与异常降级行为。 */
describe('子节点数组', () => {
  /** 验证子节点数组按原始顺序附加位置索引。 */
  it('带上位次：记号树有序，第几档就是第几档', () => {
    const node = asNode({ t: 'fn', args: [{ t: 'num' }, { t: 'col' }] })
    expect(nodeSlots(node, 'args')).toEqual([
      { at: 0, node: { t: 'num' } },
      { at: 1, node: { t: 'col' } },
    ])
  })

  /** 验证非数组或缺失的子节点字段返回空数组。 */
  it('不是数组就给空表，不抛错', () => {
    expect(nodeSlots(asNode({ t: 'fn', args: 'oops' }), 'args')).toEqual([])
    expect(nodeSlots(asNode({ t: 'fn' }), 'args')).toEqual([])
  })

  /** 验证数组中的非节点元素按原样保留并附带位置索引。 */
  it('数组里的非节点原样带过去，由渲染器自己降级', () => {
    const node = asNode({ t: 'fn', args: [null, 3] })
    expect(nodeSlots(node, 'args')).toEqual([
      { at: 0, node: null },
      { at: 1, node: 3 },
    ])
  })
})
