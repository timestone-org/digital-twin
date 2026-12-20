/** @fileoverview 管理画布空白处的矩形框选交互并回调命中节点集合或清空选中。 */
import { onUnmounted, ref, type Ref } from 'vue'

import type { NodeBox } from '@dt/runtime'

const MARQUEE_START_PX = 4 // 判定为框选的最小起手位移像素

/** 框选交互配置选项。 */
export interface MarqueeOptions {
  /** 将指针位置换算为设计坐标，无法换算时返回 null。 */
  pointerDesign: (at: {
    clientX: number
    clientY: number
  }) => { x: number; y: number } | null
  /** 计算与指定矩形相交的节点 ID 列表。 */
  hitIds: (box: NodeBox) => string[]
  onMarquee: (ids: string[], additive: boolean) => void
  /** 单击空白区域时清空选中的回调。 */
  onClear: () => void
}

/** 画布框选状态与控制接口。 */
export interface CanvasMarquee {
  /** 当前框选矩形，未进行框选时为 null。 */
  box: Ref<NodeBox | null>
  start: (event: PointerEvent) => void
  stop: () => void
}

/** 单次框选拖拽的起手状态。 */
interface MarqueeSession {
  x: number
  y: number
  additive: boolean
  isActive: boolean
}

/** 框选交互运行时上下文。 */
interface MarqueeRuntime {
  options: MarqueeOptions
  box: Ref<NodeBox | null>
  session: MarqueeSession | null
  listeners: AbortController | null
}

/**
 * 中止当前框选会话并清理监听与选框状态。
 * @param runtime 框选运行时上下文
 */
function stopMarquee(runtime: MarqueeRuntime): void {
  runtime.listeners?.abort()
  runtime.listeners = null
  runtime.session = null
  runtime.box.value = null
}

/**
 * 根据指针移动更新当前框选矩形。
 * @param runtime 框选运行时上下文
 * @param event 指针移动事件
 */
function onMarqueeMove(runtime: MarqueeRuntime, event: PointerEvent): void {
  const current = runtime.session
  const at = runtime.options.pointerDesign(event)
  if (current === null || at === null) return
  const dx = at.x - current.x
  const dy = at.y - current.y
  const tiny =
    Math.abs(dx) < MARQUEE_START_PX && Math.abs(dy) < MARQUEE_START_PX
  if (!current.isActive && tiny) return
  current.isActive = true
  runtime.box.value = {
    x: Math.min(current.x, at.x),
    y: Math.min(current.y, at.y),
    w: Math.abs(dx),
    h: Math.abs(dy),
  }
}

/**
 * 结束框选会话并回调命中节点集合或清空选中。
 * @param runtime 框选运行时上下文
 * @param isCancelled 本次交互是否被取消
 */
function finishMarquee(runtime: MarqueeRuntime, isCancelled: boolean): void {
  const current = runtime.session
  const rect = runtime.box.value
  if (current === null || isCancelled) {
    stopMarquee(runtime)
    return
  }
  if (!current.isActive || rect === null) {
    if (!current.additive) runtime.options.onClear()
    stopMarquee(runtime)
    return
  }
  runtime.options.onMarquee(runtime.options.hitIds(rect), current.additive)
  stopMarquee(runtime)
}

/**
 * 启动一次新的框选会话并开始跟踪指针事件。
 * @param runtime 框选运行时上下文
 * @param event 指针按下事件
 */
function startMarquee(runtime: MarqueeRuntime, event: PointerEvent): void {
  const at = runtime.options.pointerDesign(event)
  if (at === null) return
  stopMarquee(runtime)
  runtime.session = {
    x: at.x,
    y: at.y,
    additive: event.shiftKey || event.ctrlKey || event.metaKey,
    isActive: false,
  }
  const controller = new AbortController()
  runtime.listeners = controller
  const { signal } = controller
  /**
   * 转发指针移动事件以更新框选矩形。
   * @param moved 指针移动事件
   */
  const move = (moved: PointerEvent): void => onMarqueeMove(runtime, moved)
  window.addEventListener('pointermove', move, { signal })
  window.addEventListener('pointerup', () => finishMarquee(runtime, false), {
    signal,
  })
  window.addEventListener('pointercancel', () => finishMarquee(runtime, true), {
    signal,
  })
}

/**
 * 创建画布空白处框选交互控制器并在卸载时自动清理。
 * @param options 框选交互配置选项
 */
export function useMarquee(options: MarqueeOptions): CanvasMarquee {
  const runtime: MarqueeRuntime = {
    options,
    box: ref<NodeBox | null>(null),
    session: null,
    listeners: null,
  }

  onUnmounted(() => stopMarquee(runtime))

  return {
    box: runtime.box,
    start: (event) => startMarquee(runtime, event),
    stop: () => stopMarquee(runtime),
  }
}
