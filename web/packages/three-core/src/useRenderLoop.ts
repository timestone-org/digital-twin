/** @fileoverview 场景渲染循环调度与宿主视口尺寸同步。 */
import type * as THREE from 'three'
import { onActivated, onDeactivated, onBeforeUnmount } from 'vue'

import { createFrameClock } from './frameClock'
import {
  effectivePixelRatio,
  renderScene,
  resizeScene,
  type SceneCore,
} from './sceneCore'

/** 渲染循环初始化选项。 */
export interface RenderLoopOptions {
  core: () => SceneCore | null
  /** 宿主视口元素获取器。 */
  element: () => HTMLElement | null
  /** 叠加层子树获取器，未提供时渲染整个场景。 */
  overlayRoot?: () => THREE.Scene | null
  /**
   * 渲染前的每帧更新回调。
   * @param deltaS 距上一帧的秒数
   */
  onFrame: (deltaS: number) => void
}

/** 渲染循环控制接口。 */
export interface RenderLoop {
  /** 测量视口尺寸并启动渲染循环。 */
  start: () => void
  /** 手动同步一次视口尺寸。 */
  measure: () => void
}

/**
 * 创建并绑定场景渲染循环及尺寸监听。
 * @param options 场景核心、宿主元素与每帧回调配置
 */
export function useRenderLoop(options: RenderLoopOptions): RenderLoop {
  const clock = createFrameClock()
  let observer: ResizeObserver | null = null
  let frameHandle = 0
  let isStarted = false
  let isActive = true

  /** 按当前宿主尺寸与像素比调整渲染视口。 */
  function measure(): void {
    const core = options.core()
    const element = options.element()
    if (core === null || element === null) return
    resizeScene(
      core,
      element.clientWidth,
      element.clientHeight,
      effectivePixelRatio(element),
    )
  }

  /**
   * 驱动单帧更新、渲染并预约下一帧。
   * @param now 动画帧时间戳
   */
  function tick(now: number): void {
    if (!isActive) return
    const core = options.core()
    if (core === null) return
    options.onFrame(clock.tick(now))
    renderScene(core, options.overlayRoot?.() ?? null)
    frameHandle = requestAnimationFrame(tick)
  }

  /** 启动渲染循环与尺寸变更监听。 */
  function start(): void {
    isStarted = true
    if (!isActive) return
    const element = options.element()
    if (element === null) return
    stop()
    observer = new ResizeObserver(measure)
    observer.observe(element)
    if (typeof window !== 'undefined')
      window.addEventListener('resize', measure)
    measure()
    clock.reset()
    frameHandle = requestAnimationFrame(tick)
  }

  /** 停止渲染循环并清理尺寸监听。 */
  function stop(): void {
    if (frameHandle !== 0) cancelAnimationFrame(frameHandle)
    frameHandle = 0
    observer?.disconnect()
    observer = null
    if (typeof window !== 'undefined')
      window.removeEventListener('resize', measure)
  }

  onDeactivated(() => {
    isActive = false
    stop()
  })
  onActivated(() => {
    if (isActive) return
    isActive = true
    if (isStarted) start()
  })

  onBeforeUnmount(stop)

  return { start, measure }
}
