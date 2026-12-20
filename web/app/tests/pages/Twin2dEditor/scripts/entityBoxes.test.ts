/** @fileoverview 2D 实体世界盒、吸附盒及点集外接盒计算契约测试。 */
import { normalizeMark, normalizeNode, normalizeNodeStyle } from '@dt/twin2d'
import type { Twin2dMark, Twin2dNode, Twin2dNodeStyle } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import {
  markSnapBox,
  nodeSnapBox,
  nodeWorldBox,
  pointsBox,
} from '@/pages/Twin2dEditor/scripts/entityBoxes'

// 宽高不对称的测试节点样式，便于验证旋转换轴
const STYLE: Twin2dNodeStyle = mustStyle({
  id: 's1',
  name: '扁块',
  size: { w: 60, h: 20 },
})

/**
 * 归一化节点样式并在失败时抛错。
 * @param raw 原始样式定义
 */
function mustStyle(raw: unknown): Twin2dNodeStyle {
  const style = normalizeNodeStyle(raw)
  if (style === null) throw new Error('样式没造出来')
  return style
}

/**
 * 构造测试节点对象并在失败时抛错。
 * @param over 覆盖字段
 */
function nodeOf(over: Record<string, unknown> = {}): Twin2dNode {
  const node = normalizeNode({
    id: 'n1',
    styleId: 's1',
    x: 100,
    y: 200,
    ...over,
  })
  if (node === null) throw new Error('节点没造出来')
  return node
}

/**
 * 构造测试标注对象并在失败时抛错。
 * @param raw 原始标注定义
 */
function markOf(raw: Record<string, unknown>): Twin2dMark {
  const mark = normalizeMark(raw)
  if (mark === null) throw new Error('标注没造出来')
  return mark
}

/** 验证节点世界盒在不同旋转与覆盖尺寸下的计算结果。 */
describe('节点的世界盒', () => {
  /** 验证未旋转节点沿用样式原始尺寸。 */
  it('没转过的节点原样占样式那份尺寸', () => {
    expect(nodeWorldBox(nodeOf(), STYLE)).toEqual({
      x: 130,
      y: 210,
      w: 60,
      h: 20,
    })
  })

  /** 验证旋转 90 度时交换宽高。 */
  it('转过 90 度占的是换过来的宽高', () => {
    expect(nodeWorldBox(nodeOf({ rotate: 90 }), STYLE)).toEqual({
      x: 130,
      y: 210,
      w: 20,
      h: 60,
    })
  })

  /** 验证旋转 270 度时交换宽高。 */
  it('转过 270 度也一样换', () => {
    expect(nodeWorldBox(nodeOf({ rotate: 270 }), STYLE).w).toBe(20)
  })

  /** 验证旋转 180 度时不交换宽高。 */
  it('转过 180 度不换', () => {
    expect(nodeWorldBox(nodeOf({ rotate: 180 }), STYLE).w).toBe(60)
  })

  /** 验证节点自身指定尺寸时优先使用节点尺寸。 */
  it('节点自己写了尺寸就按它自己的算', () => {
    expect(nodeWorldBox(nodeOf({ w: 40, h: 40 }), STYLE)).toEqual({
      x: 120,
      y: 220,
      w: 40,
      h: 40,
    })
  })
})

/** 验证节点吸附盒在不同旋转角度下的计算结果。 */
describe('节点的吸附盒', () => {
  /** 验证未旋转节点的吸附盒左上角等于节点坐标。 */
  it('没转过时左上角就是节点自己的坐标', () => {
    expect(nodeSnapBox(nodeOf(), STYLE)).toEqual({
      x: 100,
      y: 200,
      w: 60,
      h: 20,
    })
  })

  /** 验证旋转 90 度时吸附盒左上角按交换后尺寸计算。 */
  it('转过 90 度时左上角跟着换过来的宽高回退', () => {
    expect(nodeSnapBox(nodeOf({ rotate: 90 }), STYLE)).toEqual({
      x: 120,
      y: 180,
      w: 20,
      h: 60,
    })
  })
})

/** 验证不同类型标注的吸附盒计算规则。 */
describe('标注的吸附盒', () => {
  /** 验证矩形标注直接返回自身边界参数。 */
  it('有框的那两档原样给四个数', () => {
    const mark = markOf({ id: 'm1', kind: 'rect', x: 10, y: 20, w: 30, h: 40 })

    expect(markSnapBox(mark)).toEqual({ x: 10, y: 20, w: 30, h: 40 })
  })

  /** 验证辅助线标注返回两端点的外接盒。 */
  it('辅助线取两端的外接盒', () => {
    const mark = markOf({
      id: 'm2',
      kind: 'line',
      x: 10,
      y: 80,
      x2: 50,
      y2: 20,
    })

    expect(markSnapBox(mark)).toEqual({ x: 10, y: 20, w: 40, h: 60 })
  })

  /** 验证反转端点顺序后辅助线外接盒保持一致。 */
  it('两端反着写也是同一只盒', () => {
    const mark = markOf({
      id: 'm3',
      kind: 'line',
      x: 50,
      y: 20,
      x2: 10,
      y2: 80,
    })

    expect(markSnapBox(mark)).toEqual({ x: 10, y: 20, w: 40, h: 60 })
  })

  /** 验证水平辅助线的外接盒高度为零。 */
  it('横平竖直的辅助线有一边是零', () => {
    const mark = markOf({
      id: 'm4',
      kind: 'line',
      x: 10,
      y: 40,
      x2: 90,
      y2: 40,
    })

    expect(markSnapBox(mark).h).toBe(0)
  })
})

/** 验证点集外接盒计算规则。 */
describe('一串点的外接盒', () => {
  /** 验证多个点的外接盒覆盖全部坐标极值。 */
  it('把所有点都圈进去', () => {
    const points = [
      { x: 10, y: 50 },
      { x: 70, y: 20 },
      { x: 30, y: 90 },
    ]

    expect(pointsBox(points)).toEqual({ x: 10, y: 20, w: 60, h: 70 })
  })

  /** 验证单点返回零宽高外接盒。 */
  it('只有一个点时是一只零尺寸的盒', () => {
    expect(pointsBox([{ x: 5, y: 6 }])).toEqual({ x: 5, y: 6, w: 0, h: 0 })
  })

  /** 验证空点集返回 null。 */
  it('一个点都没有时没有盒', () => {
    expect(pointsBox([])).toBeNull()
  })
})
