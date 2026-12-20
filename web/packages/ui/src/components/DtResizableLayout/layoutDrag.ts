/** @fileoverview 布局分隔拖动的指针捕获和事件清理。 */
import { ref } from 'vue'
import { resizePair, type LayoutDirection } from './layoutSizes'

/** 拖动开始时记录的布局尺寸快照。 */
interface DragSnapshot {
  direction: LayoutDirection
  sizes: readonly number[]
  minimums: readonly number[]
  maximums?: readonly number[]
}

/**
 * 创建布局分隔条拖动控制器。
 * @param read 读取当前布局快照
 * @param apply 应用调整后的区块尺寸
 * @param commit 提交调整结果
 */
export function createLayoutDrag(
  read: () => DragSnapshot,
  apply: (sizes: number[]) => void,
  commit: () => void,
) {
  const isResizing = ref(false)
  let unbind: (() => void) | null = null
  /** 结束当前拖动并解除事件监听。 */
  function stop(): void {
    unbind?.()
    unbind = null
    isResizing.value = false
  }
  /**
   * 开始指定分隔条的拖动交互。
   * @param index 分隔条索引
   * @param event 指针按下事件
   */
  function start(index: number, event: PointerEvent): void {
    const snapshot = read()
    if (
      event.button !== 0 ||
      !event.isPrimary ||
      index < 0 ||
      index >= snapshot.sizes.length - 1
    )
      return
    event.preventDefault()
    event.stopPropagation()
    stop()
    /**
     * 读取指针在当前布局方向上的坐标。
     * @param next 指针事件
     */
    const coordinate = (next: PointerEvent): number =>
      snapshot.direction === 'horizontal' ? next.clientX : next.clientY
    const initial = coordinate(event)
    /**
     * 按指针位移更新相邻区块尺寸。
     * @param next 指针事件
     */
    const move = (next: PointerEvent): void =>
      apply(
        resizePair(
          snapshot.sizes,
          snapshot.minimums,
          index,
          (snapshot.sizes[index] ?? 0) + coordinate(next) - initial,
          snapshot.maximums,
        ),
      )
    /** 结束拖动并提交当前尺寸。 */
    const finish = (): void => {
      stop()
      commit()
    }
    const target =
      event.currentTarget instanceof HTMLElement ? event.currentTarget : null
    unbind = listenToPointer(target, event.pointerId, move, finish, stop)
    isResizing.value = true
  }
  return { isResizing, start, stop }
}

/**
 * 绑定单次拖动的指针与失焦事件。
 * @param target 触发拖动的分隔条元素
 * @param pointerId 当前指针标识
 * @param move 移动回调
 * @param finish 结束回调
 * @param cancel 取消回调
 */
function listenToPointer(
  target: HTMLElement | null,
  pointerId: number,
  move: (event: PointerEvent) => void,
  finish: () => void,
  cancel: () => void,
): () => void {
  const captured = capturePointer(target, pointerId)
  /**
   * 过滤并转发指针移动事件。
   * @param event 指针事件
   */
  const movePointer = (event: PointerEvent): void => {
    if (event.pointerId === pointerId) move(event)
  }
  /**
   * 过滤并转发指针结束事件。
   * @param event 指针事件
   */
  const finishPointer = (event: PointerEvent): void => {
    if (event.pointerId === pointerId) finish()
  }
  /**
   * 过滤并转发指针取消事件。
   * @param event 指针事件
   */
  const cancelPointer = (event: PointerEvent): void => {
    if (event.pointerId === pointerId) cancel()
  }
  window.addEventListener('pointermove', movePointer)
  window.addEventListener('pointerup', finishPointer)
  window.addEventListener('pointercancel', cancelPointer)
  window.addEventListener('blur', cancel)
  target?.addEventListener('lostpointercapture', cancelPointer)
  return () => {
    window.removeEventListener('pointermove', movePointer)
    window.removeEventListener('pointerup', finishPointer)
    window.removeEventListener('pointercancel', cancelPointer)
    window.removeEventListener('blur', cancel)
    target?.removeEventListener('lostpointercapture', cancelPointer)
    releasePointer(target, pointerId, captured)
  }
}

/**
 * 尝试为目标元素捕获指定指针。
 * @param target 目标元素
 * @param pointerId 指针标识
 */
function capturePointer(
  target: HTMLElement | null,
  pointerId: number,
): boolean {
  try {
    target?.setPointerCapture(pointerId)
    return target !== null && typeof target.setPointerCapture === 'function'
  } catch {
    return false
  }
}

/**
 * 释放目标元素上的指定指针捕获。
 * @param target 目标元素
 * @param pointerId 指针标识
 * @param captured 是否已捕获该指针
 */
function releasePointer(
  target: HTMLElement | null,
  pointerId: number,
  captured: boolean,
): void {
  try {
    if (captured) target?.releasePointerCapture(pointerId)
    // eslint-disable-next-line no-empty
  } catch {}
}
