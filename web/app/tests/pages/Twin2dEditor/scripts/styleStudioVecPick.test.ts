/**
 * @fileoverview 矢量取点与多边形顶点操作算子的单元测试。
 */
import { normalizePrims } from '@dt/twin2d'
import type { Twin2dPrim } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import {
  moveVecPolyVertex,
  nodeLocalToVecPoint,
  removeVecPolyVertex,
  vecOverlaySvgPath,
  vecPickedOverlayPoints,
  vecPointToNodeLocal,
  vecPolyOverlayPoints,
} from '@/pages/Twin2dEditor/scripts/styleStudioVecPick'

const RECT = { x: 20, y: 10, w: 100, h: 50 } // 示例矢量图元边界矩形

/**
 * 构造示例多边形矢量图元。
 * @param over 需要覆盖的图元字段
 */
function vecPrim(over: Record<string, unknown> = {}): Twin2dPrim {
  const one = normalizePrims(
    [
      {
        id: 'v1',
        kind: 'vec',
        coord: 'unit',
        shape: {
          kind: 'poly',
          points: [
            [0, 1],
            [0.5, 0],
            [1, 1],
          ],
          closed: true,
        },
        ...over,
      },
    ],
    0,
  )[0]
  if (one === undefined) throw new Error('样例矢量未构造')
  return one
}

/** 验证矢量取点与顶点编辑算子的坐标换算、投影与边界约束。 */
describe('styleStudioVecPick 矢量取点与顶点算子', () => {
  /** 验证 unit 与 px 坐标在吸附和自由模式下的双向换算结果。 */
  it('unit 与 px 坐标口径的双向换算及吸附/自由模式准确无误', () => {
    expect(nodeLocalToVecPoint({ x: 71, y: 36 }, 'unit', RECT, true)).toEqual([
      0.5, 0.5,
    ])
    expect(nodeLocalToVecPoint({ x: 71, y: 36 }, 'unit', RECT, false)).toEqual([
      0.51, 0.52,
    ])
    expect(nodeLocalToVecPoint({ x: 45.4, y: 22.6 }, 'px', RECT, true)).toEqual(
      [25, 13],
    )
    expect(
      nodeLocalToVecPoint({ x: 45.4, y: 22.6 }, 'px', RECT, false),
    ).toEqual([25.4, 12.6])

    expect(vecPointToNodeLocal([0.5, 0.5], 'unit', RECT)).toEqual({
      x: 70,
      y: 35,
    })
    expect(vecPointToNodeLocal([25, 13], 'px', RECT)).toEqual({
      x: 45,
      y: 23,
    })
  })

  /** 验证叠加层顶点投影过滤非多边形矢量图元并生成正确路径。 */
  it('叠加层顶点与取点投影过滤非 vec/poly 图元并输出正确 SVG 路径', () => {
    const poly = vecPrim()
    const box = normalizePrims([{ id: 'b1', kind: 'box' }], 0)[0]
    if (box === undefined) throw new Error('box 缺失')

    expect(vecPolyOverlayPoints(null, RECT)).toEqual([])
    expect(vecPolyOverlayPoints(box, RECT)).toEqual([])
    expect(vecPolyOverlayPoints(poly, RECT)).toEqual([
      { x: 20, y: 60 },
      { x: 70, y: 10 },
      { x: 120, y: 60 },
    ])

    expect(
      vecPickedOverlayPoints(
        [
          [0, 0],
          [1, 1],
        ],
        poly,
        RECT,
      ),
    ).toEqual([
      { x: 20, y: 10 },
      { x: 120, y: 60 },
    ])
    expect(vecPickedOverlayPoints(null, poly, RECT)).toEqual([])

    expect(vecOverlaySvgPath([{ x: 0, y: 0 }], false)).toBe('')
    expect(
      vecOverlaySvgPath(
        [
          { x: 0, y: 0 },
          { x: 10, y: 20 },
        ],
        false,
      ),
    ).toBe('M 0 0 L 10 20')
    expect(
      vecOverlaySvgPath(
        [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
          { x: 10, y: 10 },
        ],
        true,
      ),
    ).toBe('M 0 0 L 10 0 L 10 10 Z')
  })

  /** 验证多边形顶点的拖动、删除及最少顶点下限约束。 */
  it('moveVecPolyVertex 与 removeVecPolyVertex 支持拖动、删除并守住至少 2 点下限', () => {
    const poly = vecPrim()
    const moved = moveVecPolyVertex(poly, 1, { x: 70, y: 35 }, RECT, true)
    expect(
      moved.kind === 'vec' &&
        moved.shape.kind === 'poly' &&
        moved.shape.points[1],
    ).toEqual([0.5, 0.5])
    expect(moveVecPolyVertex(moved, 1, { x: 70, y: 35 }, RECT, true)).toBe(
      moved,
    )
    expect(moveVecPolyVertex(poly, 99, { x: 70, y: 35 }, RECT, true)).toBe(poly)

    const removed = removeVecPolyVertex(poly, 1)
    expect(
      removed.kind === 'vec' &&
        removed.shape.kind === 'poly' &&
        removed.shape.points.length,
    ).toBe(2)
    expect(removeVecPolyVertex(removed, 0)).toBe(removed)
    expect(removeVecPolyVertex(poly, -1)).toBe(poly)
  })
})
