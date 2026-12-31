/** @fileoverview 漫游缓动函数与球面机位位姿插值行为测试。 */
import { describe, expect, it } from 'vitest'

import { applyRoamEasing, interpTwinPose, type TwinPose } from '../src/roamPose'

/**
 * 构造以原点为注视点的测试机位位姿。
 *
 * @param position 相机位置坐标。
 * @param fov 相机视场角。
 */
function poseAt(position: [number, number, number], fov = 40): TwinPose {
  return { position, target: [0, 0, 0], fov }
}

// 左侧基准测试位姿
const LEFT = poseAt([10, 0, 0])
// 正前方基准测试位姿
const FRONT = poseAt([0, 0, 10], 60)

/** 漫游缓动曲线测试。 */
describe('applyRoamEasing', () => {
  /** 验证起点与终点值原样保留。 */
  it('两个端点原样穿过', () => {
    expect(applyRoamEasing(0)).toBe(0)
    expect(applyRoamEasing(1)).toBe(1)
  })

  /** 验证缓动曲线对称且两端平缓。 */
  it('中点仍是中点，两头慢中间快', () => {
    expect(applyRoamEasing(0.5)).toBeCloseTo(0.5, 6)
    expect(applyRoamEasing(0.1)).toBeLessThan(0.1)
    expect(applyRoamEasing(0.9)).toBeGreaterThan(0.9)
  })

  /** 验证越界与非有限进度被夹取至端点。 */
  it('超出 [0,1] 的进度夹回端点', () => {
    expect(applyRoamEasing(-5)).toBe(0)
    expect(applyRoamEasing(9)).toBe(1)
    expect(applyRoamEasing(Number.NaN)).toBe(0)
  })
})

/** 机位位姿插值测试。 */
describe('interpTwinPose', () => {
  /** 验证插值端点还原起始与目标位姿。 */
  it('两端各自还原成起点与终点', () => {
    expect(interpTwinPose(LEFT, FRONT, 0).position).toEqual([10, 0, 0])
    expect(interpTwinPose(LEFT, FRONT, 1).position[2]).toBeCloseTo(10, 6)
  })

  /** 验证视场角按线性规则插值。 */
  it('fov 线性插值', () => {
    expect(interpTwinPose(LEFT, FRONT, 0.5).fov).toBeCloseTo(50, 6)
  })

  /** 验证中间位置保持球面半径不变。 */
  it('半程时机位仍在球面上，而不是两点连线的中点', () => {
    const pose = interpTwinPose(LEFT, FRONT, 0.5)
    const radius = Math.hypot(...pose.position)
    expect(radius).toBeCloseTo(10, 6)
  })

  /** 验证注视点随插值进度同步过渡。 */
  it('注视点跟着一起插值', () => {
    const moved: TwinPose = {
      position: [0, 0, 10],
      target: [2, 0, 0],
      fov: 40,
    }
    expect(interpTwinPose(LEFT, moved, 0.5).target[0]).toBeCloseTo(1, 6)
  })

  /** 验证退化机位下保持结果有限且不产生非数值。 */
  it('机位与注视点重合的那一端退回直线，不产生 NaN', () => {
    const degenerate = poseAt([0, 0, 0])
    const pose = interpTwinPose(degenerate, FRONT, 0.5)
    expect(pose.position.every((axis) => Number.isFinite(axis))).toBe(true)
    expect(pose.position).toEqual([0, 0, 5])
  })

  /** 验证接近同向的端点插值保持数值稳定。 */
  it('两端方向几乎重合时也不除零', () => {
    const almost = poseAt([10, 0, 1e-9])
    const pose = interpTwinPose(LEFT, almost, 0.5)
    expect(pose.position.every((axis) => Number.isFinite(axis))).toBe(true)
  })

  /** 验证水平反向端点全程保持球面半径。 */
  it('正相反机位（180°）全程保持球面半径，不在中点塌陷到注视点', () => {
    const back = poseAt([0, 0, -10])
    for (const t of [0, 0.1, 0.25, 0.3, 0.5, 0.55, 0.75, 0.9, 1]) {
      const pose = interpTwinPose(FRONT, back, t)
      expect(pose.position.every((axis) => Number.isFinite(axis))).toBe(true)
      expect(Math.hypot(...pose.position)).toBeCloseTo(10, 6)
    }
    const mid = interpTwinPose(FRONT, back, 0.5)
    expect(Math.abs(mid.position[0])).toBeCloseTo(10, 6)
    expect(mid.position[1]).toBeCloseTo(0, 6)
  })

  /** 验证上下反向端点保持球面半径且数值有限。 */
  it('上下正相反（+Y 到 -Y）时回退正交切向，保持球面半径且不产生 NaN', () => {
    const top = poseAt([0, 10, 0])
    const bottom = poseAt([0, -10, 0])
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const pose = interpTwinPose(top, bottom, t)
      expect(pose.position.every((axis) => Number.isFinite(axis))).toBe(true)
      expect(Math.hypot(...pose.position)).toBeCloseTo(10, 6)
    }
  })
})
