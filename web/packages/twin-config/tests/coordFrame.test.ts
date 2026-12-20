/** @fileoverview 坐标基准原点计算、坐标换算与三元组比较测试。 */
import { describe, expect, it } from 'vitest'

import {
  sameVec3,
  toFrameCoords,
  toWorldCoords,
  twinFrameOrigin,
  type TwinHorizontalSpan,
} from '../src/coordFrame'
import type { Vec3 } from '../src/types'

// 测试用水平占地包围盒
const SPAN: TwinHorizontalSpan = { minX: 0, maxX: 20, minZ: -40, maxZ: -20 }

/** 验证不同坐标基准下的原点计算。 */
describe('基准原点', () => {
  /** 验证模型原点基准直接返回模型自身位置。 */
  it('模型原点那一档就是模型自己的位置，包围盒一眼都不看', () => {
    expect(twinFrameOrigin('model', [3, 5, 7], SPAN)).toEqual([3, 5, 7])
  })

  /** 验证模型中心基准仅偏移水平轴并保留高度轴。 */
  it('模型中心那一档只挪前后左右，高度轴仍落在模型原点上', () => {
    expect(twinFrameOrigin('center', [3, 5, 7], SPAN)).toEqual([10, 5, -30])
  })

  /** 验证缺省位置与模型原点基准对应世界原点。 */
  it('缺省摆放 + 模型原点 = 世界原点（存量配置的读数一个字都不变）', () => {
    expect(twinFrameOrigin('model', [0, 0, 0], SPAN)).toEqual([0, 0, 0])
  })

  /** 验证缺失包围盒时中心基准回退到模型原点。 */
  it('模型还没装载时退回模型原点，不编一个中心', () => {
    expect(twinFrameOrigin('center', [3, 5, 7], null)).toEqual([3, 5, 7])
  })

  /** 验证包围盒含非有限数时中心基准回退到模型原点。 */
  it('包围盒里有非有限值时同样退回模型原点', () => {
    const broken: TwinHorizontalSpan = {
      minX: Number.NaN,
      maxX: 20,
      minZ: -40,
      maxZ: -20,
    }
    expect(twinFrameOrigin('center', [3, 5, 7], broken)).toEqual([3, 5, 7])
  })

  /** 验证返回值为新数组，不复用输入引用。 */
  it('返回的是新数组，不把调用方的摆放数组交出去', () => {
    const position: Vec3 = [1, 2, 3]
    const origin = twinFrameOrigin('model', position, null)
    expect(origin).not.toBe(position)
  })
})

/** 验证世界坐标与基准坐标之间的往返换算。 */
describe('读数换算', () => {
  /** 验证世界坐标与基准坐标互为逆运算。 */
  it('世界坐标减原点得读数，加回去还是原来那个点', () => {
    const world: Vec3 = [12, 4, -25]
    const origin: Vec3 = [10, 0, -30]

    const shown = toFrameCoords(world, origin)

    expect(shown).toEqual([2, 4, 5])
    expect(toWorldCoords(shown, origin)).toEqual(world)
  })

  /** 验证原点为零向量时换算保持原坐标。 */
  it('原点在世界原点上时读数就是世界坐标', () => {
    expect(toFrameCoords([7, 8, 9], [0, 0, 0])).toEqual([7, 8, 9])
  })
})

/** 验证三维向量的逐分量相等判定。 */
describe('三元组比较', () => {
  /** 验证三元组仅在逐分量完全相等时返回真。 */
  it('逐位相等才算没变；只差一位也算变了', () => {
    expect(sameVec3([1, 2, 3], [1, 2, 3])).toBe(true)
    expect(sameVec3([1, 2, 3], [1, 2, 3.0001])).toBe(false)
  })
})
