/**
 * @fileoverview 调色板到画布的拖放与新增辅助工具，提供拖拽 MIME 类型、落点计算与节点初始种子构造。
 */
import { clamp } from '@dt/twin2d'
import type {
  Pt,
  Twin2dCanvas,
  Twin2dConfig,
  Twin2dNode,
  Twin2dNodeSize,
  Twin2dNodeStyle,
} from '@dt/twin2d'

import { addNode } from './nodeOps'
import type { Twin2dAdded } from './nodeOps'
import { TWIN_2D_DEFAULT_SNAP, snapPoint } from './snapping'
import type { Twin2dSnapOptions } from './snapping'
import { twin2dNodeStyleOf } from './styleOps'

export const TWIN_2D_STYLE_DRAG_MIME = 'application/x-twin2d-style-id' // 节点样式拖拽 MIME 类型

/**
 * 计算释放点对应的节点左上角坐标（居中偏移、吸附网格并限制在画布范围内）。
 * @param at 释放点坐标
 * @param size 样式默认尺寸
 * @param canvas 画布配置
 * @param snap 吸附配置
 */
export function twin2dDropPoint(
  at: Pt,
  size: Twin2dNodeSize,
  canvas: Twin2dCanvas,
  snap: Twin2dSnapOptions,
): Pt {
  const corner = { x: at.x - size.w / 2, y: at.y - size.h / 2 }
  const snapped = snapPoint(corner, snap)
  return {
    x: clamp(snapped.x, 0, Math.max(0, canvas.width - size.w)),
    y: clamp(snapped.y, 0, Math.max(0, canvas.height - size.h)),
  }
}

/**
 * 在画布中心新增指定样式的节点，样式不存在时返回原配置与 null id。
 * @param config 当前配置
 * @param styleId 节点样式 id
 */
export function addNodeAtCenter(
  config: Twin2dConfig,
  styleId: string,
): Twin2dAdded {
  const style = twin2dNodeStyleOf(config, styleId)
  if (style === null) return { config, id: null }
  const { canvas } = config
  const center = { x: canvas.width / 2, y: canvas.height / 2 }
  const snap = { ...TWIN_2D_DEFAULT_SNAP, grid: canvas.grid }
  const where = twin2dDropPoint(center, style.size, canvas, snap)
  return addNode(config, twin2dNodeSeed(style, where))
}

const TEXT_ONLY_CATEGORY = 'label' // 仅展示文本的样式分类标识

/**
 * 根据样式和落点构造新节点初始数据。
 * @param style 节点样式
 * @param at 节点左上角坐标
 */
export function twin2dNodeSeed(
  style: Twin2dNodeStyle,
  at: Pt,
): Partial<Omit<Twin2dNode, 'id'>> {
  const seed = { styleId: style.id, x: at.x, y: at.y }
  return style.category === TEXT_ONLY_CATEGORY
    ? { ...seed, label: style.name }
    : seed
}
