/** @fileoverview 信息牌视图筛选与控制状态组合式函数，按视点和预览目标约束展示。 */
import {
  defaultCameraOf,
  type TwinConfig,
  type TwinPanel,
} from '@dt/twin-config'
import { computed, ref, type Ref } from 'vue'
import type { ScenePreviewTarget } from './useScenePreview'
import type { TwinSceneSelection } from './pickTargets'

/** 场景工具栏布局选项。 */
export interface SceneToolsLayout {
  enabled: boolean
  bottom: boolean
  collapsed: boolean
  centered?: boolean
}

/**
 * 解析当前生效的视点 ID。
 * @param config 场景配置
 * @param id 请求的视点 ID
 */
function currentCamera(config: TwinConfig, id: string): string {
  if (config.cameras.some((c) => c.id === id)) return id
  return defaultCameraOf(config.cameras)?.id ?? ''
}

/**
 * 按当前视点、预览目标与显隐开关筛选需要展示的信息牌。
 * @param config 场景配置
 * @param id 当前视点 ID
 * @param target 当前预览目标
 * @param shown 是否显示信息牌
 */
export function panelsForView(
  config: TwinConfig,
  id: string,
  target: TwinSceneSelection | null | undefined,
  shown: boolean,
): TwinPanel[] {
  if (!shown) return []
  if (target?.kind === 'panels')
    return config.panels.filter((p) => p.id === target.id)
  if (!config.panels.some((p) => p.cameraIds?.length)) return config.panels
  const camera =
    target?.kind === 'cameras' ? target.id : currentCamera(config, id)
  return config.panels.filter(
    (p) => !p.cameraIds?.length || p.cameraIds.includes(camera),
  )
}

/**
 * 计算场景工具栏布局与当前可见信息牌列表。
 * @param props 场景配置、工具栏选项与预览目标
 * @param activeId 当前激活视点 ID
 */
export function useSceneControlState(
  props: {
    showSceneTools?: boolean | SceneToolsLayout | undefined
    config: TwinConfig
    preview?: ScenePreviewTarget | undefined
  },
  activeId: Ref<string>,
) {
  const toolsLayout = computed(() =>
    typeof props.showSceneTools === 'object'
      ? props.showSceneTools
      : {
          enabled: props.showSceneTools === true,
          collapsed: false,
          bottom: false,
        },
  )
  const panelsShown = ref(true)
  const activePanels = computed(() =>
    panelsForView(
      props.config,
      activeId.value,
      props.preview?.target,
      panelsShown.value || !toolsLayout.value.bottom,
    ),
  )
  return { toolsLayout, panelsShown, activePanels }
}
