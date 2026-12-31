/** @fileoverview 配置预览状态管理，支持节点隔离与临时取景聚焦。 */
import type { TwinConfig, TwinFocusView } from '@dt/twin-config'
import type { Object3D } from 'three'
import type { NodeIndex } from './nodeIndex'
import type { TwinSceneSelection } from './pickTargets'
import { previewTargetBox } from './previewActions'
import { PreviewIsolation } from './previewIsolation'
import type { SceneCore } from './sceneCore'
import type { SceneCamera } from './useSceneCamera'

/** 场景预览目标及上下文描述。 */
export interface ScenePreviewTarget {
  target: TwinSceneSelection | null
  context: string
}

/** 场景预览控制器依赖选项。 */
interface ScenePreviewOptions {
  core: () => SceneCore | null
  config: () => TwinConfig
  root: () => Object3D | null
  index: () => NodeIndex
  nodes: () => readonly string[] | undefined
  target: () => TwinSceneSelection | null | undefined
  span: () => number
  camera: SceneCamera
}

/**
 * 管理配置预览的节点隔离与临时取景状态。
 * @param options 场景核心、模型、配置与相机依赖
 */
export function useScenePreview(options: ScenePreviewOptions) {
  const isolation = new PreviewIsolation()
  let previewKey = ''
  const target = targetPreviewOf(options)

  /** 清除预览隔离状态并重置目标聚焦键。 */
  function clear(): void {
    isolation.restore()
    previewKey = ''
    target.clear()
  }

  /** 应用当前预览节点隔离并在目标变化时重新取景。 */
  function applyNodes(): void {
    const root = options.root()
    const core = options.core()
    if (root === null || core === null) return
    const names = options.nodes()
    if (names === undefined) {
      if (previewKey !== '') options.camera.applyInitial(root)
      previewKey = ''
      return
    }
    const box = isolation.apply(root, options.index(), names)
    const key = JSON.stringify(names)
    if (key !== previewKey && box !== null)
      options.camera.flight.flyToBox(core, box)
    previewKey = key
  }

  /**
   * 重置预览状态并按当前隔离目标和视点重新取景。
   * @param view 可选的目标取景快照
   */
  function reset(view: TwinFocusView | null | undefined): void {
    options.camera.flight.cancel()
    clear()
    const root = options.root()
    if (root === null) return
    options.camera.applyInitial(root)
    applyNodes()
    target.apply()
    options.camera.applyView(view)
  }

  return {
    clear,
    applyNodes,
    applyTarget: target.apply,
    reset,
    restore: () => isolation.restore(),
  }
}

/**
 * 创建覆盖层对象预览聚焦控制器。
 * @param options 场景预览依赖选项
 */
function targetPreviewOf(options: ScenePreviewOptions) {
  let key = ''
  return {
    clear: () => {
      key = ''
    },
    apply: () => {
      const core = options.core()
      if (core === null || options.root() === null) return
      const target = options.target()
      const box = previewTargetBox(options.config(), target, options.span())
      if (box === null) {
        key = ''
        return
      }
      const next = JSON.stringify([
        target,
        box.min.toArray(),
        box.max.toArray(),
      ])
      if (key !== next) options.camera.flight.flyToBox(core, box)
      key = next
    },
  }
}
