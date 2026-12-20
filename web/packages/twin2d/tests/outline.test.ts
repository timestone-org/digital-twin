/**
 * @fileoverview 节点外缘投影测试，验证四种外缘形状下的落点收敛、中点保真与法线不变性。
 */
import { describe, expect, it } from 'vitest'

import { perimeterPoint } from '../src/geometry'
import { twin2dOutlinePoint } from '../src/outline'
import type { Box } from '../src/geometry'
import type { Twin2dOutline } from '../src/types'

const BOX: Box = { x: 0, y: 0, w: 200, h: 100 } // 非正方形测试盒

const MID_T = [0.125, 0.375, 0.625, 0.875] // 四条边中点的周长参数

const RECT: Twin2dOutline = { kind: 'rect', r: 0 } // 矩形外缘夹具
const ROUND: Twin2dOutline = { kind: 'round', r: 20 } // 圆角矩形外缘夹具
const ELLIPSE: Twin2dOutline = { kind: 'ellipse', r: 0 } // 椭圆外缘夹具
const CAPSULE: Twin2dOutline = { kind: 'capsule', r: 0 } // 胶囊外缘夹具

/**
 * 计算周长参数对应点投影到指定外缘后的落点。
 * @param outline 外缘定义
 * @param t 周长参数
 */
function at(outline: Twin2dOutline, t: number): { x: number; y: number } {
  return twin2dOutlinePoint(BOX, outline, perimeterPoint(BOX, t)).point
}

/** 验证矩形外缘投影行为。 */
describe('矩形那一档', () => {
  /** 验证矩形外缘保留原始周长落点。 */
  it('原样返回，一个数都不动', () => {
    for (const t of [0, 0.1, 0.25, 0.4, 0.9]) {
      expect(at(RECT, t)).toEqual(perimeterPoint(BOX, t).point)
    }
  })
})

/** 验证四条边中点在各外缘形状下保持不动。 */
describe('四条边的中点', () => {
  /** 验证非矩形外缘在四条边中点位置与原落点一致。 */
  it.each([
    ['round', ROUND],
    ['ellipse', ELLIPSE],
    ['capsule', CAPSULE],
  ] as const)('%s 档下一律原地不动', (_name, outline) => {
    for (const t of MID_T) {
      const before = perimeterPoint(BOX, t).point
      expect(at(outline, t).x).toBeCloseTo(before.x, 9)
      expect(at(outline, t).y).toBeCloseTo(before.y, 9)
    }
  })
})

/** 验证各外缘形状仅向盒内收缩投影点。 */
describe('往里收', () => {
  /** 验证圆角矩形将角点投影到角圆边界。 */
  it('圆角档把四角上的点拉到那枚角圆上', () => {
    const point = at(ROUND, 0)

    expect(Math.hypot(point.x + 80, point.y + 30)).toBeCloseTo(20, 9)
    expect(point.x).toBeGreaterThan(-100)
    expect(point.y).toBeGreaterThan(-50)
  })

  /** 验证椭圆外缘将角点投影到椭圆曲线上。 */
  it('椭圆档把角上的点拉到椭圆上', () => {
    const point = at(ELLIPSE, 0)

    expect((point.x / 100) ** 2 + (point.y / 50) ** 2).toBeCloseTo(1, 9)
    expect(Math.abs(point.x)).toBeLessThan(100)
  })

  /** 验证胶囊外缘较普通圆角向内收缩更明显。 */
  it('胶囊档的圆角半径就是短边之半，比圆角档收得更狠', () => {
    expect(Math.abs(at(CAPSULE, 0).x)).toBeLessThan(Math.abs(at(ROUND, 0).x))
  })

  /** 验证所有外缘形状的投影点均不超出外接矩形。 */
  it('每一档都只往里收，一处都不许推到外接矩形之外', () => {
    for (const outline of [ROUND, ELLIPSE, CAPSULE]) {
      for (let t = 0; t < 1; t += 0.01) {
        const point = at(outline, t)
        expect(Math.abs(point.x)).toBeLessThanOrEqual(100 + 1e-9)
        expect(Math.abs(point.y)).toBeLessThanOrEqual(50 + 1e-9)
      }
    }
  })
})

/** 验证盒内部点的投影保持不变。 */
describe('盒内部的点', () => {
  /** 验证内部点不会被外推至外缘。 */
  it('原地不动，不会被推到外缘上', () => {
    const inside = { point: { x: 10, y: 5 }, normal: { x: 0, y: -1 } }

    expect(twin2dOutlinePoint(BOX, ELLIPSE, inside).point).toEqual({
      x: 10,
      y: 5,
    })
  })

  /** 验证中心点原样返回且无无效数值。 */
  it('正中那一点原样返回，不产 NaN', () => {
    const center = { point: { x: 0, y: 0 }, normal: { x: 0, y: -1 } }

    expect(twin2dOutlinePoint(BOX, CAPSULE, center).point).toEqual({
      x: 0,
      y: 0,
    })
  })
})

/** 验证外缘投影保留输入法线方向。 */
describe('法线', () => {
  /** 验证法线向量在投影前后保持一致。 */
  it('一个字都不动，原样带出去', () => {
    const raw = perimeterPoint(BOX, 0.3)

    expect(twin2dOutlinePoint(BOX, ELLIPSE, raw).normal).toEqual(raw.normal)
  })
})

/** 验证退化尺寸盒子的边界处理。 */
describe('退化的盒', () => {
  /** 验证零宽高盒原样返回输入点。 */
  it('宽高非正时原样返回，不产 NaN', () => {
    const flat: Box = { x: 0, y: 0, w: 0, h: 0 }
    const raw = { point: { x: 3, y: 4 }, normal: { x: 1, y: 0 } }

    expect(twin2dOutlinePoint(flat, ELLIPSE, raw).point).toEqual({ x: 3, y: 4 })
  })
})
