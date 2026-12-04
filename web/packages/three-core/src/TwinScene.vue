<script setup lang="ts">
/**
 * @fileoverview 孪生场景宿主：渲染循环、模型装载与进度、部件显隐、锚点、箭头、信息牌、能量流与场景特效。
 * ⚠ 本组件静态依赖整个 three，只能被异步加载（DASHBOARD_DESIGN §5.4）。
 * ⚠ 根元素上的 `tabindex` 不是装饰：没有它这个 div 收不到 keydown，视点的数字键
 * 快捷方式整片失效，而按钮照常显示——界面上看不出快捷键为什么不响应。
 */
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
  /** ⚠ 必须是 `normalizeTwinConfig` 的输出：这里按引用比对，就地改字段不会重绘。 */
  config: TwinConfig
  /** 配置预览的取景目标和工作面。 */
  preview?: ScenePreviewTarget
  previewAction?: TwinPreviewAction | null
  /** 配置预览隔离的模型节点；缺省使用正常场景显隐。 */
  previewNodes?: readonly string[] | undefined
  /**
   * 这一拍的六路实时值，`twinSceneValues` 缝出来的那一份；缺席的那几路补空引用。
   * ⚠ 收成一个 prop 而不是六个：它们本就是同一拍缝出来的一整份。
   */
  values?: Partial<TwinSceneValues>
  /**
   * 外部指定的取景；null / 不给 = 不动镜头。
   * ⚠ 只在它换引用时飞一次，不每帧套——套住的话镜头就转不动了。
   */
  focusView?: TwinFocusView | null
  /** 显示场景工具条（搜索定位 / 截图 / 测量 / 图例 / 剖切）。 */
  showSceneTools?: boolean | SceneToolsLayout
  /** 截图文件名用的标题。 */
  sceneTitle?: string
  /** 显示只读结构树：浏览层级、勾选显隐、点击定位。 */
  showStructureTree?: boolean
  /** 手动操作方式；缺省保持现有的轨道操作。 */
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

/** 摆放之后量下的模型包围盒对角线；`placeModel` 里更新。 */
let spanCache = 0

/** 相机与图层共用的模型尺寸缓存，每帧读取时无需遍历模型。 */
function modelSpan(): number {
  return model.root() === null ? 0 : spanCache
}
const sceneCamera = useSceneCamera({
  core: () => core,
  config: () => props.config,
  span: modelSpan,
})
// 切视点/详情/定位共用的那段飞行；用户一碰轨道控制器就取消（onMounted 里挂）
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
    animations?.dispose()
    animations = null
    layers?.parts.dispose()
    // 树是惰性重算的：真正重建发生在模型摘下之后的那次渲染
    structure.rebuild()
  },
  onReady: (asset) => {
    // 动画属于模型，换模型整层重建；只换配置走 refreshLayers 里的 apply
    animations = new ModelAnimations(asset.root, asset.clips)
    animations.apply(props.config.model.animations, props.values?.animations)
    // ⚠ 先摆后量：框住的必须是缩放、位移、旋转之后的模型，与编辑器同序
    placeModel()
    sceneCamera.applyInitial(asset.root)
    viewpoints.activeId.value = defaultCameraOf(props.config.cameras)?.id ?? ''
    structure.rebuild()
    refreshLayers()
    sceneCamera.applyView(props.focusView)
    scenePreview.applyTarget()
    runPreviewAction()
    // ⚠ 换模型后弹窗里克隆的那份对象已经不在场上了：补这一下让它按新模型重建
    detail.sync(props.config.parts)
  },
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
})
provide(SCENE_TOOLS_KEY, tools)

function focusBox(scene: SceneCore, box: THREE.Box3): void {
  roam.interrupt()
  viewpoints.activeId.value = ''
  flight.flyToBox(scene, box)
}

function restoreInitialView(): void {
  const root = model.root()
  if (root === null) return
  roam.interrupt()
  flight.cancel()
  sceneCamera.applyInitial(root)
  viewpoints.activeId.value = defaultCameraOf(props.config.cameras)?.id ?? ''
}

const detail = usePartDetail()

function closePartDetail(): void {
  detail.close()
  emit('partDetailClose')
}

/** 弹窗里那块 3D 要克隆的对象；模型没加载时是空数组。 */
function partObjectsOf(partId: string): readonly THREE.Object3D[] {
  return layers?.parts.objectsOf(partId) ?? []
}

/** 切换部件取景，缺少目标时退回自动框住。 */
function focusPart(part: TwinPart, box: THREE.Box3 | null): void {
  if (core === null) return
  roam.interrupt()
  const view = partFocusView(part, props.config.cameras)
  if (view !== null) return sceneCamera.applyView(view)
  if (box !== null) flight.flyToBox(core, box)
}

/** 执行远距点击动作。 */
function onFarClick(part: TwinPart, box: THREE.Box3 | null): void {
  if (part.click.far === 'none' || core === null) return
  if (part.click.far === 'view') return focusPart(part, box)
  if (box !== null) flight.flyToBox(core, box)
}

/** 执行近距动作，并以稳定部件 id 发送联动事件。 */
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
  // 游戏档的一次左键只负责捕获鼠标，不能顺手点中模型里的部件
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

/** 一帧多少毫秒；帧钟给的是秒。 */
const MS_PER_S = 1000

const loop = useRenderLoop({
  core: () => core,
  element: () => containerRef.value,
  overlayRoot: () => layers?.root ?? null,
  onFrame: (deltaS) => {
    if (core !== null) layers?.update(deltaS, core.camera)
    if (deltaS > 0) animations?.update(deltaS)
    roam.advance(deltaS * MS_PER_S)
    // 漫游开播即接管镜头：半路的飞行就地取消，免得两边同帧抢方向盘
    if (roam.playing.value) flight.cancel()
    flight.advance(deltaS * MS_PER_S)
    gameNavigation?.advance(deltaS)
    // ⚠ 每帧都要算：镜头一直在动，距离规则的成立与否随时在变
    if (core !== null && props.previewNodes === undefined)
      layers?.applyDistanceRules(distanceContextOf(core))
  },
})

function liveValues(): SceneLayerValues {
  return sceneValuesOf(props)
}

const detailValues = computed(() => partFieldValuesOf(props))
const tintValues = computed(() => sceneValuesOf(props).parts)

function refreshLayers(): void {
  if (core === null) return
  scenePreview.restore()
  syncNavigationMode()
  // ⚠ 摆放要跟着配置重算：只在装载时应用的话，编辑器里改缩放/位移/旋转
  // 会一直到换模型才生效，中间那段是「调了没反应」
  placeModel()
  tools.reapplyClipping()
  animations?.apply(props.config.model.animations, props.values?.animations)
  layers?.build(
    { ...props.config, panels: activePanels.value },
    liveValues(),
    model.index(),
  )
  syncPedestalDisc(core, layers?.effects.pedestalDisc() ?? null)
  // ⚠ 建完立刻按当前机位算一次：等下一帧的话，配了近距隐藏的元素会先露一帧
  layers?.applyDistanceRules(distanceContextOf(core))
  scenePreview.applyNodes()
  scenePreview.applyTarget()
}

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

function syncNavigationMode(): void {
  const measuring = tools.measuring.value
  const mode = measuring ? 'orbit' : (props.navigationMode ?? 'orbit')
  gameNavigation?.setMode(mode)
  if (core !== null) {
    core.controls.autoRotate =
      !measuring && mode === 'orbit' && props.config.model.autoRotate
  }
}

/**
 * 把摆放落到模型上，并按新体量重算锚点小球与地面网格。
 * ⚠ 网格那一支不能跟着「有没有模型」早退：它是独立于模型的参考面，
 * 没挑模型时打开开关也该画得出来。
 */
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
  // ⚠ 必须等 core 建好再装：漫游要往轨道控制器上挂监听，早一步挂不上去
  roam.attach()
  viewpoints.attach()
  // 用户一碰轨道控制器就取消飞行，镜头当场交还给手
  core.controls.addEventListener('start', flight.cancel)
  void model.load()
})

/** 三层各自持有 GPU 资源，卸载时一个都不能漏。 */
function disposeLayers(): void {
  layers?.dispose()
  layers = null
  groundGrid?.dispose()
  groundGrid = null
  animations?.dispose()
  animations = null
}

onBeforeUnmount(() => {
  // ⚠ 先让在途装载作废再释放：晚一步回来的那次会往已 dispose 的场景里挂模型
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
    // ⚠ 顺序不可换：弹窗里克隆的是**部件层克隆件**的材质，先对账的话它拿到的
    //   还是旧那一份，而下一步就把它释放了——接着画是一块黑
    refreshLayers()
    detail.sync(config.parts)
  },
)
watch(liveValues, (values) => layers?.setValues(values))
watch(
  () => props.values?.animations,
  (values) => animations?.apply(props.config.model.animations, values),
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
    />
    <TwinSceneControlDock
      :layout="toolsLayout"
      :tree="showStructureTree ? structure : null"
      :viewpoints="viewpoints"
      :switcher="config.viewpoints"
      :roam="roam"
      :has-panels="config.panels.length > 0"
      :show-panels="panelsShown"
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
}
</style>
