<script setup lang="ts">
/** @fileoverview 统一 3D 特效试演与编排舞台，支持单插件试演、多槽位方案预览、空间定位与封面截取。 */
import type { EffectPluginPreviewSpec } from '@dt/contracts'
import {
  ModelEffectHost,
  SinglePluginPreviewHost,
  WEBGL_UNAVAILABLE_MESSAGE,
  computeAnchorCoordTransform,
  computeAutoCoordTransform,
  createSceneCore,
  createWebGLRenderer,
  disposeScene,
  disposeSceneGraph,
  useRenderLoop,
  type EffectAnchorPreset,
  type EffectPluginDiagnostic,
  type EffectPluginInstanceSpec,
  type ModelEffectPackage,
  type ModelStructureSnapshot,
  type SceneCore,
  type StageCoordTransform,
  type TwinModelAsset,
} from '@dt/three-core'
import { DtButton, DtNotice, DtSpinner, DtTag, useToast } from '@dt/ui'
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue'

import { useAuthStore } from '@/stores/auth'
import {
  applyStageCameraPreset,
  applyStagePreviewCamera,
  attachStageModelRoot,
  buildStageModelEffectArgs,
  captureAndUploadStageCover,
  captureStageCameraSnapshot,
  diagnosticStatusBadge,
  disposeStageHelpers,
  isReadyForAutoCover,
  resolveStageModelRoot,
  singleSpecIdentity,
  syncStageHelpers,
  type StageHelpersState,
} from '../scripts/workspaceStageHelpers'
import EffectSpatialControls from './EffectSpatialControls.vue'

/** 预览舞台挂载的模型根节点类型。 */
type StageRoot = TwinModelAsset['root']

const props = withDefaults(
  defineProps<{
    mode: 'single' | 'model'
    spec?: EffectPluginInstanceSpec | null | undefined
    previewSpec?: EffectPluginPreviewSpec | undefined
    modelUrl?: string | undefined
    config?: Readonly<Record<string, unknown>> | undefined
    inlineDefinition?: Record<string, unknown> | null | undefined
    variables: Readonly<Record<string, number>>
    coordTransform?: StageCoordTransform | null | undefined
    coverPluginId?: string | null | undefined
    canCaptureCover?: boolean | undefined
    autoCaptureCover?: boolean | undefined
    hideSpatialControls?: boolean | undefined
  }>(),
  {
    spec: null,
    config: () => ({}),
    inlineDefinition: null,
    coordTransform: null,
    coverPluginId: null,
    canCaptureCover: false,
    autoCaptureCover: false,
    hideSpatialControls: false,
  },
)

const emit = defineEmits<{
  structure: [snapshot: ModelStructureSnapshot]
  diagnostic: [diag: EffectPluginDiagnostic]
  coordTransform: [transform: StageCoordTransform | null]
  coverUpdated: [pluginId: string, thumbnailUrl: string]
}>()

const auth = useAuthStore()
const toast = useToast()

const containerEl = ref<HTMLElement | null>(null)
const core = shallowRef<SceneCore | null>(null)
const stageModel = shallowRef<StageRoot | null>(null)
const loadingModel = ref(false)
const modelError = ref('')
const diagnostic = ref<EffectPluginDiagnostic | null>(null)
const modelHostError = ref('')
const effectPkg = shallowRef<ModelEffectPackage | null>(null)
const previewTheme = ref('')
const previewXray = ref(false)
const activeCoordTransform = shallowRef<StageCoordTransform | null>(null)
const showAxes = ref(false)
const showBbox = ref(false)
const capturingCover = ref(false)

let disposed = false
let modelAbort: AbortController | null = null
let mountedSpecKey = ''
let configTimer: ReturnType<typeof setTimeout> | null = null
let autoCaptureRaf: number | null = null
let hasCapturedAutoCover = false
const helpers: StageHelpersState = {
  axes: null,
  axesDisposables: [],
  bbox: null,
  bboxDisposables: [],
}

const singleHost = new SinglePluginPreviewHost((diag) => {
  diagnostic.value = diag
  emit('diagnostic', diag)
})

const modelHost = new ModelEffectHost(
  (loaded) => {
    effectPkg.value = loaded
    previewTheme.value = loaded?.themes[0]?.key ?? ''
    previewXray.value = false
  },
  undefined,
  {
    onError: (msg) => {
      modelHostError.value = msg ?? ''
    },
  },
)

const loop = useRenderLoop({
  core: () => core.value,
  element: () => containerEl.value,
  onFrame: (deltaS) => {
    if (deltaS <= 0) return
    if (props.mode === 'single') singleHost.update(deltaS)
    else modelHost.update(deltaS)
  },
})

const hasRealModel = computed(() => (props.modelUrl?.trim() ?? '') !== '')
const canShowCoverButton = computed(
  () =>
    props.canCaptureCover &&
    (props.coverPluginId?.trim() ?? '') !== '' &&
    stageModel.value !== null &&
    !loadingModel.value &&
    modelError.value === '',
)
const displayedError = computed(() => {
  if (modelError.value !== '') return modelError.value
  if (props.mode === 'single' && diagnostic.value?.status === 'error') {
    return diagnostic.value.error || '特效运行时发生错误'
  }
  return props.mode === 'model' ? modelHostError.value : ''
})

const statusBadge = computed(() =>
  props.mode === 'single' ? diagnosticStatusBadge(diagnostic.value) : null,
)

/** 释放当前舞台的模型、特效与辅助对象。 */
function releaseStage(): void {
  disposeStageHelpers(helpers)
  singleHost.clear()
  modelHost.clear()
  mountedSpecKey = ''
  const cur = stageModel.value
  if (cur === null) return
  cur.removeFromParent()
  disposeSceneGraph(cur)
  stageModel.value = null
}
/** 重置预览舞台相机到默认观察视角。 */
function resetCamera(): void {
  const scene = core.value
  const root = stageModel.value
  if (scene !== null && root !== null) {
    applyStagePreviewCamera(
      scene,
      root,
      props.mode,
      hasRealModel.value,
      props.previewSpec,
    )
  }
}
/** 按当前方案定义同步模型特效预览。 */
function syncModelEffect(): void {
  if (props.mode !== 'model') return
  const root = stageModel.value
  if (root === null || props.inlineDefinition === null) {
    modelHost.clear()
    return
  }
  const { config, overrides } = buildStageModelEffectArgs(
    props.variables,
    previewTheme.value,
    previewXray.value,
  )
  void modelHost.loadFromDefinition(
    root,
    props.inlineDefinition,
    config,
    overrides,
  )
}
/** 在预览舞台上挂载并初始化当前单插件特效。 */
async function mountSinglePluginOnStage(): Promise<void> {
  if (disposed || core.value === null || props.mode !== 'single') return
  const root = stageModel.value
  const spec = props.spec
  if (root === null || spec === null) {
    singleHost.clear()
    mountedSpecKey = ''
    return
  }
  mountedSpecKey = singleSpecIdentity(spec)
  const headers =
    spec.baseUrl !== undefined && auth.accessToken !== null
      ? { Authorization: `Bearer ${auth.accessToken}` }
      : undefined
  const activeSpec: EffectPluginInstanceSpec = {
    ...spec,
    config: props.config,
  }
  await singleHost.mount(
    root,
    activeSpec,
    props.variables,
    headers,
    activeCoordTransform.value ?? undefined,
  )
  if (disposed || core.value === null) singleHost.dispose()
  else if (stageModel.value !== root) singleHost.clear()
}
/** 判断指定舞台加载任务是否仍有效。 @param scene 场景实例 @param controller 请求控制器 */
function isStageLoadActive(
  scene: SceneCore,
  controller: AbortController,
): boolean {
  return (
    !disposed &&
    !controller.signal.aborted &&
    modelAbort === controller &&
    core.value === scene
  )
}
/** 加载预览舞台模型并初始化对应特效与辅助显示。 */
async function loadStageModel(): Promise<void> {
  const scene = core.value
  if (disposed || scene === null) return
  modelAbort?.abort()
  const controller = new AbortController()
  modelAbort = controller
  loadingModel.value = true
  modelError.value = ''
  try {
    const nextRoot = await resolveStageModelRoot(
      props.modelUrl,
      props.previewSpec,
      controller.signal,
    )
    if (nextRoot === null) return
    if (!isStageLoadActive(scene, controller)) {
      disposeSceneGraph(nextRoot)
      return
    }
    releaseStage()
    stageModel.value = nextRoot
    const { coordTransform, structure } = attachStageModelRoot({
      scene,
      root: nextRoot,
      mode: props.mode,
      hasRealModel: hasRealModel.value,
      previewSpec: props.previewSpec,
      coordTransform: props.coordTransform,
      helpers,
      showAxes: showAxes.value,
      showBbox: showBbox.value,
    })
    activeCoordTransform.value = coordTransform
    if (props.mode === 'single') emit('coordTransform', coordTransform)
    emit('structure', structure)
    if (props.mode === 'single') await mountSinglePluginOnStage()
    else syncModelEffect()
  } catch (caught) {
    if (isStageLoadActive(scene, controller)) {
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
/** 仅更新当前舞台与宿主的坐标变换。 @param ct 目标坐标变换 */
function setCoordTransformInPlace(ct: StageCoordTransform): void {
  activeCoordTransform.value = ct
  if (props.mode === 'single') singleHost.setCoordTransform(ct)
  else modelHost.setCoordTransform(ct)
}
/** 应用坐标变换并通知父级。 @param next 目标坐标变换 */
function emitCoordTransform(next: StageCoordTransform): void {
  setCoordTransformInPlace(next)
  emit('coordTransform', next)
}
/** 按当前模型自动计算并应用适配坐标变换。 */
function applyAutoFit(): void {
  if (stageModel.value !== null)
    emitCoordTransform(computeAutoCoordTransform(stageModel.value))
}
/** 按指定锚点预设调整坐标变换。 @param preset 锚点预设 */
function applyAnchorPreset(preset: EffectAnchorPreset): void {
  if (stageModel.value !== null)
    emitCoordTransform(
      computeAnchorCoordTransform(
        stageModel.value,
        preset,
        activeCoordTransform.value?.scale,
      ),
    )
}
/** 响应手动修改坐标变换。 @param next 目标坐标变换 */
function onManualCoordChange(next: StageCoordTransform): void {
  emitCoordTransform(next)
}
/** 切换坐标轴或包围盒辅助显示。 @param which 辅助对象类型 */
function toggleHelper(which: 'axes' | 'bbox'): void {
  if (which === 'axes') showAxes.value = !showAxes.value
  else showBbox.value = !showBbox.value
  syncStageHelpers(
    helpers,
    core.value,
    stageModel.value,
    showAxes.value,
    showBbox.value,
  )
}
/** 将变量、主题与透视覆盖应用到模型特效预览。 */
function applyModelOverrides(): void {
  modelHost.setValues(
    undefined,
    buildStageModelEffectArgs(
      props.variables,
      previewTheme.value,
      previewXray.value,
    ).overrides,
  )
}
/** 切换预览主题并刷新模型效果。 @param key 主题标识 */
function pickTheme(key: string): void {
  previewTheme.value = key
  applyModelOverrides()
}
/** 切换模型外壳透视预览状态。 */
function toggleXray(): void {
  previewXray.value = !previewXray.value
  applyModelOverrides()
}
/** 截取当前舞台画面并上传为特效封面。 @param isAuto 是否为自动触发 */
async function captureCover(isAuto = false): Promise<void> {
  const scene = core.value
  const pluginId = props.coverPluginId?.trim() ?? ''
  if (scene === null || pluginId === '' || capturingCover.value) return
  capturingCover.value = true
  try {
    const res = await captureAndUploadStageCover(scene, helpers, pluginId)
    if (res.ok) {
      emit('coverUpdated', pluginId, res.thumbnailUrl)
      if (!isAuto) toast.success('已更新特效封面')
    } else if (!isAuto) {
      toast.error(res.message)
    }
  } finally {
    capturingCover.value = false
  }
}

defineExpose({
  applySlotConfig: (
    slotKey: string,
    config: Readonly<Record<string, unknown>>,
  ): boolean => modelHost.applySlotConfig(slotKey, config),
  setSlotVisible: (slotKey: string, visible: boolean): boolean =>
    modelHost.setSlotVisible(slotKey, visible),
  setCoordTransform: (ct: StageCoordTransform): void =>
    setCoordTransformInPlace(ct),
  resetCamera,
  getCameraSnapshot: () => captureStageCameraSnapshot(core.value),
  applyCameraPreset: (preset: {
    position: readonly [number, number, number]
    target: readonly [number, number, number]
    fov: number
  }): void => applyStageCameraPreset(core.value, preset),
})

watch(
  [
    () => props.mode,
    () => props.modelUrl,
    () => props.previewSpec?.stageGeometry,
    () => props.previewSpec?.stageSize?.join(','),
  ],
  () => void loadStageModel(),
)

watch(
  () => singleSpecIdentity(props.spec),
  (nextKey) => {
    if (
      props.mode === 'single' &&
      nextKey !== mountedSpecKey &&
      stageModel.value !== null
    ) {
      void mountSinglePluginOnStage()
    }
  },
)

watch(
  () => props.config,
  (next) => {
    if (props.mode !== 'single') return
    if (configTimer !== null) clearTimeout(configTimer)
    configTimer = setTimeout(() => {
      configTimer = null
      void singleHost.updateConfig(next)
    }, 60)
  },
  { deep: true },
)

watch(
  () => props.inlineDefinition,
  () => {
    if (props.mode === 'model' && stageModel.value !== null) {
      syncModelEffect()
    }
  },
)

watch(
  () => props.variables,
  (next) => {
    if (props.mode === 'single') singleHost.setVariables(next)
    else applyModelOverrides()
  },
  { deep: true },
)

watch(
  () => props.coordTransform,
  (next) => {
    if (next !== null) setCoordTransformInPlace(next)
  },
)

watch(
  () => props.coverPluginId,
  () => {
    hasCapturedAutoCover = false
  },
)

watch(
  [
    () => props.autoCaptureCover,
    () => props.canCaptureCover,
    () => props.coverPluginId,
    () => diagnostic.value?.status,
    () => loadingModel.value,
    () => stageModel.value,
  ],
  ([auto, canCap, pluginId, status, loading, root]) => {
    const ready = isReadyForAutoCover({
      mode: props.mode,
      auto,
      canCap,
      pluginId,
      alreadyCaptured: hasCapturedAutoCover,
      loading,
      hasRoot: root !== null,
      status,
      hasCore: core.value !== null,
    })
    if (!ready) return
    hasCapturedAutoCover = true
    autoCaptureRaf = requestAnimationFrame(() => {
      autoCaptureRaf = null
      void captureCover(true)
    })
  },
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
  disposed = true
  if (configTimer !== null) clearTimeout(configTimer)
  if (autoCaptureRaf !== null) cancelAnimationFrame(autoCaptureRaf)
  modelAbort?.abort()
  modelAbort = null
  singleHost.dispose()
  modelHost.dispose()
  releaseStage()
  const scene = core.value
  if (scene !== null) disposeScene(scene)
  core.value = null
})
</script>

<template>
  <div class="dt-workspace-stage-wrap">
    <div class="dt-workspace-stage">
      <div ref="containerEl" class="dt-workspace-stage__canvas" />

      <div class="dt-workspace-stage__hud">
        <span
          v-if="mode === 'single' && statusBadge !== null"
          class="inline-flex items-center"
          aria-live="polite"
        >
          <DtTag size="sm" :intent="statusBadge.intent">
            {{ statusBadge.label }}
          </DtTag>
        </span>

        <template v-else-if="effectPkg !== null && !loadingModel">
          <DtButton
            v-for="theme in effectPkg.themes"
            :key="theme.key"
            size="sm"
            variant="ghost"
            :pressed="previewTheme === theme.key"
            @click="pickTheme(theme.key)"
          >
            <span
              class="dt-workspace-stage__swatch"
              aria-hidden="true"
              :style="{ background: theme.swatch }"
            />
            {{ theme.label }}
          </DtButton>
          <DtButton
            v-if="effectPkg.xray !== null"
            size="sm"
            variant="ghost"
            icon="scan-eye"
            :pressed="previewXray"
            @click="toggleXray"
          >
            外壳透视
          </DtButton>
        </template>

        <DtButton size="sm" variant="ghost" icon="focus" @click="resetCamera">
          重置视角
        </DtButton>
        <DtButton
          v-if="canShowCoverButton"
          size="sm"
          variant="ghost"
          icon="image"
          :loading="capturingCover"
          @click="captureCover(false)"
        >
          截取封面
        </DtButton>
      </div>

      <div v-if="loadingModel" class="dt-workspace-stage__veil">
        <DtSpinner />
        <span class="text-xs text-text-secondary">正在加载三维预览…</span>
      </div>

      <div v-else-if="displayedError !== ''" class="dt-workspace-stage__banner">
        <DtNotice intent="danger" role="alert">
          {{ displayedError }}
        </DtNotice>
      </div>

      <DtTag class="dt-workspace-stage__tip" size="sm">
        拖动旋转 · 滚轮缩放 · 右键平移
      </DtTag>
    </div>

    <EffectSpatialControls
      v-if="!hideSpatialControls"
      class="shrink-0"
      :coord-transform="activeCoordTransform"
      :has-model="stageModel !== null && !loadingModel"
      :show-axes="showAxes"
      :show-bbox="showBbox"
      @auto-fit="applyAutoFit"
      @anchor-preset="applyAnchorPreset"
      @toggle-axes="toggleHelper('axes')"
      @toggle-bbox="toggleHelper('bbox')"
      @update:coord-transform="onManualCoordChange"
    />
  </div>
</template>

<style scoped lang="scss">
.dt-workspace-stage-wrap {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
}

.dt-workspace-stage {
  position: relative;
  display: flex;
  overflow: hidden;
  min-height: clamp(8.5rem, 19vh, 20rem);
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
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 4px 6px;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background: var(--surface-overlay);
    backdrop-filter: blur(8px);
  }

  &__swatch {
    display: inline-block;
    width: 9px;
    height: 9px;
    border: 1px solid var(--border-strong);
    border-radius: 50%;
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
