/**
 * @fileoverview 模型方案工作台的 v2 交互扩展控制（外壳透视、工况预设、相机视角采集与预览）。
 */
import type { EffectPluginPreset } from '@dt/contracts'
import { computed, type Ref } from 'vue'

import type {
  DraftCameraPreset,
  DraftScenarioPreset,
  DraftSchemeExtras,
} from './modelEffectComposer'

/** 舞台相机快照读取与预设应用接口。 */
export interface ExtrasStageAccessor {
  getCameraSnapshot?: () => {
    position: [number, number, number]
    target: [number, number, number]
    fov: number
  } | null
  applyCameraPreset?: (preset: {
    position: readonly [number, number, number]
    target: readonly [number, number, number]
    fov: number
  }) => void
}

/**
 * 创建模型方案工作台的交互扩展更新、工况应用与推荐视角操作。
 * @param deps 扩展状态、模拟变量与舞台访问依赖
 */
export function createModelWorkspaceExtras(deps: {
  extras: Ref<DraftSchemeExtras>
  simVars: Ref<Record<string, number>>
  getStage: () => ExtrasStageAccessor | null
  onXrayChange: () => void
}) {
  /**
   * 更新方案交互扩展并在外壳透视变化时通知舞台刷新。
   * @param next 新的扩展配置
   */
  function updateExtras(next: DraftSchemeExtras): void {
    const xrayChanged =
      JSON.stringify(next.xray) !== JSON.stringify(deps.extras.value.xray)
    deps.extras.value = next
    if (xrayChanged) deps.onXrayChange()
  }

  /**
   * 将工况预设或插件预设的变量值合入模拟变量。
   * @param preset 待应用的预设项
   */
  function applyScenarioPreset(
    preset: DraftScenarioPreset | EffectPluginPreset,
  ): void {
    const vars =
      'presetValues' in preset
        ? preset.presetValues
        : (preset.variableValues ?? {})
    deps.simVars.value = { ...deps.simVars.value, ...vars }
  }

  /** 采集当前舞台相机姿态并追加为推荐视角预设。 */
  function captureCameraPreset(): void {
    const snap = deps.getStage()?.getCameraSnapshot?.()
    if (snap == null) return
    const index = deps.extras.value.cameraPresets.length + 1
    const used = new Set(deps.extras.value.cameraPresets.map((c) => c.key))
    let key = `view_${index}`
    let n = index
    while (used.has(key)) {
      n += 1
      key = `view_${n}`
    }
    const preset: DraftCameraPreset = {
      key,
      label: `推荐视角 ${index}`,
      position: snap.position,
      target: snap.target,
      fov: snap.fov,
    }
    deps.extras.value = {
      ...deps.extras.value,
      cameraPresets: [...deps.extras.value.cameraPresets, preset],
    }
  }

  /**
   * 将舞台视角切换至指定推荐视角预设。
   * @param preset 目标相机视角预设
   */
  function previewCameraPreset(preset: DraftCameraPreset): void {
    deps.getStage()?.applyCameraPreset?.(preset)
  }

  const simPresets = computed<readonly EffectPluginPreset[]>(() =>
    deps.extras.value.scenarios.map((item) => ({
      key: item.key,
      label: item.label,
      description: item.description,
      config: {},
      variableValues: { ...item.presetValues },
    })),
  )

  return {
    simPresets,
    updateExtras,
    applyScenarioPreset,
    captureCameraPreset,
    previewCameraPreset,
  }
}
