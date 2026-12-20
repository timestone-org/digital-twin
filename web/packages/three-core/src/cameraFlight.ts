/** @fileoverview 相机平滑飞行控制器，负责视点切换与目标聚焦的过渡动画。 */
import { applyRoamEasing, interpTwinPose, type TwinPose } from '@dt/twin-config'
import type * as THREE from 'three'

import { applyCameraPose, frameBoxPose, type SceneCore } from './sceneCore'

export const CAMERA_FLIGHT_MS = 700 // 单次飞行动画时长（毫秒）

/** 相机飞行控制器接口。 */
export interface CameraFlight {
  /** 从当前机位飞行至目标位姿；偏好减少动态时直接落位。 */
  flyTo: (core: SceneCore, to: TwinPose, span: number) => void
  /** 飞行至能完整框住指定包围盒的机位。 */
  flyToBox: (core: SceneCore, box: THREE.Box3) => void
  /** 按帧间隔推进飞行进度。 */
  advance: (deltaMs: number) => void
  /** 取消当前飞行并停留在当前位置。 */
  cancel: () => void
  /** 当前是否处于飞行过程中。 */
  isFlying: () => boolean
}

/** 单次飞行的内部状态快照。 */
interface FlightState {
  core: SceneCore
  from: TwinPose
  to: TwinPose
  span: number
  elapsedMs: number
}

/** 判断系统是否偏好减少动态效果。 */
function prefersInstant(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/**
 * 读取场景内核当前的相机位姿。
 * @param core 场景内核
 */
export function cameraPoseOf(core: SceneCore): TwinPose {
  const eye = core.camera.position
  const target = core.controls.target
  return {
    position: [eye.x, eye.y, eye.z],
    target: [target.x, target.y, target.z],
    fov: core.camera.fov,
  }
}

/**
 * 将相机直接落位到目标位姿。
 * @param core 场景内核
 * @param pose 目标相机位姿
 * @param span 场景跨度参考值
 */
function land(core: SceneCore, pose: TwinPose, span: number): void {
  applyCameraPose(core, pose, span)
  core.controls.update()
}

/** 创建可复用的相机飞行控制器实例。 */
export function createCameraFlight(): CameraFlight {
  let state: FlightState | null = null

  /**
   * 发起从当前机位到目标位姿的飞行。
   * @param core 场景内核
   * @param to 目标位姿
   * @param span 场景跨度参考值
   */
  function flyTo(core: SceneCore, to: TwinPose, span: number): void {
    core.releaseAutoFrame()
    if (prefersInstant()) {
      state = null
      land(core, to, span)
      return
    }
    state = { core, from: cameraPoseOf(core), to, span, elapsedMs: 0 }
  }

  return {
    flyTo,

    flyToBox: (core, box) => {
      const framed = frameBoxPose(core.camera, box, {
        orbit: core.controls.autoRotate,
      })
      if (framed === null) return
      flyTo(core, framed.pose, framed.span)
    },

    advance: (deltaMs) => {
      if (state === null) return
      state.elapsedMs += deltaMs
      if (state.elapsedMs >= CAMERA_FLIGHT_MS) {
        land(state.core, state.to, state.span)
        state = null
        return
      }
      const progress = applyRoamEasing(state.elapsedMs / CAMERA_FLIGHT_MS)
      applyCameraPose(
        state.core,
        interpTwinPose(state.from, state.to, progress),
        state.span,
      )
    },

    cancel: () => {
      state = null
    },

    isFlying: () => state !== null,
  }
}
