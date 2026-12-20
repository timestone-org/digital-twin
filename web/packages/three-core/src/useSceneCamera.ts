/** @fileoverview 场景相机初始取景、视点切换与飞行控制封装。 */
import type { TwinCamera, TwinConfig, TwinFocusView } from '@dt/twin-config'
import { defaultCameraOf } from '@dt/twin-config'
import type { Object3D } from 'three'

import { createCameraFlight, type CameraFlight } from './cameraFlight'
import { applyCameraPose, frameObject, type SceneCore } from './sceneCore'

/** 场景相机控制器初始化选项。 */
export interface SceneCameraOptions {
  core: () => SceneCore | null
  config: () => TwinConfig
  /** 模型包围盒对角线长度。 */
  span: () => number
}

/** 场景相机动作与飞行状态接口。 */
export interface SceneCamera {
  /** 应用模型装载后的初始取景。 */
  applyInitial: (root: Object3D) => void
  /** 飞往指定取景快照。 */
  applyView: (view: TwinFocusView | null | undefined) => void
  /** 飞往指定预设视点。 */
  applyCamera: (camera: TwinCamera) => void
  /** 场景共享相机飞行控制器。 */
  flight: CameraFlight
}

/**
 * 创建场景相机控制封装。
 * @param options 场景核心、配置与包围尺寸依赖
 */
export function useSceneCamera(options: SceneCameraOptions): SceneCamera {
  const flight = createCameraFlight()
  return {
    flight,

    applyCamera: (camera) => {
      const core = options.core()
      if (core === null) return
      flight.flyTo(core, camera, options.span())
    },

    applyInitial: (root) => {
      const core = options.core()
      if (core === null) return
      const config = options.config()
      const camera = defaultCameraOf(config.cameras)
      if (camera === null)
        return frameObject(core, root, config.model.autoRotate)
      applyCameraPose(core, camera, options.span())
      core.controls.update()
    },

    applyView: (view) => {
      const core = options.core()
      if (core === null || view === null || view === undefined) return
      flight.flyTo(core, view, options.span())
    },
  }
}
