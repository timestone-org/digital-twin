/** @fileoverview 管理画布视口的平移、缩放、适应视野与坐标换算。 */
import { onBeforeUnmount, reactive, readonly, ref } from 'vue'

const MIN_ZOOM = 0.25 // 最小缩放倍率
const MAX_ZOOM = 2.5 // 最大缩放倍率
export const READABLE_FIT_ZOOM = 0.65 // 适应视图的最低可读倍率
export const INITIAL_FIT_MAX_ZOOM = 1 // 首次进入画布适应视图的最大缩放倍率
const WHEEL_STEP = 0.0015 // 滚轮缩放步长系数
const FIT_PADDING = 48 // 适应视图四周留白像素

/** 适应视图的可选参数。 */
export interface FitOptions {
  minZoom?: number
  maxZoom?: number
  bottomInset?: number
}

/** 视口容器的像素宽高。 */
interface CanvasSize {
  width: number
  height: number
}

/** 最近一次自动适应视图的输入快照。 */
interface LastFitState {
  rects: readonly CanvasRect[]
  options: FitOptions | undefined
}

/** 画布坐标系中的二维点。 */
export interface CanvasPoint {
  left: number
  top: number
}

/** 画布坐标系中的矩形区域。 */
export interface CanvasRect extends CanvasPoint {
  width: number
  height: number
}

/** 视口平移与缩放状态。 */
export interface Viewport extends CanvasPoint {
  zoom: number
}

/** 视口宿主元素的只读引用。 */
type Host = Readonly<{ value: HTMLElement | null }>

/**
 * 将屏幕坐标换算为画布坐标。
 * @param host 视口宿主元素引用
 * @param viewport 当前视口状态
 * @param clientLeft 屏幕横坐标
 * @param clientTop 屏幕纵坐标
 */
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
 * 围绕指定屏幕锚点更新视口缩放倍率。
 * @param host 视口宿主元素引用
 * @param viewport 当前视口状态
 * @param at 屏幕缩放锚点坐标
 * @param next 目标缩放倍率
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

/**
 * 将指定画布矩形居中到视口中。
 * @param viewport 当前视口状态
 * @param size 视口容器尺寸
 * @param rect 需要聚焦的目标矩形
 */
function focusRect(
  viewport: Viewport,
  size: Readonly<{ width: number; height: number }>,
  rect: CanvasRect,
): void {
  if (size.width === 0 || size.height === 0) return
  viewport.left = size.width / 2 - (rect.left + rect.width / 2) * viewport.zoom
  viewport.top = size.height / 2 - (rect.top + rect.height / 2) * viewport.zoom
}

/**
 * 获取视口中心点对应的屏幕坐标。
 * @param host 视口宿主元素引用
 * @param size 视口容器尺寸
 */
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

/**
 * 提供画布视口平移、缩放、适应视图与尺寸观测能力。
 * @param host 视口宿主元素引用
 */
export function useCanvasViewport(host: Host) {
  const viewport = reactive<Viewport>({ left: 0, top: 0, zoom: 1 })
  const size = reactive<CanvasSize>({ width: 0, height: 0 })
  const observer = ref<ResizeObserver | null>(null)
  let hasManualViewport = false
  let lastFit: LastFitState | null = null
  /**
   * 将屏幕坐标换算为画布坐标。
   * @param left 屏幕横坐标
   * @param top 屏幕纵坐标
   */
  const toCanvas = (left: number, top: number): CanvasPoint =>
    toCanvasIn(host, viewport, left, top)
  /**
   * 按指定屏幕增量平移视口。
   * @param deltaLeft 横向平移像素
   * @param deltaTop 纵向平移像素
   */
  const pan = (deltaLeft: number, deltaTop: number): void => {
    hasManualViewport = true
    viewport.left += deltaLeft
    viewport.top += deltaTop
  }
  /**
   * 以指定屏幕点为中心响应滚轮缩放。
   * @param left 屏幕锚点横坐标
   * @param top 屏幕锚点纵坐标
   * @param delta 滚轮增量
   */
  const zoomAt = (left: number, top: number, delta: number): void => {
    hasManualViewport = true
    zoomAround(
      host,
      viewport,
      { left, top },
      viewport.zoom * (1 - delta * WHEEL_STEP),
    )
  }
  /**
   * 以视口中心为锚点缩放到指定倍率。
   * @param next 目标缩放倍率
   */
  const zoomTo = (next: number): void => {
    hasManualViewport = true
    zoomAround(host, viewport, centerOf(host, size), next)
  }
  /**
   * 调整视口以完整展示给定矩形集合。
   * @param rects 目标矩形集合
   * @param options 适应视图约束选项
   */
  const fit = (rects: readonly CanvasRect[], options?: FitOptions): void => {
    hasManualViewport = false
    lastFit =
      rects.length > 0
        ? {
            rects: [...rects],
            options: options ? { ...options } : undefined,
          }
        : null
    Object.assign(viewport, fitViewport(rects, size, options))
  }
  /**
   * 将指定矩形居中聚焦到视口内。
   * @param rect 目标矩形
   */
  const focus = (rect: CanvasRect): void => {
    hasManualViewport = true
    focusRect(viewport, size, rect)
  }
  /**
   * 在宿主视口尺寸变化时自动重适配视图或按视口中心补偿手动平移位置。
   * @param prev 变更前的容器尺寸
   * @param next 变更后的容器尺寸
   */
  const handleResize = (prev: CanvasSize, next: CanvasSize): void => {
    if (next.width === 0 || next.height === 0) return
    if (prev.width === next.width && prev.height === next.height) return
    if (!hasManualViewport && lastFit !== null) {
      Object.assign(viewport, fitViewport(lastFit.rects, next, lastFit.options))
      return
    }
    if (hasManualViewport && prev.width > 0 && prev.height > 0) {
      viewport.left += (next.width - prev.width) / 2
      viewport.top += (next.height - prev.height) / 2
    }
  }
  /** 启动宿主容器尺寸观测。 */
  const observe = (): void => {
    if (host.value !== null && observer.value === null)
      observer.value = watchSize(host.value, size, handleResize)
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

/**
 * 计算将给定矩形集合纳入视口所需的平移与缩放状态。
 * @param rects 目标矩形集合
 * @param size 视口容器尺寸
 * @param options 适应视图约束选项
 */
function fitViewport(
  rects: readonly CanvasRect[],
  size: Readonly<CanvasSize>,
  options?: FitOptions,
): Viewport {
  if (rects.length === 0 || size.width === 0) {
    return { left: 0, top: 0, zoom: 1 }
  }
  const bounds = boundsOf(rects)
  const bottomPadding = FIT_PADDING + Math.max(0, options?.bottomInset ?? 0)
  const availableWidth = Math.max(size.width - FIT_PADDING * 2, 1)
  const availableHeight = Math.max(size.height - FIT_PADDING - bottomPadding, 1)
  const rawZoom = Math.min(
    availableWidth / Math.max(bounds.width, 1),
    availableHeight / Math.max(bounds.height, 1),
  )
  const maxZoom = clamp(options?.maxZoom ?? MAX_ZOOM)
  const minZoom = Math.min(maxZoom, clamp(options?.minZoom ?? MIN_ZOOM))
  const zoom = clamp(Math.min(maxZoom, Math.max(rawZoom, minZoom)))
  const fitsHorizontally = bounds.width * zoom <= availableWidth
  const fitsVertically = bounds.height * zoom <= availableHeight
  const centerY = FIT_PADDING + availableHeight / 2
  return {
    zoom,
    left: fitsHorizontally
      ? size.width / 2 - (bounds.left + bounds.width / 2) * zoom
      : FIT_PADDING - bounds.left * zoom,
    top: fitsVertically
      ? centerY - (bounds.top + bounds.height / 2) * zoom
      : FIT_PADDING - bounds.top * zoom,
  }
}

/**
 * 监听元素尺寸变化并同步写入尺寸对象。
 * @param element 被观测的宿主元素
 * @param size 接收宽高值的尺寸对象
 * @param onResize 尺寸变化时的回调
 */
function watchSize(
  element: HTMLElement,
  size: CanvasSize,
  onResize: (prev: CanvasSize, next: CanvasSize) => void,
): ResizeObserver {
  const watcher = new ResizeObserver(() => {
    const prev = { width: size.width, height: size.height }
    const next = { width: element.clientWidth, height: element.clientHeight }
    size.width = next.width
    size.height = next.height
    onResize(prev, next)
  })
  watcher.observe(element)
  size.width = element.clientWidth
  size.height = element.clientHeight
  return watcher
}

/**
 * 将缩放倍率限制在允许的上下限范围内。
 * @param zoom 原始缩放倍率
 */
function clamp(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))
}

/**
 * 计算矩形集合的外接边界矩形。
 * @param rects 目标矩形集合
 */
function boundsOf(rects: readonly CanvasRect[]): CanvasRect {
  const left = Math.min(...rects.map((item) => item.left))
  const top = Math.min(...rects.map((item) => item.top))
  const right = Math.max(...rects.map((item) => item.left + item.width))
  const bottom = Math.max(...rects.map((item) => item.top + item.height))
  return { left, top, width: right - left, height: bottom - top }
}
