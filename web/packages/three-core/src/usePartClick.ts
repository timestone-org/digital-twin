/** @fileoverview 视口指针事件到部件点击结果的转换及监听生命周期管理。 */
import type { TwinPart } from '@dt/twin-config'
import type * as THREE from 'three'
import { onBeforeUnmount, onMounted } from 'vue'

import { distanceContextOf } from './distanceContext'
import {
  ClickGesture,
  resolvePartClick,
  type PartClickParts,
} from './partPicking'
import type { SceneCore } from './sceneCore'

/** 部件点击监听的依赖与回调配置。 */
export interface PartClickDeps {
  /** 获取视口根元素。 */
  element: () => HTMLElement | null
  /** 获取场景核心实例。 */
  core: () => SceneCore | null
  /** 获取当前部件层信息。 */
  parts: () => PartClickParts | null
  /** 近距离点击命中部件回调。 */
  onNearClick: (part: TwinPart) => void
  /** 远距离点击命中部件回调。 */
  onFarClick: (part: TwinPart, box: THREE.Box3 | null) => void
  /** 可选的外部工具点击拦截器。 */
  intercept?: (event: PointerEvent) => boolean
}

/**
 * 绑定视口部件点击手势监听并在卸载时清理。
 * @param deps 视口、场景、部件数据及回调依赖
 */
export function usePartClick(deps: PartClickDeps): void {
  const gesture = new ClickGesture()

  /**
   * 判断指针事件是否直接落在场景画布上。
   * @param event 指针事件对象
   */
  function onCanvas(event: PointerEvent): boolean {
    const core = deps.core()
    return core !== null && event.target === core.renderer.domElement
  }

  /**
   * 记录按下手势起始状态。
   * @param event 指针按下事件
   */
  function onPointerDown(event: PointerEvent): void {
    if (!onCanvas(event)) return gesture.cancel()
    gesture.down(event)
  }

  /** 取消当前指针点击手势。 */
  function onPointerCancel(): void {
    gesture.cancel()
  }

  /**
   * 在指针抬起时判定并分发远近档部件点击结果。
   * @param event 指针抬起事件
   */
  function onPointerUp(event: PointerEvent): void {
    const element = deps.element()
    const core = deps.core()
    const parts = deps.parts()
    if (element === null || core === null || parts === null) return
    if (!onCanvas(event)) return gesture.cancel()
    if (!gesture.isClick(event)) return
    if (deps.intercept?.(event) === true) return

    const outcome = resolvePartClick({
      event,
      element,
      camera: core.camera,
      modelRoot: core.modelRoot,
      parts,
      context: distanceContextOf(core),
    })
    if (outcome.kind === 'far') deps.onFarClick(outcome.part, outcome.box)
    if (outcome.kind === 'near') deps.onNearClick(outcome.part)
  }

  onMounted(() => {
    const element = deps.element()
    if (element === null) return
    element.addEventListener('pointerdown', onPointerDown)
    element.addEventListener('pointerup', onPointerUp)
    element.addEventListener('pointercancel', onPointerCancel)
  })

  onBeforeUnmount(() => {
    const element = deps.element()
    if (element === null) return
    element.removeEventListener('pointerdown', onPointerDown)
    element.removeEventListener('pointerup', onPointerUp)
    element.removeEventListener('pointercancel', onPointerCancel)
  })
}
