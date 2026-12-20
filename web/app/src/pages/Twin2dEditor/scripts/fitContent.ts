/** @fileoverview 计算 2D 孪生画布内容包围盒，并生成将画布裁剪贴合内容的纯函数变更。 */
import {
  TWIN_2D_MAX_CANVAS_SIZE,
  TWIN_2D_MIN_CANVAS_SIZE,
  clamp,
} from '@dt/twin2d'
import type { Pt, Twin2dConfig } from '@dt/twin2d'

import { markSnapBox, nodeSnapBox, pointsBox } from './entityBoxes'
import type { Twin2dSnapBox } from './snapping'
import { twin2dMergedEdgeStyles, twin2dMergedNodeStyles } from './styleOps'
import { edgePolyline } from './waypointOps'

export const TWIN_2D_FIT_MARGIN = 20 // 内容裁剪四周默认留白像素

/** 画布内容外接盒与裁剪参数。 */
export interface Twin2dContentFit {
  /** 全图内容设计坐标外接盒。 */
  content: Twin2dSnapBox
  /** 裁剪后的目标画布尺寸。 */
  canvas: { width: number; height: number }
  /** 内容整体平移量。 */
  shift: Pt
  /** 当前画布是否已与内容完全贴合。 */
  exact: boolean
}

/**
 * 计算整张图内容的外接包围盒，无内容时返回 null。
 * @param config 当前配置
 */
export function twin2dContentBox(config: Twin2dConfig): Twin2dSnapBox | null {
  const nodeStyles = twin2dMergedNodeStyles(config.styles)
  const edgeStyles = twin2dMergedEdgeStyles(config.edgeStyles)
  const byId = new Map(nodeStyles.map((style) => [style.id, style]))
  const boxes: Twin2dSnapBox[] = []
  for (const node of config.nodes) {
    const style = byId.get(node.styleId)
    if (style !== undefined) boxes.push(nodeSnapBox(node, style))
  }
  for (const mark of config.marks) boxes.push(markSnapBox(mark))
  for (const edge of config.edges) {
    const line = edgePolyline(edge, config.nodes, nodeStyles, edgeStyles)
    const box = pointsBox(line)
    if (box !== null) boxes.push(box)
  }
  return unionOf(boxes)
}

/**
 * 计算当前配置的裁剪方案，无内容时返回 null。
 * @param config 当前配置
 */
export function twin2dContentFitOf(
  config: Twin2dConfig,
): Twin2dContentFit | null {
  const box = twin2dContentBox(config)
  return box === null ? null : twin2dContentFit(box, config.canvas)
}

/**
 * 根据内容外接盒计算目标画布尺寸与整体位移。
 * @param content 内容外接包围盒
 * @param canvas 当前画布尺寸
 * @param margin 四周留白像素
 */
export function twin2dContentFit(
  content: Twin2dSnapBox,
  canvas: { width: number; height: number },
  margin: number = TWIN_2D_FIT_MARGIN,
): Twin2dContentFit {
  const pad = Math.max(0, margin)
  const size = {
    width: side(content.w + pad * 2),
    height: side(content.h + pad * 2),
  }
  const shift = { x: pad - content.x, y: pad - content.y }
  return {
    content,
    canvas: size,
    shift,
    exact:
      size.width === canvas.width &&
      size.height === canvas.height &&
      shift.x === 0 &&
      shift.y === 0,
  }
}

/**
 * 将配置裁剪贴合内容并同步平移全部实体坐标，已贴合时返回原配置。
 * @param config 当前配置
 * @param fit 裁剪方案
 */
export function twin2dFitToContent(
  config: Twin2dConfig,
  fit: Twin2dContentFit,
): Twin2dConfig {
  if (fit.exact) return config
  const { x, y } = fit.shift
  return {
    ...config,
    canvas: { ...config.canvas, ...fit.canvas },
    nodes: config.nodes.map((node) => ({
      ...node,
      x: node.x + x,
      y: node.y + y,
    })),
    marks: config.marks.map((mark) =>
      mark.kind === 'line'
        ? {
            ...mark,
            x: mark.x + x,
            y: mark.y + y,
            x2: mark.x2 + x,
            y2: mark.y2 + y,
          }
        : { ...mark, x: mark.x + x, y: mark.y + y },
    ),
    edges: config.edges.map((edge) => ({
      ...edge,
      waypoints: edge.waypoints.map((at) => ({ x: at.x + x, y: at.y + y })),
    })),
  }
}

/**
 * 计算一组包围盒的联合外接盒，空列表时返回 null。
 * @param boxes 包围盒列表
 */
function unionOf(boxes: readonly Twin2dSnapBox[]): Twin2dSnapBox | null {
  const first = boxes[0]
  if (first === undefined) return null
  let left = first.x
  let top = first.y
  let right = first.x + first.w
  let bottom = first.y + first.h
  for (const box of boxes) {
    left = Math.min(left, box.x)
    top = Math.min(top, box.y)
    right = Math.max(right, box.x + box.w)
    bottom = Math.max(bottom, box.y + box.h)
  }
  return { x: left, y: top, w: right - left, h: bottom - top }
}

/**
 * 将画布边长取整并限制在合法范围内。
 * @param value 原始边长数值
 */
function side(value: number): number {
  return clamp(
    Math.round(value),
    TWIN_2D_MIN_CANVAS_SIZE,
    TWIN_2D_MAX_CANVAS_SIZE,
  )
}
