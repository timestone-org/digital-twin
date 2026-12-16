<script setup lang="ts">
/**
 * @fileoverview 素材库特效插件实时 3D 试演舞台：支持默认几何舞台或挂载任意真实三维模型，实时热更新插件配置与变量。
 */
import type { EffectPluginPreviewSpec } from '@dt/contracts'
import {
  SinglePluginPreviewHost,
  WEBGL_UNAVAILABLE_MESSAGE,
  buildPreviewStageModel,
  computeAutoCoordTransform,
  createSceneCore,
  createWebGLRenderer,
  disposeScene,
  disposeSceneGraph,
  frameObject,
  inspectModelStructure,
  loadTwinModel,
  useRenderLoop,
  type EffectPluginDiagnostic,
  type EffectPluginInstanceSpec,
  type ModelStructureSnapshot,
  type SceneCore,
  type StageCoordTransform,
  type TwinModelAsset,
} from '@dt/three-core'
import { DtButton, DtNotice, DtSpinner, DtTag } from '@dt/ui'
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'

import { useAuthStore } from '@/stores/auth'

type StageRoot = TwinModelAsset['root']

const props = defineProps<{
  spec: EffectPluginInstanceSpec | null
  previewSpec?: EffectPluginPreviewSpec | undefined
  /** 为空时渲染默认演示舞台几何体；非空时加载真实三维模型原件。 */
  modelUrl?: string | undefined
  config: Readonly<Record<string, unknown>>
  variables: Readonly<Record<string, number>>
}>()

const emit = defineEmits<{
  structure: [snapshot: ModelStructureSnapshot]
  diagnostic: [diag: EffectPluginDiagnostic]
  coordTransform: [transform: StageCoordTransform | null]
}>()

const auth = useAuthStore()
const containerEl = ref<HTMLElement | null>(null)
const core = shallowRef<SceneCore | null>(null)
const stageModel = shallowRef<StageRoot | null>(null)
const loadingModel = ref(false)
const modelError = ref('')
const diagnostic = ref<EffectPluginDiagnostic | null>(null)
const activeCoordTransform = shallowRef<StageCoordTransform | null>(null)

let modelAbort: AbortController | null = null
let mountedSpecKey = ''
let configTimer: ReturnType<typeof setTimeout> | null = null

const previewHost = new SinglePluginPreviewHost((diag) => {
  diagnostic.value = diag
  emit('diagnostic', diag)
})

const loop = useRenderLoop({
  core: () => core.value,
  element: () => containerEl.value,
  onFrame: (deltaS) => {
    if (deltaS > 0) previewHost.update(deltaS)
  },
})

function releaseStage(): void {
  previewHost.clear()
  mountedSpecKey = ''
  const cur = stageModel.value
  if (cur === null) return
  cur.removeFromParent()
  disposeSceneGraph(cur)
  stageModel.value = null
}

function applyPreviewCamera(scene: SceneCore, root: StageRoot): void {
  const cam = props.previewSpec?.camera
  if ((props.modelUrl?.trim() ?? '') === '' && cam !== undefined) {
    scene.camera.position.set(cam.position[0], cam.position[1], cam.position[2])
    scene.controls.target.set(cam.target[0], cam.target[1], cam.target[2])
    scene.controls.update()
    return
  }
  frameObject(scene, root)
}

function resetCamera(): void {
  const scene = core.value
  const root = stageModel.value
  if (scene !== null && root !== null) applyPreviewCamera(scene, root)
}

async function mountPluginOnStage(): Promise<void> {
  const root = stageModel.value
  const spec = props.spec
  if (root === null || spec === null) {
    previewHost.clear()
    mountedSpecKey = ''
    return
  }
  const key = `${spec.pluginId}:${spec.pluginVersion}:${spec.baseUrl ?? ''}`
  mountedSpecKey = key
  const headers =
    spec.baseUrl !== undefined && auth.accessToken !== null
      ? { Authorization: `Bearer ${auth.accessToken}` }
      : undefined
  const activeSpec: EffectPluginInstanceSpec = {
    ...spec,
    config: props.config,
  }
  await previewHost.mount(
    root,
    activeSpec,
    props.variables,
    headers,
    activeCoordTransform.value ?? undefined,
  )
}

async function resolveStageRoot(
  signal: AbortSignal,
): Promise<StageRoot | null> {
  const url = props.modelUrl?.trim() ?? ''
  if (url === '') {
    return buildPreviewStageModel(
      props.previewSpec?.stageGeometry ?? 'box',
      props.previewSpec?.stageSize ?? [2.4, 2.0, 2.0],
    )
  }
  const loaded = await loadTwinModel(url, { signal })
  return signal.aborted ? null : loaded.root
}

async function loadStageModel(): Promise<void> {
  const scene = core.value
  if (scene === null) return
  modelAbort?.abort()
  const controller = new AbortController()
  modelAbort = controller
  loadingModel.value = true
  modelError.value = ''
  try {
    const nextRoot = await resolveStageRoot(controller.signal)
    if (nextRoot === null) return
    releaseStage()
    stageModel.value = nextRoot
    scene.modelRoot.add(nextRoot)
    applyPreviewCamera(scene, nextRoot)
    const nextTransform =
      (props.modelUrl?.trim() ?? '') !== ''
        ? computeAutoCoordTransform(nextRoot)
        : null
    activeCoordTransform.value = nextTransform
    emit('coordTransform', nextTransform)
    emit('structure', inspectModelStructure(nextRoot))
    await mountPluginOnStage()
  } catch (caught) {
    if (!controller.signal.aborted) {
      modelError.value =
        caught instanceof Error ? caught.message : '加载预览舞台失败'
    }
  } finally {
    if (modelAbort === controller) {
      modelAbort = null
      loadingModel.value = false
    }
  }
}

watch(
  [
    () => props.modelUrl,
    () => props.previewSpec?.stageGeometry,
    () => props.previewSpec?.stageSize?.join(','),
  ],
  () => void loadStageModel(),
)

watch(
  () =>
    props.spec === null
      ? ''
      : `${props.spec.pluginId}:${props.spec.pluginVersion}:${props.spec.baseUrl ?? ''}`,
  (nextKey) => {
    if (nextKey !== mountedSpecKey && stageModel.value !== null) {
      void mountPluginOnStage()
    }
  },
)

watch(
  () => props.config,
  (next) => {
    if (configTimer !== null) clearTimeout(configTimer)
    configTimer = setTimeout(() => {
      configTimer = null
      void previewHost.updateConfig(next)
    }, 60)
  },
  { deep: true },
)

watch(
  () => props.variables,
  (next) => previewHost.setVariables(next),
  { deep: true },
)

onMounted(() => {
  const el = containerEl.value
  if (el === null) return
  const renderer = createWebGLRenderer()
  if (renderer === null) {
    modelError.value = WEBGL_UNAVAILABLE_MESSAGE
    return
  }
  core.value = createSceneCore({ container: el, renderer })
  loop.start()
  void loadStageModel()
})

onBeforeUnmount(() => {
  if (configTimer !== null) clearTimeout(configTimer)
  modelAbort?.abort()
  modelAbort = null
  previewHost.dispose()
  releaseStage()
  const scene = core.value
  if (scene !== null) disposeScene(scene)
  core.value = null
})
</script>

<template>
  <div class="dt-plugin-stage">
    <div ref="containerEl" class="dt-plugin-stage__canvas" />

    <div class="dt-plugin-stage__hud">
      <DtTag v-if="diagnostic?.status === 'active'" size="sm" intent="success">
        运行中
      </DtTag>
      <DtTag
        v-else-if="diagnostic?.status === 'loading'"
        size="sm"
        intent="info"
      >
        加载中
      </DtTag>
      <DtTag
        v-else-if="diagnostic?.status === 'error'"
        size="sm"
        intent="danger"
      >
        已熔断
      </DtTag>
      <DtButton size="sm" variant="ghost" icon="focus" @click="resetCamera">
        重置视角
      </DtButton>
    </div>

    <div v-if="loadingModel" class="dt-plugin-stage__veil">
      <DtSpinner />
      <span class="text-xs text-text-secondary">正在装载三维预览舞台…</span>
    </div>

    <div
      v-else-if="modelError !== '' || diagnostic?.status === 'error'"
      class="dt-plugin-stage__banner"
    >
      <DtNotice intent="danger" role="alert">
        {{ modelError || diagnostic?.error || '特效运行时发生错误' }}
      </DtNotice>
    </div>

    <DtTag class="dt-plugin-stage__tip" size="sm">
      拖动旋转 · 滚轮缩放 · 右键平移
    </DtTag>
  </div>
</template>

<style scoped lang="scss">
.dt-plugin-stage {
  position: relative;
  display: flex;
  overflow: hidden;
  min-height: 24rem;
  flex: 1;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);

  &__canvas {
    position: relative;
    flex: 1;
  }

  &__hud {
    position: absolute;
    top: 8px;
    left: 8px;
    z-index: 2;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 6px;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background: var(--surface-overlay);
    backdrop-filter: blur(8px);
  }

  &__veil {
    position: absolute;
    z-index: 3;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    inset: 0;
    background: var(--surface-overlay);
  }

  &__banner {
    position: absolute;
    right: 10px;
    bottom: 38px;
    left: 10px;
    z-index: 3;
  }

  &__tip {
    position: absolute;
    right: 8px;
    bottom: 8px;
    pointer-events: none;
  }
}
</style>
