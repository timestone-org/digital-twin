/**
 * @fileoverview 画布视口：平移、缩放，以及屏幕↔画布两套坐标的换算。
 *
 * ⚠ 自绘画布的第一条自负责任：手势期间挂在 `window` 上的监听与视口的
 * `ResizeObserver` 卸载时必须摘掉，否则来回进出这一页会攒下几份
 * （ADR-0036 的后果一节）。
 */
import { onBeforeUnmount, reactive, readonly, ref } from 'vue'

/** 缩放上下限。再小看不清端口，再大一屏放不下两个节点。 */
const MIN_ZOOM = 0.25
const MAX_ZOOM = 2.5
/** 首次打开画布的最低可读倍率：节点较多时不缩成蚂蚁字，靠左对齐首个节点。 */
export const READABLE_FIT_ZOOM = 0.65
/** 滚轮一格的缩放步长。 */
const WHEEL_STEP = 0.0015
/** 适应视图时四周留的空白（画布像素）。 */
const FIT_PADDING = 48

/** 适应视图的可选约束。 */
export interface FitOptions {
  /** 最低缩放倍率下限；低于下限时靠左/靠顶对齐起始节点。 */
  minZoom?: number
}

/** 画布上的一个点。 */
export interface CanvasPoint {
  left: number
  top: number
}

/** 一个矩形，用来算「适应视图」。 */
export interface CanvasRect extends CanvasPoint {
  width: number
  height: number
}

/** 视口的平移与缩放。 */
export interface Viewport extends CanvasPoint {
  zoom: number
}

/**
 * 一块可平移可缩放的视口。
 *
 * @param host 视口那个 DOM 元素的引用，用来量真实尺寸与做坐标换算
 */
type Host = Readonly<{ value: HTMLElement | null }>

/** 把屏幕坐标换成画布坐标。 */
function toCanvasIn(
  host: Host,
  viewport: Viewport,
  clientLeft: number,
  clientTop: number,
): CanvasPoint {
  const box = host.value?.getBoundingClientRect()
  return {
    left: (clientLeft - (box?.left ?? 0) - viewport.left) / viewport.zoom,
    top: (clientTop - (box?.top ?? 0) - viewport.top) / viewport.zoom,
  }
}

/**
 * 换成新倍率，并把某个屏幕点钉在原处。
 *
 * ⚠ 必须以某个具体的点为锚：不钉锚点的话，用户放大时正在看的内容会整体滑走，
 * 手感像是画布在躲他。
 */
function zoomAround(
  host: Host,
  viewport: Viewport,
  at: { left: number; top: number },
  next: number,
): void {
  const before = toCanvasIn(host, viewport, at.left, at.top)
  viewport.zoom = clamp(next)
  const after = toCanvasIn(host, viewport, at.left, at.top)
  viewport.left += (after.left - before.left) * viewport.zoom
  viewport.top += (after.top - before.top) * viewport.zoom
}

function focusRect(
  viewport: Viewport,
  size: Readonly<{ width: number; height: number }>,
  rect: CanvasRect,
): void {
  if (size.width === 0 || size.height === 0) return
  viewport.left = size.width / 2 - (rect.left + rect.width / 2) * viewport.zoom
  viewport.top = size.height / 2 - (rect.top + rect.height / 2) * viewport.zoom
}

function centerOf(
  host: Host,
  size: Readonly<{ width: number; height: number }>,
): CanvasPoint {
  const box = host.value?.getBoundingClientRect()
  return {
    left: (box?.left ?? 0) + size.width / 2,
    top: (box?.top ?? 0) + size.height / 2,
  }
}

export function useCanvasViewport(host: Host) {
  const viewport = reactive<Viewport>({ left: 0, top: 0, zoom: 1 })
  const size = reactive({ width: 0, height: 0 })
  const observer = ref<ResizeObserver | null>(null)
  const toCanvas = (left: number, top: number): CanvasPoint =>
    toCanvasIn(host, viewport, left, top)
  const pan = (deltaLeft: number, deltaTop: number): void => {
    viewport.left += deltaLeft
    viewport.top += deltaTop
  }
  const zoomAt = (left: number, top: number, delta: number): void =>
    zoomAround(
      host,
      viewport,
      { left, top },
      viewport.zoom * (1 - delta * WHEEL_STEP),
    )
  const zoomTo = (next: number): void =>
    zoomAround(host, viewport, centerOf(host, size), next)
  const fit = (rects: readonly CanvasRect[], options?: FitOptions): void => {
    Object.assign(viewport, fitViewport(rects, size, options))
  }
  const focus = (rect: CanvasRect): void => focusRect(viewport, size, rect)
  const observe = (): void => {
    if (host.value !== null && observer.value === null)
      observer.value = watchSize(host.value, size)
  }
  onBeforeUnmount(() => {
    observer.value?.disconnect()
    observer.value = null
  })
  return {
    viewport,
    size: readonly(size),
    toCanvas,
    pan,
    zoomAt,
    zoomTo,
    fit,
    focus,
    observe,
  }
}

/** 把一组矩形整体放进视野时该有的平移与缩放。 */
function fitViewport(
  rects: readonly CanvasRect[],
  size: Readonly<{ width: number; height: number }>,
  options?: FitOptions,
): Viewport {
  if (rects.length === 0 || size.width === 0) {
    return { left: 0, top: 0, zoom: 1 }
  }
  const bounds = boundsOf(rects)
  const rawZoom = Math.min(
    (size.width - FIT_PADDING * 2) / Math.max(bounds.width, 1),
    (size.height - FIT_PADDING * 2) / Math.max(bounds.height, 1),
  )
  const zoom = clamp(Math.max(rawZoom, options?.minZoom ?? MIN_ZOOM))
  const fitsHorizontally = bounds.width * zoom <= size.width - FIT_PADDING * 2
  const fitsVertically = bounds.height * zoom <= size.height - FIT_PADDING * 2
  return {
    zoom,
    left: fitsHorizontally
      ? size.width / 2 - (bounds.left + bounds.width / 2) * zoom
      : FIT_PADDING - bounds.left * zoom,
    top: fitsVertically
      ? size.height / 2 - (bounds.top + bounds.height / 2) * zoom
      : FIT_PADDING - bounds.top * zoom,
  }
}

/** 盯着一个元素的尺寸，把它写进 `size`。 */
function watchSize(
  element: HTMLElement,
  size: { width: number; height: number },
): ResizeObserver {
  const watcher = new ResizeObserver(() => {
    size.width = element.clientWidth
    size.height = element.clientHeight
  })
  watcher.observe(element)
  size.width = element.clientWidth
  size.height = element.clientHeight
  return watcher
}

function clamp(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))
}

function boundsOf(rects: readonly CanvasRect[]): CanvasRect {
  const left = Math.min(...rects.map((item) => item.left))
  const top = Math.min(...rects.map((item) => item.top))
  const right = Math.max(...rects.map((item) => item.left + item.width))
  const bottom = Math.max(...rects.map((item) => item.top + item.height))
  return { left, top, width: right - left, height: bottom - top }
}
