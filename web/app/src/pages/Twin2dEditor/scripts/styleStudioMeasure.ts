/**
 * @fileoverview 样式工作台画布的 DOM 坐标换算、图元矩形与定位包含块量测、
 * 可见图元几何采集及命中检测辅助函数。
 */
import type {
  Pt,
  Twin2dNodeSize,
  Twin2dNodeStyle,
  Twin2dPrim,
} from '@dt/twin2d'

import { findTwin2dPrim } from './primOps'
import type { Twin2dLocalRect } from './styleStudioOps'
import {
  studioPrimLabel,
  studioPrimSummary,
  type StudioPrimGeometry,
} from './styleStudioPicking'

const OPACITY_VISIBLE_EPS = 0.001 // 判定图元视觉不可见的不透明度阈值

/**
 * 转义图元 ID 以安全拼接 DOM 属性选择器。
 * @param primId 图元 ID
 */
function escapePrimSelectorId(primId: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(primId)
    : primId.replace(/["\\]/g, '\\$&')
}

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
 * 将图元 DOM 元素的视口矩形换算为节点局部设计矩形。
 * @param el 目标图元 DOM 元素
 * @param hostRect 节点宿主视口矩形
 * @param sx 横向缩放系数
 * @param sy 纵向缩放系数
 */
function toLocalRect(
  el: Element,
  hostRect: DOMRect,
  sx: number,
  sy: number,
): Twin2dLocalRect {
  const box = el.getBoundingClientRect()
  return {
    x: (box.left - hostRect.left) / sx,
    y: (box.top - hostRect.top) / sy,
    w: box.width / sx,
    h: box.height / sy,
  }
}

/**
 * 判断渲染后的图元 DOM 元素在当前预览态下是否可见。
 * @param el 图元 DOM 元素
 */
function isRenderedVisible(el: Element): boolean {
  if (el instanceof HTMLElement || el instanceof SVGElement) {
    if (el.style.display === 'none' || el.style.visibility === 'hidden') {
      return false
    }
    if (
      el.style.opacity !== '' &&
      Number.parseFloat(el.style.opacity) <= OPACITY_VISIBLE_EPS
    ) {
      return false
    }
  }
  if (
    typeof window === 'undefined' ||
    typeof window.getComputedStyle !== 'function'
  ) {
    return true
  }
  const style = window.getComputedStyle(el)
  if (style.display === 'none' || style.visibility === 'hidden') return false
  if (
    style.opacity !== '' &&
    Number.parseFloat(style.opacity) <= OPACITY_VISIBLE_EPS
  ) {
    return false
  }
  return true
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
  const el = host.querySelector(
    `[data-prim-id="${escapePrimSelectorId(primId)}"]`,
  )
  if (!(el instanceof Element)) return null
  const sx = hostRect.width / Math.max(1, size.w)
  const sy = hostRect.height / Math.max(1, size.h)
  return toLocalRect(el, hostRect, sx, sy)
}

/**
 * 查找指定图元的最近定位祖先 ID（用于绝对定位包含块换算）。
 * @param prims 图元树列表
 * @param targetId 目标图元 ID
 * @param nearestPositioned 当前遍历链路上最近的非流式祖先 ID
 */
function findPositionedAncestorId(
  prims: readonly Twin2dPrim[],
  targetId: string,
  nearestPositioned: string | null,
): string | null | undefined {
  for (const prim of prims) {
    if (prim.id === targetId) return nearestPositioned
    if (prim.kind === 'box') {
      const nextPositioned =
        prim.at.kind === 'flow' ? nearestPositioned : prim.id
      const found = findPositionedAncestorId(
        prim.children,
        targetId,
        nextPositioned,
      )
      if (found !== undefined) return found
    }
  }
  return undefined
}

/**
 * 量测指定图元在绝对定位时对应的包含块局部矩形；无定位祖先时回退到节点整框。
 * @param host 节点外框 DOM 元素
 * @param style 当前节点样式
 * @param primId 目标图元 id
 */
export function measureStudioContainingRect(
  host: HTMLElement | null,
  style: Twin2dNodeStyle,
  primId: string,
): Twin2dLocalRect {
  const positionedId = findPositionedAncestorId(style.prims, primId, null)
  if (positionedId !== null && positionedId !== undefined) {
    const rect = measureStudioPrimRect(host, style.size, positionedId)
    if (rect !== null && rect.w > 0 && rect.h > 0) return rect
  }
  return fallbackNodeRect(style.size)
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
 * 采集画布中所有已渲染且可见图元的局部矩形与层叠上下文元数据。
 * @param host 节点外框 DOM 元素
 * @param style 当前节点样式
 */
export function collectStudioPrimGeometries(
  host: HTMLElement | null,
  style: Twin2dNodeStyle,
): StudioPrimGeometry[] {
  if (host === null) return []
  const hostRect = host.getBoundingClientRect()
  if (hostRect.width <= 0 || hostRect.height <= 0) return []
  const sx = hostRect.width / Math.max(1, style.size.w)
  const sy = hostRect.height / Math.max(1, style.size.h)

  const elements = new Map<string, Element>()
  for (const el of host.querySelectorAll('[data-prim-id]')) {
    const id = el.getAttribute('data-prim-id')
    if (id !== null && id !== '') elements.set(id, el)
  }

  const out: StudioPrimGeometry[] = []

  /**
   * 递归遍历图元树并收集当前可见渲染项的几何与层叠路径。
   * @param list 当前层级的图元列表
   * @param parentId 父容器图元 ID
   * @param depth 当前树深度
   * @param parentStack 父级层叠路径
   * @param ancestors 祖先 ID 集合
   * @param ancestorPointerNone 祖先是否已关闭指针事件
   */
  const walk = (
    list: readonly Twin2dPrim[],
    parentId: string | null,
    depth: number,
    parentStack: readonly (readonly [number, number])[],
    ancestors: ReadonlySet<string>,
    ancestorPointerNone: boolean,
  ): void => {
    for (const [index, prim] of list.entries()) {
      const stackKey: readonly (readonly [number, number])[] = [
        ...parentStack,
        [prim.z, index] as const,
      ]
      const isPointerNone = ancestorPointerNone || prim.pointerEvents === 'none'
      const el = elements.get(prim.id)
      const visible = el !== undefined && isRenderedVisible(el)
      if (visible) {
        const rect = toLocalRect(el, hostRect, sx, sy)
        if (rect.w > 0 && rect.h > 0) {
          out.push({
            prim,
            parentId,
            rect,
            depth,
            stackKey,
            ancestorIds: ancestors,
            isPointerNone,
            label: studioPrimLabel(prim),
            summary: studioPrimSummary(prim),
          })
        }
      }
      if (prim.kind === 'box' && visible) {
        const nextAncestors = new Set(ancestors)
        nextAncestors.add(prim.id)
        walk(
          prim.children,
          prim.id,
          depth + 1,
          stackKey,
          nextAncestors,
          isPointerNone,
        )
      }
    }
  }

  walk(style.prims, null, 0, [], new Set<string>(), false)
  return out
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
