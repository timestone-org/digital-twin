/** @fileoverview 浮层展开期间的视口变更跟踪与外部点击监听控制。 */
import { onBeforeUnmount, onDeactivated } from 'vue'

const NESTED_OVERLAY_SELECTOR = '[data-dt-nested-overlay]' // 嵌套浮层根节点选择器

/** 浮层跟踪控制器。 */
export interface OverlayTracking {
  /** 开始监听并指定视为浮层内部的元素读取函数。 */
  start: (insides: () => readonly (HTMLElement | null)[]) => void
  stop: () => void
}

/** 浮层跟踪配置项。 */
export interface OverlayTrackingOptions {
  reposition: () => void
  onOutside: () => void
}

/**
 * 判断目标节点是否位于嵌套浮层内。
 * @param target 事件目标节点
 */
function isInNestedOverlay(target: Node): boolean {
  return (
    target instanceof Element &&
    target.closest(NESTED_OVERLAY_SELECTOR) !== null
  )
}

/**
 * 创建浮层展开期间的滚动、缩放与外部点击跟踪器，并在组件卸载或失活时清理监听。
 * @param options 重定位与外部点击回调
 */
export function useOverlayTracking(
  options: OverlayTrackingOptions,
): OverlayTracking {
  /** 获取当前视为浮层内部的元素列表。 */
  let insides: () => readonly (HTMLElement | null)[] = () => []

  /**
   * 判定指针按下位置是否落在浮层外部并触发外部点击回调。
   * @param event 指针按下事件
   */
  function onPointerDown(event: PointerEvent): void {
    const target = event.target
    if (!(target instanceof Node)) return
    const hit = insides().some((node) => node?.contains(target) === true)
    if (hit || isInNestedOverlay(target)) return
    options.onOutside()
  }

  /**
   * 开始跟踪视口变更与外部点击。
   * @param next 返回浮层内部元素的读取函数
   */
  function start(next: () => readonly (HTMLElement | null)[]): void {
    insides = next
    window.addEventListener('scroll', options.reposition, true)
    window.addEventListener('resize', options.reposition)
    document.addEventListener('pointerdown', onPointerDown)
  }

  /** 停止跟踪并移除相关事件监听。 */
  function stop(): void {
    window.removeEventListener('scroll', options.reposition, true)
    window.removeEventListener('resize', options.reposition)
    document.removeEventListener('pointerdown', onPointerDown)
  }

  onBeforeUnmount(stop)
  onDeactivated(stop)

  return { start, stop }
}
