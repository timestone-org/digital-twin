/** @fileoverview 验证节点入场错峰延迟的视觉排序、并列稳定、封顶与起拍偏移规则。 */
import { describe, expect, it } from 'vitest'

import {
  ENTER_STAGGER_MS,
  MAX_STAGGERED_NODES,
  entranceDelays,
} from '../src/entranceStagger'
import type { RuntimeNode } from '../src/nodeTree'

/**
 * 构造位于指定坐标的测试用运行时节点。
 * @param id 节点标识
 * @param x 横坐标
 * @param y 纵坐标
 */
function nodeAt(id: string, x: number, y: number): RuntimeNode {
  return {
    id,
    moduleType: 'leaf',
    box: { x, y, w: 100, h: 50 },
    zIndex: 1,
    isVisible: true,
    isContainer: false,
    config: {},
    children: [],
    bindings: [],
  }
}

/** 验证入场错峰延迟计算规则。 */
describe('入场错峰', () => {
  /** 验证节点按先上后下、同行先左后右顺序计算延迟。 */
  it('按视觉序排队：先上后下，同一行先左后右', () => {
    const delays = entranceDelays(
      [nodeAt('right', 500, 0), nodeAt('below', 0, 300), nodeAt('left', 0, 0)],
      0,
    )

    expect(delays.get('left')).toBe(0)
    expect(delays.get('right')).toBe(ENTER_STAGGER_MS)
    expect(delays.get('below')).toBe(ENTER_STAGGER_MS * 2)
  })

  /** 验证坐标相同的节点按标识稳定排序。 */
  it('坐标完全相同的并列格按 id 定序，两次算出来一个样', () => {
    const nodes = [nodeAt('b', 0, 0), nodeAt('a', 0, 0)]

    expect(entranceDelays(nodes, 0)).toEqual(
      entranceDelays([...nodes].reverse(), 0),
    )
    expect(entranceDelays(nodes, 0).get('a')).toBe(0)
  })

  /** 验证超出数量上限后的节点延迟封顶于最大档位。 */
  it('错峰封顶：排在上限之后的格子与最后一档同时出现', () => {
    const nodes = Array.from({ length: MAX_STAGGERED_NODES + 5 }, (_, index) =>
      nodeAt(`n${String(index).padStart(2, '0')}`, 0, index * 10),
    )
    const delays = entranceDelays(nodes, 0)
    const cap = MAX_STAGGERED_NODES * ENTER_STAGGER_MS

    expect(delays.get(`n${MAX_STAGGERED_NODES}`)).toBe(cap)
    expect(delays.get(`n${MAX_STAGGERED_NODES + 4}`)).toBe(cap)
  })

  /** 验证起拍延迟参数会整体平移全部节点延迟。 */
  it('起拍延迟整体平移每一格', () => {
    const delays = entranceDelays([nodeAt('a', 0, 0), nodeAt('b', 0, 10)], 200)

    expect(delays.get('a')).toBe(200)
    expect(delays.get('b')).toBe(200 + ENTER_STAGGER_MS)
  })
})
