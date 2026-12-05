/** @fileoverview 按当前视点挑选三维牌面，字段的绑定顺序仍以原始场景文档为准。 */
import {
  defaultCameraOf,
  type TwinConfig,
  type TwinPanel,
} from '@dt/twin-config'
import { computed, ref, type Ref } from 'vue'
import type { ScenePreviewTarget } from './useScenePreview'
import type { TwinSceneSelection } from './pickTargets'

export interface SceneToolsLayout {
  enabled: boolean
  bottom: boolean
  collapsed: boolean
  centered?: boolean
}

function currentCamera(config: TwinConfig, id: string): string {
  if (config.cameras.some((c) => c.id === id)) return id
  return defaultCameraOf(config.cameras)?.id ?? ''
}

/** 编辑指定牌时单独显示该牌；运行时使用选定视点与临时显隐。 */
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

/** 临时显隐与已选择视点只约束展示，不改文档及测点绑定。 */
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
