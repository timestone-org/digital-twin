/**
 * @fileoverview 样式工作台画布的 DOM 坐标换算、图元矩形量测与命中检测辅助函数。
 */
import type { Pt, Twin2dNodeSize, Twin2dNodeStyle } from '@dt/twin2d'

import { findTwin2dPrim } from './primOps'
import type { Twin2dLocalRect } from './styleStudioOps'

/**
 * 视口指针坐标换算到节点局部设计坐标（0..w, 0..h）。
 * @param host 节点外框 DOM 元素
 * @param size 节点当前设计尺寸
 * @param at 指针视口坐标
 */
export function clientToNodeLocal(
  host: HTMLElement | null,
  size: Twin2dNodeSize,
  at: { clientX: number; clientY: number },
): Pt | null {
  if (host === null) return null
  const rect = host.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  const sx = rect.width / Math.max(1, size.w)
  const sy = rect.height / Math.max(1, size.h)
  return { x: (at.clientX - rect.left) / sx, y: (at.clientY - rect.top) / sy }
}

/**
 * 量测指定图元在节点局部坐标系中的真实渲染矩形。
 * @param host 节点外框 DOM 元素
 * @param size 节点当前设计尺寸
 * @param primId 目标图元 id
 */
export function measureStudioPrimRect(
  host: HTMLElement | null,
  size: Twin2dNodeSize,
  primId: string,
): Twin2dLocalRect | null {
  if (host === null || primId === '') return null
  const hostRect = host.getBoundingClientRect()
  if (hostRect.width <= 0 || hostRect.height <= 0) return null
  const escaped =
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(primId)
      : primId.replace(/["\\]/g, '\\$&')
  const el = host.querySelector(`[data-prim-id="${escaped}"]`)
  if (!(el instanceof Element)) return null
  const box = el.getBoundingClientRect()
  const sx = hostRect.width / Math.max(1, size.w)
  const sy = hostRect.height / Math.max(1, size.h)
  return {
    x: (box.left - hostRect.left) / sx,
    y: (box.top - hostRect.top) / sy,
    w: box.width / sx,
    h: box.height / sy,
  }
}

/**
 * 量测指定图元所在父容器的局部宽高；顶层图元回退到节点尺寸。
 * @param host 节点外框 DOM 元素
 * @param style 当前节点样式
 * @param primId 目标图元 id
 */
export function measureStudioParentSize(
  host: HTMLElement | null,
  style: Twin2dNodeStyle,
  primId: string,
): Twin2dNodeSize {
  const at = findTwin2dPrim(style.prims, primId)
  if (at === null || at.parentId === null) return style.size
  const rect = measureStudioPrimRect(host, style.size, at.parentId)
  return rect !== null && rect.w > 0 && rect.h > 0
    ? { w: rect.w, h: rect.h }
    : style.size
}

/**
 * 从指针事件目标向上命中最近的图元 DOM 节点并取出其 id。
 * @param event 指针事件
 */
export function hitStudioPrimId(event: Event): string {
  if (!(event.target instanceof Element)) return ''
  return (
    event.target.closest('[data-prim-id]')?.getAttribute('data-prim-id') ?? ''
  )
}

/**
 * 返回未量测到图元矩形时的节点整框兜底矩形。
 * @param size 节点设计尺寸
 */
export function fallbackNodeRect(size: Twin2dNodeSize): Twin2dLocalRect {
  return { x: 0, y: 0, w: size.w, h: size.h }
}

/**
 * 将画布缩放倍率限制在允许范围内并保留两位小数。
 * @param next 目标缩放倍率
 */
export function clampStudioZoom(next: number): number {
  return Math.min(4, Math.max(0.5, Math.round(next * 100) / 100))
}
