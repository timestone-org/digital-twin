/** @fileoverview 计算节点、标注与折线点集在画布设计坐标系中的轴对齐包围盒。 */
import { centerBoxOf } from '@dt/twin2d'
import type {
  Box,
  Pt,
  Twin2dMark,
  Twin2dNode,
  Twin2dNodeStyle,
} from '@dt/twin2d'

import type { Twin2dPickKind } from './editorSelection'
import type { Twin2dSnapBox } from './snapping'

/** 可框选实体及其设计坐标包围盒。 */
export interface Twin2dEntityBox {
  kind: Twin2dPickKind
  id: string
  box: Twin2dSnapBox
}

const QUARTER_TURNS: readonly number[] = [90, 270] // 需交换宽高的旋转角度

/**
 * 计算节点以中心为参考的世界坐标包围盒。
 * @param node 节点实例
 * @param style 节点样式
 */
export function nodeWorldBox(node: Twin2dNode, style: Twin2dNodeStyle): Box {
  const box = centerBoxOf(node, style.size)
  const turned = QUARTER_TURNS.includes(node.rotate)
  return turned ? { x: box.x, y: box.y, w: box.h, h: box.w } : box
}

/**
 * 计算节点以左上角为参考的轴对齐包围盒。
 * @param node 节点实例
 * @param style 节点样式
 */
export function nodeSnapBox(
  node: Twin2dNode,
  style: Twin2dNodeStyle,
): Twin2dSnapBox {
  const box = nodeWorldBox(node, style)
  return { x: box.x - box.w / 2, y: box.y - box.h / 2, w: box.w, h: box.h }
}

/**
 * 计算标注以左上角为参考的轴对齐包围盒。
 * @param mark 标注对象
 */
export function markSnapBox(mark: Twin2dMark): Twin2dSnapBox {
  if (mark.kind !== 'line') {
    return { x: mark.x, y: mark.y, w: mark.w, h: mark.h }
  }
  return {
    x: Math.min(mark.x, mark.x2),
    y: Math.min(mark.y, mark.y2),
    w: Math.abs(mark.x2 - mark.x),
    h: Math.abs(mark.y2 - mark.y),
  }
}

/**
 * 计算折线点序列的外接包围盒，空序列时返回 null。
 * @param points 折线点序列
 */
export function pointsBox(points: readonly Pt[]): Twin2dSnapBox | null {
  const first = points[0]
  if (first === undefined) return null
  let minX = first.x
  let maxX = first.x
  let minY = first.y
  let maxY = first.y
  for (const point of points) {
    minX = Math.min(minX, point.x)
    maxX = Math.max(maxX, point.x)
    minY = Math.min(minY, point.y)
    maxY = Math.max(maxY, point.y)
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}
