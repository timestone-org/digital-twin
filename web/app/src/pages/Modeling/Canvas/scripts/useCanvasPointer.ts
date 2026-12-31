/** @fileoverview 管理画布平移、节点拖拽、框选与连线指针手势。 */
import {
  onBeforeUnmount,
  onDeactivated,
  readonly,
  ref,
  shallowRef,
  watch,
} from 'vue'

import { useWorkspacePage } from '@/features/workspace/context'
import type { WireEnd } from './portHits'
import type { CanvasPoint } from './useCanvasViewport'

const DRAG_THRESHOLD = 3 // 区分点击与拖动的屏幕像素阈值

/** 当前进行中的画布指针手势。 */
export type Gesture =
  | { kind: 'idle' }
  | { kind: 'panning' }
  | { kind: 'dragging'; nodeIds: readonly string[]; from: CanvasPoint }
  | { kind: 'marquee'; from: CanvasPoint; to: CanvasPoint }
  | { kind: 'wiring'; from: WireEnd; to: CanvasPoint }

/** 画布指针手势各阶段的回调集合。 */
export interface PointerHandlers {
  onPan: (deltaLeft: number, deltaTop: number) => void
  onDragMove: (nodeIds: readonly string[], delta: CanvasPoint) => void
  onDragEnd: (nodeIds: readonly string[]) => void
  onMarquee: (from: CanvasPoint, to: CanvasPoint) => void
  onWire: (from: WireEnd, to: HTMLElement | null) => void
}

/**
 * 推进当前手势到新的画布位置并触发相应拖动回调。
 * @param current 当前手势状态
 * @param at 当前画布坐标
 * @param handlers 手势回调集合
 */
function advanced(
  current: Gesture,
  at: CanvasPoint,
  handlers: PointerHandlers,
): Gesture {
  if (current.kind === 'dragging') {
    handlers.onDragMove(current.nodeIds, {
      left: at.left - current.from.left,
      top: at.top - current.from.top,
    })
    return current
  }
  if (current.kind === 'marquee') return { ...current, to: at }
  if (current.kind === 'wiring') return { ...current, to: at }
  return current
}

/**
 * 在手势结束时触发对应的提交回调。
 * @param current 结束时的手势状态
 * @param hasMoved 本次手势是否超过拖动阈值
 * @param dropped 指针抬起时命中的元素
 * @param handlers 手势回调集合
 */
function commit(
  current: Gesture,
  hasMoved: boolean,
  dropped: HTMLElement | null,
  handlers: PointerHandlers,
): void {
  if (current.kind === 'dragging' && hasMoved) {
    handlers.onDragEnd(current.nodeIds)
    return
  }
  if (current.kind === 'marquee' && hasMoved) {
    handlers.onMarquee(current.from, current.to)
    return
  }
  if (current.kind === 'wiring') handlers.onWire(current.from, dropped)
}

/**
 * 管理画布指针手势的启动、推进、收尾与生命周期清理。
 * @param toCanvas 屏幕坐标转画布坐标函数
 * @param handlers 手势回调集合
 */
export function useCanvasPointer(
  toCanvas: (left: number, top: number) => CanvasPoint,
  handlers: PointerHandlers,
) {
  const page = useWorkspacePage()
  const gesture = shallowRef<Gesture>({ kind: 'idle' })
  const origin = ref<CanvasPoint>({ left: 0, top: 0 })
  const moved = ref(false)
  let isListening = false

  /** 解除全局指针与失焦事件监听。 */
  function detach(): void {
    if (!isListening) return
    isListening = false
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onCancel)
    window.removeEventListener('blur', onCancel)
  }

  /**
   * 启动新的手势并开始监听后续指针事件。
   * @param next 待启动的手势状态
   * @param event 触发手势的指针事件
   */
  function begin(next: Gesture, event: PointerEvent): void {
    detach()
    gesture.value = next
    origin.value = { left: event.clientX, top: event.clientY }
    moved.value = false
    isListening = true
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('blur', onCancel)
  }

  /**
   * 响应指针移动并更新当前手势或视口平移。
   * @param event 指针移动事件
   */
  function onMove(event: PointerEvent): void {
    const deltaLeft = event.clientX - origin.value.left
    const deltaTop = event.clientY - origin.value.top
    if (Math.hypot(deltaLeft, deltaTop) > DRAG_THRESHOLD) moved.value = true
    if (gesture.value.kind === 'panning') {
      handlers.onPan(deltaLeft, deltaTop)
      origin.value = { left: event.clientX, top: event.clientY }
      return
    }
    const at = toCanvas(event.clientX, event.clientY)
    gesture.value = advanced(gesture.value, at, handlers)
  }

  /**
   * 响应指针抬起并结束当前手势。
   * @param event 指针抬起事件
   */
  function onUp(event: PointerEvent): void {
    settle(event.target instanceof HTMLElement ? event.target : null)
  }

  /** 响应手势取消或窗口失焦并结束当前手势。 */
  function onCancel(): void {
    settle(null)
  }

  /**
   * 结束当前手势、解除监听并提交最终动作。
   * @param dropped 指针抬起时命中的元素
   */
  function settle(dropped: HTMLElement | null): void {
    if (gesture.value.kind === 'idle' && !isListening) return
    const current = gesture.value
    const hasMovedNow = moved.value
    gesture.value = { kind: 'idle' }
    detach()
    commit(current, hasMovedNow, dropped, handlers)
  }

  watch(
    () => page?.active.value,
    (active) => {
      if (active === false) settle(null)
    },
  )
  onDeactivated(() => settle(null))
  onBeforeUnmount(() => settle(null))

  return {
    gesture: readonly(gesture),
    hasMoved: readonly(moved),
    startPan: (event: PointerEvent) => begin({ kind: 'panning' }, event),
    startDrag: (event: PointerEvent, nodeIds: readonly string[]) =>
      begin(dragFrom(event, nodeIds, toCanvas), event),
    startMarquee: (event: PointerEvent) =>
      begin(marqueeFrom(event, toCanvas), event),
    startWiring: (event: PointerEvent, from: WireEnd) =>
      begin(wiringFrom(event, from, toCanvas), event),
  }
}

/** 屏幕坐标到画布坐标的换算函数。 */
type ToCanvas = (left: number, top: number) => CanvasPoint

/**
 * 构造节点拖拽手势的初始状态。
 * @param event 触发拖拽的指针事件
 * @param nodeIds 参与拖拽的节点标识列表
 * @param toCanvas 屏幕坐标转画布坐标函数
 */
function dragFrom(
  event: PointerEvent,
  nodeIds: readonly string[],
  toCanvas: ToCanvas,
): Gesture {
  return {
    kind: 'dragging',
    nodeIds,
    from: toCanvas(event.clientX, event.clientY),
  }
}

/**
 * 构造框选手势的初始状态。
 * @param event 触发框选的指针事件
 * @param toCanvas 屏幕坐标转画布坐标函数
 */
function marqueeFrom(event: PointerEvent, toCanvas: ToCanvas): Gesture {
  const at = toCanvas(event.clientX, event.clientY)
  return { kind: 'marquee', from: at, to: at }
}

/**
 * 构造连线手势的初始状态。
 * @param event 触发连线的指针事件
 * @param from 起始端口端点
 * @param toCanvas 屏幕坐标转画布坐标函数
 */
function wiringFrom(
  event: PointerEvent,
  from: WireEnd,
  toCanvas: ToCanvas,
): Gesture {
  return {
    kind: 'wiring',
    from,
    to: toCanvas(event.clientX, event.clientY),
  }
}
