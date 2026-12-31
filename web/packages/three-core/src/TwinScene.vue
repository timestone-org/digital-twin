<script setup lang="ts">
/** @fileoverview 孪生场景宿主组件，负责模型装载、视角与漫游控制、部件交互及场景工具集成。 */
import type {
  TwinConfig,
  TwinFocusView,
  TwinNavigationMode,
  TwinPart,
  TwinSceneValues,
} from '@dt/twin-config'
import { defaultCameraOf, partFocusView } from '@dt/twin-config'
import TwinSceneControlDock from './TwinSceneControlDock.vue'
import { useSceneControlState, type SceneToolsLayout } from './panelVisibility'
import type * as THREE from 'three'
import { computed, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'

import { GroundGridLayer } from './groundGrid'
import { GameNavigationControls } from './gameNavigationControls'
import { executePreviewAction, type TwinPreviewAction } from './previewActions'
import { useScenePreview, type ScenePreviewTarget } from './useScenePreview'
import { ModelAnimations } from './modelAnimations'
import { useModelEffect } from './modelEffects/useModelEffect'
import TwinGameHint from './TwinGameHint.vue'
import TwinPartModal from './TwinPartModal.vue'
import { useRoamTour } from './useRoamTour'
import { SceneLayers, type SceneLayerValues } from './sceneLayers'
import { partFieldValuesOf, sceneValuesOf } from './sceneValueProps'
import { distanceContextOf } from './distanceContext'
import type { TwinPartClick } from './partPicking'
import TwinSceneOverlay from './TwinSceneOverlay.vue'
import { usePartClick } from './usePartClick'
import { usePartDetail } from './usePartDetail'
import { useRenderLoop } from './useRenderLoop'
import { useSceneCamera } from './useSceneCamera'
import { SCENE_TOOLS_KEY, useSceneTools } from './useSceneTools'
import { useStructureTree } from './useStructureTree'
import { useTwinModelLoad } from './useTwinModelLoad'
import { useViewpointSwitch } from './useViewpointSwitch'
import {
  WEBGL_UNAVAILABLE_MESSAGE,
  applyModelPlacement,
  boundingDiagonal,
  modelFrameOrigin,
  syncPedestalDisc,
  createSceneCore,
  createWebGLRenderer,
  disposeScene,
  type SceneCore,
} from './sceneCore'

const props = defineProps<{
  config: TwinConfig
  preview?: ScenePreviewTarget
  previewAction?: TwinPreviewAction | null
  previewNodes?: readonly string[] | undefined
  values?: Partial<TwinSceneValues>
  focusView?: TwinFocusView | null
  showSceneTools?: boolean | SceneToolsLayout
  sceneTitle?: string
  showStructureTree?: boolean
  showEffectControls?: boolean | undefined
  effectSimulation?: Readonly<Record<string, number>> | undefined
  navigationMode?: TwinNavigationMode
}>()

const emit = defineEmits<{
  partClick: [TwinPartClick]
  previewResult: [string]
  roamProgress: [{ segmentIndex: number; percent: number; playing: boolean }]
  roamComplete: []
  partDetailView: [{ partId: string; view: TwinFocusView | null }]
  partDetailClose: []
}>()

const containerRef = ref<HTMLDivElement | null>(null)

let core: SceneCore | null = null
let layers: SceneLayers | null = null
let groundGrid: GroundGridLayer | null = null
let animations: ModelAnimations | null = null
let gameNavigation: GameNavigationControls | null = null

let spanCache = 0

/** 获取当前已加载模型的包围盒对角线跨度。 */
function modelSpan(): number {
  return model.root() === null ? 0 : spanCache
}
const sceneCamera = useSceneCamera({
  core: () => core,
  config: () => props.config,
  span: modelSpan,
})
const flight = sceneCamera.flight

const scenePreview = useScenePreview({
  core: () => core,
  config: () => props.config,
  root: () => model.root(),
  index: () => model.index(),
  nodes: () => props.previewNodes,
  target: () => props.preview?.target,
  span: modelSpan,
  camera: sceneCamera,
})

const model = useTwinModelLoad({
  core: () => core,
  asset: () => props.config.model.asset,
  variant: () => props.config.model.variant,
  parts: () => props.config.parts,
  onBeforeClear: () => {
    spanCache = 0
    scenePreview.clear()
    flight.cancel()
    modelEffects.clear()
    animations?.dispose()
    animations = null
    layers?.parts.dispose()
    detail.invalidate()
    structure.rebuild()
  },
  onReady: (asset) => {
    animations = new ModelAnimations(asset.root, asset.clips)
    animations.apply(props.config.model.animations, props.values?.animations)
    placeModel()
    sceneCamera.applyInitial(asset.root)
    viewpoints.activeId.value = defaultCameraOf(props.config.cameras)?.id ?? ''
    structure.rebuild()
    refreshLayers()
    sceneCamera.applyView(props.focusView)
    scenePreview.applyTarget()
    runPreviewAction()
    detail.sync(props.config.parts)
  },
})

const modelEffects = useModelEffect({
  root: () => model.root(),
  asset: () => props.config.model.asset,
  config: () => props.config.model.effect,
  values: () => props.values?.modelEffects,
  simulation: () => props.effectSimulation,
  showControlsOverride: () => props.showEffectControls,
})

const roam = useRoamTour({
  core: () => core,
  config: () => props.config,
  span: modelSpan,
  onViewpoint: (id) => (viewpoints.activeId.value = id),
  onComplete: () => emit('roamComplete'),
})
const viewpoints = useViewpointSwitch({
  element: () => containerRef.value,
  config: () => props.config,
  onSwitch: (camera) => {
    roam.interrupt()
    sceneCamera.applyCamera(camera)
  },
})

const { toolsLayout, panelsShown, activePanels } = useSceneControlState(
  props,
  viewpoints.activeId,
)
const tools = useSceneTools({
  core: () => core,
  element: () => containerRef.value,
  config: () => props.config,
  nodeIndex: () => model.index(),
  title: () => props.sceneTitle ?? '',
  focusBox,
  extraLegend: () => modelEffects.legendEntries.value,
})
provide(SCENE_TOOLS_KEY, tools)

/**
 * 聚焦镜头到指定包围盒区域。
 * @param scene 场景核心实例
 * @param box 目标包围盒
 */
function focusBox(scene: SceneCore, box: THREE.Box3): void {
  roam.interrupt()
  viewpoints.activeId.value = ''
  flight.flyToBox(scene, box)
}

/** 恢复场景打开时的初始视角。 */
function restoreInitialView(): void {
  const root = model.root()
  if (root === null) return
  roam.interrupt()
  flight.cancel()
  sceneCamera.applyInitial(root)
  viewpoints.activeId.value = defaultCameraOf(props.config.cameras)?.id ?? ''
}

const detail = usePartDetail()

/** 关闭部件详情弹窗并通知外部。 */
function closePartDetail(): void {
  detail.close()
  emit('partDetailClose')
}

/**
 * 获取指定部件关联的场景对象列表。
 * @param partId 部件标识
 */
function partObjectsOf(partId: string): readonly THREE.Object3D[] {
  return layers?.parts.objectsOf(partId) ?? []
}

/**
 * 切换镜头聚焦到指定部件，缺少配置视角时按包围盒取景。
 * @param part 目标部件
 * @param box 部件包围盒
 */
function focusPart(part: TwinPart, box: THREE.Box3 | null): void {
  if (core === null) return
  roam.interrupt()
  const view = partFocusView(part, props.config.cameras)
  if (view !== null) return sceneCamera.applyView(view)
  if (box !== null) flight.flyToBox(core, box)
}

/**
 * 处理远距点击部件时的取景或聚焦行为。
 * @param part 被点击部件
 * @param box 部件包围盒
 */
function onFarClick(part: TwinPart, box: THREE.Box3 | null): void {
  if (part.click.far === 'none' || core === null) return
  if (part.click.far === 'view') return focusPart(part, box)
  if (box !== null) flight.flyToBox(core, box)
}

/**
 * 处理近距点击部件时的联动事件、详情弹窗或视角切换。
 * @param part 被点击部件
 */
function onNearClick(part: TwinPart): void {
  emit('partClick', { partId: part.id, partName: part.name })
  if (part.click.near === 'detail') detail.open(part)
  if (part.click.near === 'view')
    focusPart(part, layers?.parts.boxOf(part.id) ?? null)
}

usePartClick({
  element: () => containerRef.value,
  core: () => core,
  parts: () => layers?.parts ?? null,
  onNearClick,
  onFarClick,
  intercept: (event) =>
    tools.interceptClick(event) || props.navigationMode === 'game',
})
const structure = useStructureTree({
  core: () => core,
  enabled: () => props.showStructureTree === true,
  focusBox,
  onHiddenChange: (objects) => layers?.setForcedHidden(objects),
})

const backgroundStyle = computed(() => {
  const spec = props.config.model.background
  if (spec === '') return undefined
  return { background: spec.startsWith('--') ? `var(${spec})` : spec }
})

const MS_PER_S = 1000 // 秒到毫秒换算系数

const loop = useRenderLoop({
  core: () => core,
  element: () => containerRef.value,
  overlayRoot: () => layers?.root ?? null,
  onFrame: (deltaS) => {
    if (core !== null) layers?.update(deltaS, core.camera)
    if (deltaS > 0) {
      animations?.update(deltaS)
      modelEffects.update(deltaS)
    }
    roam.advance(deltaS * MS_PER_S)
    if (roam.playing.value) flight.cancel()
    flight.advance(deltaS * MS_PER_S)
    gameNavigation?.advance(deltaS)
    if (core !== null && props.previewNodes === undefined)
      layers?.applyDistanceRules(distanceContextOf(core))
  },
})

/** 获取当前场景图层所需的实时数据。 */
function liveValues(): SceneLayerValues {
  return sceneValuesOf(props)
}

const detailValues = computed(() => partFieldValuesOf(props))
const tintValues = computed(() => sceneValuesOf(props).parts)

/** 按最新配置重建场景图层并同步导航与预览状态。 */
function refreshLayers(): void {
  if (core === null) return
  scenePreview.restore()
  syncNavigationMode()
  placeModel()
  tools.reapplyClipping()
  animations?.apply(props.config.model.animations, props.values?.animations)
  modelEffects.sync()
  layers?.build(
    { ...props.config, panels: activePanels.value },
    liveValues(),
    model.index(),
  )
  syncPedestalDisc(core, layers?.effects.pedestalDisc() ?? null)
  layers?.applyDistanceRules(distanceContextOf(core))
  scenePreview.applyNodes()
  scenePreview.applyTarget()
  detail.invalidate()
}

/** 执行外部传入的场景预览动作。 */
function runPreviewAction(): void {
  executePreviewAction(props.previewAction, {
    config: props.config,
    core,
    parts: layers?.parts ?? null,
    ready: model.root() !== null,
    near: onNearClick,
    far: onFarClick,
    detail: detail.open,
    roam,
    result: (message) => emit('previewResult', message),
  })
}

/** 同步当前场景导航模式与自动旋转状态。 */
function syncNavigationMode(): void {
  const measuring = tools.measuring.value
  const mode = measuring ? 'orbit' : (props.navigationMode ?? 'orbit')
  gameNavigation?.setMode(mode)
  if (core !== null) {
    core.controls.autoRotate =
      !measuring && mode === 'orbit' && props.config.model.autoRotate
  }
}

/** 应用模型摆放配置并同步参考网格与世界尺度。 */
function placeModel(): void {
  const root = model.root()
  if (root !== null) {
    applyModelPlacement(root, props.config.model)
    spanCache = boundingDiagonal(root)
    layers?.setWorldScale(spanCache)
  }
  const origin = modelFrameOrigin(props.config.model, root)
  layers?.setFrameOrigin(origin)
  groundGrid?.sync(props.config.model.showGroundGrid, modelSpan(), origin)
}

onMounted(() => {
  const element = containerRef.value
  if (element === null) return
  const renderer = createWebGLRenderer()
  if (renderer === null) return model.fail(WEBGL_UNAVAILABLE_MESSAGE)
  core = createSceneCore({ container: element, renderer })
  gameNavigation = new GameNavigationControls({
    core,
    surface: core.renderer.domElement,
    span: modelSpan,
  })
  syncNavigationMode()
  layers = new SceneLayers(element, detail.open)
  layers.addTo(core.scene)
  groundGrid = new GroundGridLayer(core.scene, element)
  placeModel()
  loop.start()
  roam.attach()
  viewpoints.attach()
  core.controls.addEventListener('start', flight.cancel)
  void model.load()
})

/** 释放场景各图层及特效资源。 */
function disposeLayers(): void {
  modelEffects.dispose()
  layers?.dispose()
  layers = null
  groundGrid?.dispose()
  groundGrid = null
  animations?.dispose()
  animations = null
}

onBeforeUnmount(() => {
  scenePreview.restore()
  model.abort()
  viewpoints.detach()
  flight.cancel()
  gameNavigation?.dispose()
  gameNavigation = null
  core?.controls.removeEventListener('start', flight.cancel)
  disposeLayers()
  if (core !== null) disposeScene(core)
  core = null
})

watch(
  [() => props.config.model.asset, () => props.config.model.variant],
  () => void model.load(),
)
watch([model.status, () => toolsLayout.value.enabled], ([status, shown]) => {
  roam.setReady(status === 'ready')
  if (status === 'error' && detail.part.value !== null) closePartDetail()
  if ((!shown || status !== 'ready') && tools.measuring.value)
    tools.toggleMeasure()
  if (!shown) tools.clipAxis.value = 'none'
  tools.reapplyClipping()
})
watch(() => props.focusView, sceneCamera.applyView)
watch(activePanels, (panels) => {
  layers?.rebuildPanels(panels, props.config.anchors, liveValues().panels)
})
watch(() => props.previewNodes, refreshLayers)
watch(() => props.preview?.target, scenePreview.applyTarget)
watch(
  () => props.preview?.context,
  () => {
    detail.close()
    roam.pause()
    scenePreview.reset(props.focusView)
  },
)
watch(() => props.previewAction, runPreviewAction)
watch([() => roam.progress.value, () => roam.playing.value], () =>
  emit('roamProgress', { ...roam.progress.value, playing: roam.playing.value }),
)
watch([() => props.navigationMode, tools.measuring], syncNavigationMode)
watch(tools.measuring, (enabled) => {
  if (enabled) roam.interrupt()
})
watch(
  () => props.config,
  (config) => {
    refreshLayers()
    detail.sync(config.parts)
  },
)
watch(liveValues, (values) => layers?.setValues(values))
watch(
  () => props.values?.animations,
  (values) => animations?.apply(props.config.model.animations, values),
)
watch(
  () => [props.values?.modelEffects, props.effectSimulation],
  () => modelEffects.sync(),
  { deep: true },
)
</script>

<template>
  <div
    ref="containerRef"
    class="twin-scene"
    tabindex="-1"
    :style="backgroundStyle"
  >
    <TwinSceneOverlay
      :status="model.status.value"
      :progress-percent="model.progressPercent.value"
      :error-message="model.errorMessage.value"
      :missing-nodes="model.missingNodes.value"
      :can-reload="
        !!config.model.asset &&
        model.errorMessage.value !== WEBGL_UNAVAILABLE_MESSAGE
      "
      @retry="model.load()"
      @skip="model.skip()"
    />
    <TwinSceneControlDock
      :layout="toolsLayout"
      :tree="showStructureTree ? structure : null"
      :viewpoints="viewpoints"
      :switcher="config.viewpoints"
      :roam="roam"
      :has-panels="config.panels.length > 0"
      :show-panels="panelsShown"
      :model-effects="modelEffects.dock"
      :ready="model.status.value === 'ready'"
      @restore="restoreInitialView"
      @toggle="panelsShown = !panelsShown"
    />
    <TwinGameHint v-if="navigationMode === 'game' && !tools.measuring.value" />
    <TwinPartModal
      :part="detail.part.value"
      :panels="config.panels"
      :parts="config.parts"
      :current-id="detail.currentId.value"
      :values="detailValues"
      :part-values="tintValues"
      :objects-of="partObjectsOf"
      :editable="previewAction?.kind === 'detail-edit'"
      :revision="detail.revision.value"
      @view-change="emit('partDetailView', $event)"
      @close="closePartDetail"
      @select="detail.select($event)"
    />
  </div>
</template>

<style scoped lang="scss">
.twin-scene {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  container-type: size;
}
</style>
