/** @fileoverview 孪生编辑视口控制器，负责场景装配、模型加载、交互拾取与预览管理。 */
import { PreviewIsolation } from './previewIsolation'
import {
  modelAnimationCatalog,
  type ModelAnimationEntry,
} from './animationCatalog'
import type {
  TwinConfig,
  TwinDistanceRef,
  TwinModelEffectValues,
  TwinNavigationMode,
  TwinPose,
  Vec3,
} from '@dt/twin-config'
import {
  DEFAULT_CAMERA_FOV,
  EMPTY_ANCHOR_VALUES,
  EMPTY_ARROW_VALUES,
  EMPTY_FLOW_VALUES,
  EMPTY_PANEL_VALUES,
  EMPTY_PART_VALUES,
  EMPTY_PART_EFFECT_VALUES,
  RoamTimeline,
  buildRoamSegments,
  defaultCameraOf,
  gizmoTargetOf,
  sameVec3,
} from '@dt/twin-config'
import * as THREE from 'three'

import { flowMidpointOf, panelPositionOf } from './distanceBasis'
import { GameNavigationControls } from './gameNavigationControls'
import { distanceContextOf, distanceResolver } from './distanceContext'
import { createFrameClock } from './frameClock'
import { resolveTwinModelUrl } from './host'
import { ModelEffectHost } from './modelEffects/effectHost'
import type { EffectPluginDiagnostic } from './modelEffects/pluginTypes'
import { createGltfSource, loadTwinModel, type GltfSource } from './modelLoader'
import {
  EMPTY_NODE_INDEX,
  applyPartVisibility,
  buildNodeIndex,
  objectsOfNames,
  type NodeIndex,
} from './nodeIndex'
import {
  PickTargets,
  entityPickPoints,
  isSameSceneSelection,
  isVisibleInTree,
  ndcFromClient,
  nearestNamedName,
  partIdOfObject,
  type TwinSceneSelection,
} from './pickTargets'
import {
  WEBGL_UNAVAILABLE_MESSAGE,
  applyCameraPose,
  applyModelPlacement,
  boundingDiagonal,
  createSceneCore,
  createWebGLRenderer,
  disposeScene,
  disposeSceneGraph,
  frameBoxPose,
  frameObject,
  modelFrameOrigin,
  renderScene,
  resizeScene,
  syncPedestalDisc,
  type SceneCore,
  type SceneRendererFactory,
} from './sceneCore'
import { createCameraFlight } from './cameraFlight'
import { MarqueeGesture } from './marqueeGesture'
import { nodeNamesInRect, type ScreenRect } from './marqueeSelect'
import { SceneLayers, type SceneLayerValues } from './sceneLayers'
import {
  TransformGizmo,
  type GizmoChange,
  type GizmoMode,
} from './transformGizmo'
import { ACCENT_COLOR_TOKEN, resolveColorSpec } from './themeColor'

/**
 * 按实体标识符查找对应坐标。
 * @param list 含标识符与坐标的实体列表
 * @param id 目标实体标识符
 */
function positionById(
  list: readonly { id: string; position: Vec3 }[],
  id: string,
): Vec3 | null {
  return list.find((item) => item.id === id)?.position ?? null
}

/** 编辑视口的加载与运行状态。 */
export type EditorSceneStatus = 'empty' | 'loading' | 'ready' | 'error'

/** 编辑视口的交互拾取模式。 */
export type TwinPickMode = 'node' | 'position' | null

/** 视口相机位姿快照类型。 */
export type TwinCameraPose = TwinPose

/** 编辑视口向宿主派发的事件回调集合。 */
export interface EditorSceneCallbacks {
  select: (selection: TwinSceneSelection | null) => void
  pickNode: (nodeName: string) => void
  pickPosition: (position: Vec3) => void
  modelAnimations?: (clips: readonly ModelAnimationEntry[]) => void
  modelNodes: (names: readonly string[]) => void
  cameraChange: (pose: TwinCameraPose) => void
  status: (status: EditorSceneStatus, message: string) => void
  /** 坐标基准原点变化回调。 */
  frameOrigin: (origin: Vec3) => void
  /** 漫游预览播放状态变化回调。 */
  roamPreview: (playing: boolean) => void
  /** 实体拖拽变换过程回调。 */
  entityTransform: (change: GizmoChange) => void
  /** 实体拖拽变换结束回调。 */
  entityTransformEnd: () => void
  /** 追加或框选命中的模型节点名称回调。 */
  marqueeNodes: (names: readonly string[]) => void
  /** 模型特效加载或解析错误文案回调。 */
  modelEffectError?: (message: string | null) => void
  /** 模型特效插件运行诊断回调。 */
  modelEffectDiagnostics?: (
    diagnostics: readonly EffectPluginDiagnostic[],
  ) => void
}

/** 编辑视口初始化配置选项。 */
export interface EditorSceneOptions {
  /** 视口宿主容器元素。 */
  container: HTMLElement
  /** 归一化后的孪生配置对象。 */
  config: TwinConfig
  on: EditorSceneCallbacks
  /** 渲染器工厂函数。 */
  createRenderer?: SceneRendererFactory
  /** 模型加载器数据源。 */
  gltfSource?: GltfSource
}

const CLICK_DRAG_THRESHOLD_PX = 5 // 点击与拖拽判定的像素阈值
const MS_PER_S = 1000 // 秒转毫秒换算系数
const GRID_SIZE = 10 // 编辑参考网格基准尺寸
const GRID_DIVISIONS = 10 // 编辑参考网格分格数
const MIN_HELPER_SCALE = 0.05 // 参考辅助物最小缩放倍数
const MAX_HELPER_SCALE = 200 // 参考辅助物最大缩放倍数
const SELECTION_RENDER_ORDER = 970 // 选中描边框渲染排序值
const SELECT_BOX_FALLBACK = '#7ef9ff' // 选中框兜底颜色
const ENTITY_FOCUS_RATIO = 0.12 // 单实体对焦包围盒相对模型跨度比例
const MIN_ENTITY_SPAN = 1 // 单实体对焦最小包围盒边长
const GROUND_NORMAL = new THREE.Vector3(0, 1, 0) // 地面拾取平面法向量

// 未提供实时数据时的默认空值集合
const EMPTY_LAYER_VALUES: SceneLayerValues = {
  parts: EMPTY_PART_VALUES,
  effectParts: EMPTY_PART_EFFECT_VALUES,
  anchors: EMPTY_ANCHOR_VALUES,
  arrows: EMPTY_ARROW_VALUES,
  panels: EMPTY_PANEL_VALUES,
  flows: EMPTY_FLOW_VALUES,
}

/** 创建编辑参考网格与坐标轴辅助组。 */
function createHelpers(): THREE.Group {
  const group = new THREE.Group()
  group.name = 'twin-editor-helpers'
  group.add(
    new THREE.GridHelper(GRID_SIZE, GRID_DIVISIONS),
    new THREE.AxesHelper(GRID_SIZE / 2),
  )
  return group
}

/**
 * 按模型体量计算参考辅助组的缩放倍数。
 * @param span 模型包围盒对角线长度
 */
function helperScaleFor(span: number): number {
  if (!Number.isFinite(span) || span <= 0) return 1
  return Math.min(
    MAX_HELPER_SCALE,
    Math.max(MIN_HELPER_SCALE, span / GRID_SIZE),
  )
}

/**
 * 创建选中部件的包围盒描边辅助对象。
 * @param box 描边框绑定的包围盒
 * @param host 宿主容器元素
 */
function createSelectionBox(
  box: THREE.Box3,
  host: HTMLElement | null,
): THREE.Box3Helper {
  const color =
    resolveColorSpec(ACCENT_COLOR_TOKEN, host) ??
    new THREE.Color(SELECT_BOX_FALLBACK)
  const helper = new THREE.Box3Helper(box, color)
  helper.name = 'twin-selection-box'
  helper.renderOrder = SELECTION_RENDER_ORDER
  helper.visible = false
  if (helper.material instanceof THREE.Material) {
    helper.material.depthTest = false
  }
  return helper
}

/** 编辑态三维视口控制器，负责管理场景生命周期、交互与覆盖层同步。 */
export class EditorScene {
  private readonly container: HTMLElement
  private readonly on: EditorSceneCallbacks
  private readonly gltfSource: GltfSource
  private readonly raycaster = new THREE.Raycaster()
  private readonly clock = createFrameClock()
  /** 选中框绑定的包围盒目标。 */
  private readonly selectionBoxTarget = new THREE.Box3()

  private config: TwinConfig
  private readonly isolation = new PreviewIsolation()
  private isolatedPartId: string | null = null
  /** 最近一次传入的实时值快照。 */
  private liveValues: SceneLayerValues = EMPTY_LAYER_VALUES
  private liveModelEffectValues: TwinModelEffectValues | undefined = undefined
  private effectSimulation: Readonly<Record<string, number>> = {}
  private readonly modelEffects: ModelEffectHost
  private core: SceneCore | null = null
  private layers: SceneLayers | null = null
  private picks: PickTargets | null = null
  private helpers: THREE.Group | null = null
  private selectionBox: THREE.Box3Helper | null = null
  private gizmo: TransformGizmo | null = null
  private gameNavigation: GameNavigationControls | null = null
  private navigationMode: TwinNavigationMode = 'orbit'
  private gizmoMode: GizmoMode = 'translate'
  private marquee: MarqueeGesture | null = null
  private modelObject: THREE.Object3D | null = null
  private nodeIndex: NodeIndex = EMPTY_NODE_INDEX
  private observer: ResizeObserver | null = null
  private surface: HTMLElement | null = null
  private selection: TwinSceneSelection | null = null
  private pickMode: TwinPickMode = null
  private frameHandle = 0
  private isActive = true
  private loadSeq = 0
  private loadAbort: AbortController | null = null
  private modelSpan = 0
  /** 当前坐标基准的世界坐标原点。 */
  private coordOrigin: Vec3 = [0, 0, 0]
  private downX = 0
  private downY = 0
  private downValid = false
  /** 当前按压是否处于部件节点追加选择状态。 */
  private shiftSelectingPartNodes = false
  /** 当前运行中的漫游预览时间线。 */
  private roam: RoamTimeline | null = null
  /** 聚焦与视点切换共用的相机飞行控制器。 */
  private readonly flight = createCameraFlight()

  /**
   * 初始化编辑视口并挂载渲染场景。
   * @param options 视口配置选项
   */
  constructor(options: EditorSceneOptions) {
    this.container = options.container
    this.on = options.on
    this.config = options.config
    this.gltfSource = options.gltfSource ?? createGltfSource()
    this.modelEffects = new ModelEffectHost(undefined, undefined, {
      onError: (message) => this.on.modelEffectError?.(message),
      onDiagnosticsChange: (diagnostics) =>
        this.on.modelEffectDiagnostics?.(diagnostics),
    })
    this.mount(options.createRenderer ?? createWebGLRenderer)
  }

  /**
   * 切换视口激活状态，非激活时暂停渲染与交互控制。
   * @param active 是否激活
   */
  setActive(active: boolean): void {
    if (this.isActive === active || this.core === null) return
    this.isActive = active
    cancelAnimationFrame(this.frameHandle)
    this.gameNavigation?.setMode(active ? this.navigationMode : 'orbit')
    this.clock.reset()
    if (!active) return
    this.measure()
    this.frameHandle = requestAnimationFrame(this.tick)
  }

  /**
   * 更新孪生配置并按需重新加载模型。
   * @param config 归一化后的孪生配置
   */
  setConfig(config: TwinConfig): void {
    if (config === this.config) return
    const changedModel =
      config.model.asset !== this.config.model.asset ||
      config.model.variant !== this.config.model.variant
    this.config = config
    this.refresh()
    if (changedModel) void this.load()
  }

  /**
   * 设置隔离预览的单个部件，传空恢复完整显示。
   * @param id 部件标识符
   */
  isolatePart(id: string | null): void {
    if (this.isolatedPartId === id) return
    this.isolatedPartId = id
    this.refresh()
  }
  /**
   * 将相机平滑恢复至指定位姿。
   * @param pose 目标相机位姿
   */
  restoreView(pose: TwinCameraPose): void {
    if (this.core === null) return
    this.stopRoamPreview()
    this.flight.flyTo(this.core, pose, this.modelSpan)
  }

  /**
   * 更新场景各层与模型特效的实时数据。
   * @param values 各图层实时值集合
   * @param modelEffects 模型特效实时值集合
   */
  setValues(
    values: SceneLayerValues,
    modelEffects?: TwinModelEffectValues,
  ): void {
    this.liveValues = values
    this.liveModelEffectValues = modelEffects
    this.layers?.setValues(values)
    this.layers?.parts.applyAppearance()
    this.modelEffects.setValues(modelEffects, {
      varOverrides: this.effectSimulation,
    })
  }

  /**
   * 应用本地模型特效变量模拟覆盖值。
   * @param overrides 模拟变量键值映射
   */
  setEffectSimulation(overrides: Readonly<Record<string, number>>): void {
    this.effectSimulation = overrides
    this.modelEffects.setValues(this.liveModelEffectValues, {
      varOverrides: overrides,
    })
  }

  /** 重试加载当前配置的模型特效包。 */
  retryModelEffect(): void {
    this.modelEffects.clear()
    this.syncModelEffects()
  }

  /**
   * 更新当前选中的场景目标并刷新高亮反馈。
   * @param selection 当前选中对象
   */
  setSelection(selection: TwinSceneSelection | null): void {
    if (isSameSceneSelection(selection, this.selection)) return
    this.selection = selection
    this.applySelectionHighlight()
  }

  /**
   * 切换视口的拾取模式与鼠标光标提示。
   * @param mode 拾取模式
   */
  setPickMode(mode: TwinPickMode): void {
    this.pickMode = mode
    this.container.style.cursor = mode === null ? '' : 'crosshair'
    this.syncGizmo()
  }

  /**
   * 切换编辑视口的导航操控模式。
   * @param mode 导航操控模式
   */
  setNavigationMode(mode: TwinNavigationMode): void {
    this.navigationMode = mode
    this.gameNavigation?.setMode(mode)
  }

  /**
   * 切换变换手柄的操作模式。
   * @param mode 平移或旋转模式
   */
  setGizmoMode(mode: GizmoMode): void {
    if (mode === this.gizmoMode) return
    this.gizmoMode = mode
    this.syncGizmo()
  }

  /**
   * 将镜头聚焦至指定实体、部件或视点。
   * @param selection 待聚焦目标
   */
  focus(selection: TwinSceneSelection): void {
    if (selection.kind === 'cameras') {
      this.applyCamera(selection.id)
      return
    }
    const box = this.boxOfSelection(selection)
    if (box !== null)
      this.frameBox(
        box,
        ['model', 'viewpoints', 'roam'].includes(selection.kind),
      )
  }

  /** 获取当前相机位姿快照。 */
  snapshot(): TwinCameraPose {
    const core = this.core
    if (core === null) {
      return { position: [0, 0, 0], target: [0, 0, 0], fov: DEFAULT_CAMERA_FOV }
    }
    const eye = core.camera.position
    const target = core.controls.target
    return {
      position: [eye.x, eye.y, eye.z],
      target: [target.x, target.y, target.z],
      fov: core.camera.fov,
    }
  }

  /**
   * 按指定参考系测量相机到当前选中实体的距离。
   * @param ref 距离参考系
   */
  measureDistance(ref: TwinDistanceRef): number | null {
    const core = this.core
    if (core === null) return null
    const basis = this.distanceBasisOf(this.selection)
    const resolve = distanceResolver(
      distanceContextOf(core),
      basis.self,
      basis.partCenter,
    )
    const distance = resolve(ref)
    return distance !== null && Number.isFinite(distance) ? distance : null
  }

  /**
   * 获取选中实体在距离计算中使用的自身与部件中心坐标。
   * @param selection 当前选中对象
   */
  private distanceBasisOf(selection: TwinSceneSelection | null): {
    self: Vec3 | THREE.Vector3 | null
    partCenter: THREE.Vector3 | null
  } {
    const none = { self: null, partCenter: null }
    if (selection === null || !('id' in selection)) return none
    if (selection.kind === 'parts') {
      const center = this.layers?.parts.centerOf(selection.id) ?? null
      return { self: center, partCenter: center }
    }
    return { self: this.entityPositionOf(selection), partCenter: null }
  }

  /**
   * 获取覆盖层实体用于距离判定的基准坐标。
   * @param selection 当前选中的实体
   */
  private entityPositionOf(
    selection: Extract<TwinSceneSelection, { id: string }>,
  ): Vec3 | THREE.Vector3 | null {
    const { anchors, panels, arrows, flows } = this.config
    if (selection.kind === 'anchors') return positionById(anchors, selection.id)
    if (selection.kind === 'arrows') return positionById(arrows, selection.id)
    if (selection.kind === 'panels') {
      const panel = panels.find((item) => item.id === selection.id)
      return panel === undefined ? null : panelPositionOf(panel, anchors)
    }
    if (selection.kind === 'flows') {
      const flow = flows.find((item) => item.id === selection.id)
      return flow === undefined ? null : flowMidpointOf(flow, anchors)
    }
    return null
  }

  /** 启动当前漫游轨迹预览，返回是否成功开始。 */
  playRoamPreview(): boolean {
    const segments = buildRoamSegments(
      this.config.cameras,
      this.config.roamTour,
    )
    if (segments.length === 0) return false
    this.flight.cancel()
    this.roam = new RoamTimeline(segments, this.config.roamTour.loop)
    this.roam.play()
    this.on.roamPreview(true)
    return true
  }

  /** 停止当前漫游预览。 */
  stopRoamPreview(): void {
    if (this.roam === null) return
    this.roam = null
    this.on.roamPreview(false)
  }

  /** 销毁编辑视口并释放所有监听、控制器及场景资源。 */
  dispose(): void {
    this.isolation.restore()
    this.loadSeq += 1
    this.roam = null
    this.flight.cancel()
    this.loadAbort?.abort()
    this.loadAbort = null
    cancelAnimationFrame(this.frameHandle)
    this.frameHandle = 0
    this.observer?.disconnect()
    this.observer = null
    this.detach()
    this.modelEffects.dispose()
    this.layers?.dispose()
    this.layers = null
    this.picks?.dispose()
    this.picks = null
    this.gizmo?.dispose()
    this.gizmo = null
    this.gameNavigation?.dispose()
    this.gameNavigation = null
    this.marquee?.dispose()
    this.marquee = null
    if (this.core !== null) disposeScene(this.core)
    this.core = null
    this.modelObject = null
    this.helpers = null
    this.selectionBox = null
    this.nodeIndex = EMPTY_NODE_INDEX
  }

  /**
   * 创建并挂载渲染器、场景内核、辅助物与交互控件。
   * @param factory 渲染器工厂函数
   */
  private mount(factory: SceneRendererFactory): void {
    const renderer = factory()
    if (renderer === null) {
      this.fail(WEBGL_UNAVAILABLE_MESSAGE)
      return
    }
    const core = createSceneCore({ container: this.container, renderer })
    core.controls.autoRotate = false
    this.core = core
    const layers = new SceneLayers(this.container)
    layers.addTo(core.scene)
    this.layers = layers
    this.picks = new PickTargets(this.container)
    this.helpers = createHelpers()
    this.selectionBox = createSelectionBox(
      this.selectionBoxTarget,
      this.container,
    )
    this.marquee = new MarqueeGesture({
      host: () => this.container,
      onFinish: (rect) => this.finishMarquee(rect),
    })
    this.gizmo = new TransformGizmo({
      core,
      onChange: (change) => this.on.entityTransform(change),
      onDragEnd: () => this.on.entityTransformEnd(),
      orbitAllowed: () => this.orbitAllowed(),
    })
    this.gameNavigation = new GameNavigationControls({
      core,
      surface: core.renderer.domElement,
      span: () => this.modelSpan,
    })
    this.gameNavigation.setMode(this.navigationMode)
    core.scene.add(this.picks.group, this.helpers, this.selectionBox)
    this.attach(core)
    this.measure()
    this.refresh()
    this.clock.reset()
    this.frameHandle = requestAnimationFrame(this.tick)
    void this.load()
  }

  /**
   * 绑定画布交互事件与尺寸监听。
   * @param core 场景内核
   */
  private attach(core: SceneCore): void {
    const surface = core.renderer.domElement
    this.surface = surface
    surface.addEventListener('pointerdown', this.onPointerDown)
    surface.addEventListener('pointermove', this.onPointerMove)
    surface.addEventListener('pointerup', this.onPointerUp)
    surface.addEventListener('pointercancel', this.onPointerCancel)
    core.controls.addEventListener('end', this.onControlsEnd)
    core.controls.addEventListener('start', this.onControlsStart)
    this.observer = new ResizeObserver(this.measure)
    this.observer.observe(this.container)
  }

  /** 解绑画布交互事件与控制器监听。 */
  private detach(): void {
    const surface = this.surface
    if (surface !== null) {
      surface.removeEventListener('pointerdown', this.onPointerDown)
      surface.removeEventListener('pointermove', this.onPointerMove)
      surface.removeEventListener('pointerup', this.onPointerUp)
      surface.removeEventListener('pointercancel', this.onPointerCancel)
    }
    this.core?.controls.removeEventListener('end', this.onControlsEnd)
    this.core?.controls.removeEventListener('start', this.onControlsStart)
    this.surface = null
  }

  /** 根据隔离目标部件切换模型与覆盖层的隔离显示状态。 */
  private applyIsolation(): void {
    const part = this.config.parts.find(
      (part) => part.id === this.isolatedPartId,
    )
    if (this.layers !== null) this.layers.root.visible = part === undefined
    if (part !== undefined && this.modelObject !== null)
      this.isolation.apply(this.modelObject, this.nodeIndex, part.nodes)
  }

  /** 按当前配置刷新场景摆放、辅助物、图层、拾取标记与选中状态。 */
  private refresh(): void {
    if (this.core === null) return
    this.isolation.restore()
    this.placeModel()
    if (this.helpers !== null) {
      this.helpers.visible = this.config.model.showGroundGrid
    }
    applyPartVisibility(this.nodeIndex, this.config.parts)
    this.layers?.build(this.config, this.liveValues, this.nodeIndex)
    this.layers?.parts.applyAppearance()
    this.picks?.build(this.config)
    this.applyIsolation()
    this.syncModelEffects()
    syncPedestalDisc(
      this.core,
      this.layers?.root.visible ? this.layers.effects.pedestalDisc() : null,
    )
    this.applySelectionHighlight()
  }

  /** 同步整机模型特效状态。 */
  private syncModelEffects(): void {
    const isolated =
      this.isolatedPartId !== null &&
      this.config.parts.some((part) => part.id === this.isolatedPartId)
    if (isolated) {
      this.modelEffects.clear()
      return
    }
    this.modelEffects.sync(
      this.modelObject,
      this.config.model.asset,
      this.config.model.effect,
      this.liveModelEffectValues,
      { varOverrides: this.effectSimulation },
    )
  }

  /** 应用模型摆放变换并更新关联比例与坐标基准。 */
  private placeModel(): void {
    if (this.modelObject !== null) {
      applyModelPlacement(this.modelObject, this.config.model)
      this.modelSpan = boundingDiagonal(this.modelObject)
      this.layers?.setWorldScale(this.modelSpan)
      this.helpers?.scale.setScalar(helperScaleFor(this.modelSpan))
    }
    this.syncFrame()
  }

  /** 同步坐标基准原点到参考辅助物与覆盖层并通知宿主。 */
  private syncFrame(): void {
    const origin = modelFrameOrigin(this.config.model, this.modelObject)
    this.helpers?.position.set(...origin)
    this.layers?.setFrameOrigin(origin)
    if (sameVec3(origin, this.coordOrigin)) return
    this.coordOrigin = origin
    this.on.frameOrigin(origin)
  }

  /** 刷新当前选中对象的标记高亮、描边框与变换手柄。 */
  private applySelectionHighlight(): void {
    this.picks?.setSelected(this.selection)
    this.syncGizmo()
    const helper = this.selectionBox
    if (helper === null) return
    const box =
      this.selection === null ? null : this.boxOfHighlight(this.selection)
    if (box === null) {
      helper.visible = false
      return
    }
    this.selectionBoxTarget.copy(box)
    helper.visible = true
    helper.updateMatrixWorld(true)
  }

  /** 根据当前选中对象与拾取模式同步变换手柄挂载状态。 */
  private syncGizmo(): void {
    const gizmo = this.gizmo
    if (gizmo === null) return
    if (this.pickMode !== null) return gizmo.detach()
    const target = gizmoTargetOf(this.config, this.selection)
    gizmo.attach(target, this.gizmoMode)
  }

  /**
   * 获取需要绘制描边框高亮的目标包围盒。
   * @param selection 当前选中对象
   */
  private boxOfHighlight(selection: TwinSceneSelection): THREE.Box3 | null {
    if (selection.kind === 'parts') return this.boxOfPart(selection.id)
    return null
  }

  /**
   * 计算指定选中对象用于聚焦的包围盒。
   * @param selection 目标选中对象
   */
  private boxOfSelection(selection: TwinSceneSelection): THREE.Box3 | null {
    if (selection.kind === 'parts') return this.boxOfPart(selection.id)
    if (
      selection.kind === 'model' ||
      selection.kind === 'viewpoints' ||
      selection.kind === 'roam'
    ) {
      return this.modelObject === null
        ? null
        : new THREE.Box3().setFromObject(this.modelObject)
    }
    const point = entityPickPoints(this.config).find(
      (item) => item.kind === selection.kind && item.id === selection.id,
    )
    if (point === undefined) return null
    const span = Math.max(this.modelSpan * ENTITY_FOCUS_RATIO, MIN_ENTITY_SPAN)
    return new THREE.Box3().setFromCenterAndSize(
      new THREE.Vector3(...point.position),
      new THREE.Vector3(span, span, span),
    )
  }

  /**
   * 计算指定部件对应的包围盒。
   * @param id 部件标识符
   */
  private boxOfPart(id: string): THREE.Box3 | null {
    const part = this.config.parts.find((item) => item.id === id)
    if (part === undefined) return null
    return this.boxOfNames(part.nodes)
  }

  /**
   * 计算一组模型节点合并后的包围盒。
   * @param names 节点名称列表
   */
  private boxOfNames(names: readonly string[]): THREE.Box3 | null {
    const box = new THREE.Box3()
    for (const object of objectsOfNames(this.nodeIndex, names)) {
      box.expandByObject(object)
    }
    return box.isEmpty() ? null : box
  }

  /**
   * 将相机飞行至可完整容纳指定包围盒的机位并通知宿主。
   * @param box 目标包围盒
   * @param overview 是否为全景视角
   */
  private frameBox(box: THREE.Box3, overview: boolean): void {
    const core = this.core
    if (core === null) return
    const framed = frameBoxPose(core.camera, box, {
      orbit: overview && this.config.model.autoRotate,
      pedestal: overview ? core.pedestalDisc : null,
    })
    if (framed === null) return
    this.stopRoamPreview()
    this.flight.flyTo(core, framed.pose, framed.span)
    this.on.cameraChange(framed.pose)
  }

  /**
   * 将相机飞行至指定预设视点并通知宿主。
   * @param id 视点标识符
   */
  private applyCamera(id: string): void {
    const core = this.core
    const camera = this.config.cameras.find((item) => item.id === id)
    if (core === null || camera === undefined) return
    this.stopRoamPreview()
    this.flight.flyTo(core, camera, this.modelSpan)
    this.on.cameraChange({
      position: camera.position,
      target: camera.target,
      fov: camera.fov,
    })
  }

  /**
   * 推进漫游预览时间线并应用当前位姿。
   * @param deltaMs 本帧增量毫秒数
   * @param core 场景内核
   */
  private advanceRoam(deltaMs: number, core: SceneCore): void {
    const timeline = this.roam
    if (timeline === null) return
    const pose: TwinPose | null = timeline.advance(deltaMs)
    if (pose !== null) applyCameraPose(core, pose, this.modelSpan)
    if (!timeline.isPlaying) this.stopRoamPreview()
  }

  /** 向宿主派发当前相机位姿快照。 */
  private emitCamera(): void {
    this.on.cameraChange(this.snapshot())
  }

  /** 异步加载当前配置指定的模型资源。 */
  private async load(): Promise<void> {
    const mine = ++this.loadSeq
    this.loadAbort?.abort()
    const controller = new AbortController()
    this.loadAbort = controller
    const asset = this.config.model.asset
    if (asset === '') {
      this.clearModel()
      this.on.modelNodes([])
      this.on.status('empty', '')
      return
    }
    const url = resolveTwinModelUrl(asset, this.config.model.variant)
    if (url === '') {
      this.fail('模型地址解析失败：素材引用无效或宿主未注入')
      return
    }
    this.on.status('loading', '')
    try {
      const { root, clips } = await loadTwinModel(
        url,
        { signal: controller.signal },
        this.gltfSource,
      )
      if (mine !== this.loadSeq) {
        disposeSceneGraph(root)
        return
      }
      this.mountModel(root)
      this.on.modelAnimations?.(modelAnimationCatalog(clips))
    } catch (error) {
      if (mine !== this.loadSeq) return
      this.fail(error instanceof Error ? error.message : '模型加载失败')
    }
  }

  /**
   * 应用模型装载后的初始相机位姿。
   * @param root 模型根节点
   */
  private applyInitialPose(root: THREE.Object3D): void {
    const core = this.core
    if (core === null) return
    const camera = defaultCameraOf(this.config.cameras)
    if (camera === null) {
      frameObject(core, root, this.config.model.autoRotate)
      return
    }
    applyCameraPose(core, camera, this.modelSpan)
    core.controls.update()
  }

  /**
   * 将加载完成的模型挂载到场景并完成初始化同步。
   * @param root 模型根节点
   */
  private mountModel(root: THREE.Object3D): void {
    const core = this.core
    if (core === null) {
      disposeSceneGraph(root)
      return
    }
    this.clearModel()
    this.modelObject = root
    core.modelRoot.add(root)
    this.nodeIndex = buildNodeIndex(root)
    this.refresh()
    this.applyInitialPose(root)
    this.on.modelNodes(this.nodeIndex.namedNodes)
    this.on.status('ready', '')
    this.emitCamera()
  }

  /** 卸载当前模型并清理关联索引与资源。 */
  private clearModel(): void {
    this.isolation.restore()
    this.modelEffects.clear()
    this.on.modelAnimations?.([])
    this.layers?.parts.dispose()
    if (this.core !== null) {
      this.core.releaseAutoFrame()
      disposeSceneGraph(this.core.modelRoot)
    }
    this.modelObject = null
    this.nodeIndex = EMPTY_NODE_INDEX
    this.modelSpan = 0
    this.helpers?.scale.setScalar(1)
    this.syncFrame()
    this.applySelectionHighlight()
  }

  /**
   * 清理模型并向宿主报告错误状态。
   * @param message 错误提示文案
   */
  private fail(message: string): void {
    this.clearModel()
    this.on.modelNodes([])
    this.on.status('error', message)
  }

  /**
   * 驱动渲染循环单帧更新。
   * @param now 动画帧时间戳
   */
  private readonly tick = (now: number): void => {
    const core = this.core
    if (core === null) return
    const delta = this.clock.tick(now)
    this.layers?.update(delta, core.camera)
    if (delta > 0) this.modelEffects.update(delta)
    this.advanceRoam(delta * MS_PER_S, core)
    this.flight.advance(delta * MS_PER_S)
    this.gameNavigation?.advance(delta)
    const height = this.container.clientHeight
    if (height > 0) this.picks?.updateForCamera(core.camera, height)
    renderScene(core, this.layers?.root ?? null)
    this.frameHandle = requestAnimationFrame(this.tick)
  }

  /** 按宿主容器尺寸调整渲染视口大小。 */
  private readonly measure = (): void => {
    if (this.core === null) return
    resizeScene(
      this.core,
      this.container.clientWidth,
      this.container.clientHeight,
    )
  }

  /** 轨道控制结束时同步最新相机位姿给宿主。 */
  private readonly onControlsEnd = (): void => {
    this.emitCamera()
  }

  /** 轨道控制开始时停止自动漫游与飞行过渡。 */
  private readonly onControlsStart = (): void => {
    this.stopRoamPreview()
    this.flight.cancel()
  }

  /**
   * 处理画布指针按下事件并初始化点击或框选状态。
   * @param event 指针事件
   */
  private readonly onPointerDown = (event: PointerEvent): void => {
    this.stopRoamPreview()
    this.flight.cancel()
    this.shiftSelectingPartNodes = false
    if (this.navigationMode === 'game') {
      this.downValid = false
      return
    }
    if (this.canShiftSelectPartNodes() && this.marquee?.down(event) === true) {
      this.shiftSelectingPartNodes = true
      this.setOrbitEnabled(false)
      this.downValid = true
      this.downX = event.clientX
      this.downY = event.clientY
      return
    }
    this.downValid = event.button === 0
    this.downX = event.clientX
    this.downY = event.clientY
  }

  /**
   * 处理画布指针移动事件以更新框选区域。
   * @param event 指针事件
   */
  private readonly onPointerMove = (event: PointerEvent): void => {
    this.marquee?.move(event)
  }

  /**
   * 设置轨道控制器启用状态。
   * @param enabled 是否启用
   */
  private setOrbitEnabled(enabled: boolean): void {
    if (this.core !== null) this.core.controls.enabled = enabled
  }

  /** 判断当前导航模式是否允许启用轨道控制。 */
  private orbitAllowed(): boolean {
    return this.navigationMode === 'orbit'
  }

  /**
   * 结算框选区域命中的模型节点并回调宿主。
   * @param rect 屏幕框选矩形
   */
  private finishMarquee(rect: ScreenRect): void {
    const core = this.core
    const root = this.modelObject
    if (core === null || root === null) return
    core.camera.updateMatrixWorld()
    root.updateMatrixWorld(true)
    const viewport = core.renderer.domElement.getBoundingClientRect()
    const names = nodeNamesInRect(root, rect, core.camera, viewport)
    if (names.length > 0) this.on.marqueeNodes(names)
  }

  /**
   * 处理画布指针抬起事件并区分框选与点击。
   * @param event 指针事件
   */
  private readonly onPointerUp = (event: PointerEvent): void => {
    const shiftSelectingPartNodes = this.shiftSelectingPartNodes
    this.shiftSelectingPartNodes = false
    if (this.marquee?.up(event) === true) {
      this.downValid = false
      this.setOrbitEnabled(this.orbitAllowed())
      return
    }
    this.setOrbitEnabled(this.orbitAllowed())
    if (!this.downValid || event.button !== 0) return
    this.downValid = false
    const moved = Math.hypot(
      event.clientX - this.downX,
      event.clientY - this.downY,
    )
    if (moved > CLICK_DRAG_THRESHOLD_PX) return
    this.handleClick(event.clientX, event.clientY, shiftSelectingPartNodes)
  }

  /** 处理指针取消事件并复位交互状态。 */
  private readonly onPointerCancel = (): void => {
    this.downValid = false
    this.shiftSelectingPartNodes = false
    this.marquee?.cancel()
    this.setOrbitEnabled(this.orbitAllowed())
  }

  /** 判断当前是否允许按住 Shift 追加选择部件节点。 */
  private canShiftSelectPartNodes(): boolean {
    return this.pickMode === null && this.selection?.kind === 'parts'
  }

  /**
   * 执行视口点击拾取并分派给对应模式处理。
   * @param clientX 点击屏幕横坐标
   * @param clientY 点击屏幕纵坐标
   * @param shiftSelectingPartNodes 是否追加选择部件节点
   */
  private handleClick(
    clientX: number,
    clientY: number,
    shiftSelectingPartNodes = false,
  ): void {
    const core = this.core
    if (core === null) return
    const rect = core.renderer.domElement.getBoundingClientRect()
    const ndc = ndcFromClient(rect, clientX, clientY)
    if (ndc === null) return
    core.camera.updateMatrixWorld()
    this.modelObject?.updateMatrixWorld(true)
    this.raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), core.camera)
    if (shiftSelectingPartNodes) return this.pickPartNode()
    if (this.pickMode === 'node') return this.pickNode()
    if (this.pickMode === 'position') return this.pickPosition()
    this.pickEntity()
  }

  /** 拾取点击命中的模型节点名并回调宿主。 */
  private pickNode(): void {
    const hit = this.firstModelHit()
    if (hit === null) return
    const name = nearestNamedName(hit.object)
    if (name !== '') this.on.pickNode(name)
  }

  /** 拾取点击命中的模型节点并作为追加节点回调宿主。 */
  private pickPartNode(): void {
    const hit = this.firstModelHit()
    if (hit === null) return
    const name = nearestNamedName(hit.object)
    if (name !== '') this.on.marqueeNodes([name])
  }

  /** 拾取点击对应的世界坐标，未命中模型时投影到参考地面。 */
  private pickPosition(): void {
    const hit = this.firstModelHit()
    if (hit !== null) {
      this.on.pickPosition([hit.point.x, hit.point.y, hit.point.z])
      return
    }
    const point = new THREE.Vector3()
    const ground = new THREE.Plane(GROUND_NORMAL, -this.coordOrigin[1])
    if (this.raycaster.ray.intersectPlane(ground, point) === null) return
    this.on.pickPosition([point.x, point.y, point.z])
  }

  /** 点选场景中的标记或模型部件并通知宿主。 */
  private pickEntity(): void {
    const marker = this.picks?.raycast(this.raycaster) ?? null
    if (marker !== null) {
      this.on.select(marker)
      return
    }
    const hit = this.firstModelHit()
    const partId =
      hit === null ? '' : partIdOfObject(hit.object, this.config.parts)
    this.on.select(partId === '' ? null : { kind: 'parts', id: partId })
  }

  /** 获取当前射线命中的首个可见模型交点。 */
  private firstModelHit(): THREE.Intersection | null {
    const model = this.modelObject
    if (model === null) return null
    return (
      this.raycaster
        .intersectObject(model, true)
        .find((hit) => isVisibleInTree(hit.object)) ?? null
    )
  }
}
