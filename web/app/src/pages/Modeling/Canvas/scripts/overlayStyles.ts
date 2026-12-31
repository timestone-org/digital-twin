/** @fileoverview 计算画布叠加层（框选框、对齐参考线、落件预览框）的屏幕定位样式。 */
import { CARD_SIZE } from './nodeCardSize'
import type { GuideLine } from './nodeLayout'
import type { CanvasPoint, Viewport } from './useCanvasViewport'

/** 内联样式键值对。 */
type Style = Record<string, string>

/**
 * 将画布坐标换算为视口内的屏幕像素坐标。
 * @param viewport 当前画布视口状态
 * @param value 画布坐标值
 * @param axis 坐标轴方向
 */
function onScreen(viewport: Viewport, value: number, axis: 'x' | 'y'): number {
  return value * viewport.zoom + (axis === 'x' ? viewport.left : viewport.top)
}

/**
 * 计算框选框的定位与尺寸样式。
 * @param viewport 当前画布视口状态
 * @param from 框选起点画布坐标
 * @param to 框选终点画布坐标
 */
export function marqueeStyleOf(
  viewport: Viewport,
  from: CanvasPoint,
  to: CanvasPoint,
): Style {
  const left = Math.min(from.left, to.left)
  const top = Math.min(from.top, to.top)
  return {
    left: `${onScreen(viewport, left, 'x')}px`,
    top: `${onScreen(viewport, top, 'y')}px`,
    width: `${Math.abs(to.left - from.left) * viewport.zoom}px`,
    height: `${Math.abs(to.top - from.top) * viewport.zoom}px`,
  }
}

/**
 * 计算对齐参考线的屏幕定位样式列表。
 * @param viewport 当前画布视口状态
 * @param guides 参考线定义列表
 */
export function guideStylesOf(
  viewport: Viewport,
  guides: readonly GuideLine[],
): { key: string; isVertical: boolean; style: Style }[] {
  return guides.map((line) => ({
    key: `${line.axis}-${line.at}`,
    isVertical: line.axis === 'x',
    style:
      line.axis === 'x'
        ? { left: `${onScreen(viewport, line.at, 'x')}px` }
        : { top: `${onScreen(viewport, line.at, 'y')}px` },
  }))
}

/**
 * 计算拖拽落件预览框的定位与尺寸样式。
 * @param viewport 当前画布视口状态
 * @param at 预览中心点画布坐标
 * @param size 卡片尺寸
 */
export function ghostStyleOf(
  viewport: Viewport,
  at: CanvasPoint,
  size = CARD_SIZE,
): Style {
  return {
    left: `${onScreen(viewport, at.left - size.width / 2, 'x')}px`,
    top: `${onScreen(viewport, at.top - size.height / 2, 'y')}px`,
    width: `${size.width * viewport.zoom}px`,
    height: `${size.height * viewport.zoom}px`,
  }
}
