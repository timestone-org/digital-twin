/** @fileoverview 画布用户缩放倍率的纯计算工具，支持档位步进、滚轮连续缩放、百分比显示与锚点滚动修正。 */

/** 画布缩放倍率，null 表示跟随适应窗口。 */
export type CanvasZoom = number | null

export const ZOOM_PRESETS: readonly number[] = [0.25, 0.5, 0.75, 1, 1.5, 2, 3] // 预设缩放档位

export const MIN_ZOOM = 0.1 // 最小缩放倍率
export const MAX_ZOOM = 4 // 最大缩放倍率

const EPS = 1e-4 // 档位比较浮点容差

/**
 * 将缩放倍率钳制在有效范围内，无效值回退为 1。
 * @param zoom 原始缩放倍率
 */
export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0) return 1
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom))
}

/**
 * 按预设档位向上或向下步进缩放倍率。
 * @param current 当前缩放倍率
 * @param direction 步进方向，1 为放大、-1 为缩小
 */
export function stepZoom(current: number, direction: 1 | -1): number {
  const zoom = clampZoom(current)
  if (direction === 1) {
    const up = ZOOM_PRESETS.find((preset) => preset > zoom + EPS)
    return clampZoom(up ?? MAX_ZOOM)
  }
  const down = [...ZOOM_PRESETS].reverse().find((preset) => preset < zoom - EPS)
  return clampZoom(down ?? MIN_ZOOM)
}

/**
 * 根据滚轮增量计算连续缩放后的新倍率。
 * @param current 当前缩放倍率
 * @param deltaY 滚轮垂直滚动量
 */
export function wheelZoom(current: number, deltaY: number): number {
  const zoom = clampZoom(current)
  if (!Number.isFinite(deltaY) || deltaY === 0) return zoom
  return clampZoom(zoom * Math.exp(-deltaY / 400))
}

/**
 * 将缩放倍率格式化为取整后的百分比文本。
 * @param scale 当前缩放倍率
 */
export function zoomPercent(scale: number): string {
  const value = Number.isFinite(scale) && scale > 0 ? scale : 1
  return `${Math.round(value * 100)}%`
}

/**
 * 计算以指定设计坐标为锚点缩放后的新滚动位置。
 * @param scrollNow 缩放后尚未修正时的滚动位置
 * @param stageStart 缩放后舞台原点的视口坐标
 * @param designPos 锚点在设计坐标系中的位置
 * @param scale 生效缩放倍率
 * @param clientPos 锚点在视口中的坐标
 */
export function anchorScroll(
  scrollNow: number,
  stageStart: number,
  designPos: number,
  scale: number,
  clientPos: number,
): number {
  return Math.max(0, scrollNow + (stageStart + designPos * scale - clientPos))
}
