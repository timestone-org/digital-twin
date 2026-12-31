/** @fileoverview 场景、相机、渲染器与灯光的装配销毁，以及模型摆放与取景控制。 */
import type {
  TwinHorizontalSpan,
  TwinModelRef,
  TwinPose,
  Vec3,
} from '@dt/twin-config'
import { twinFrameOrigin } from '@dt/twin-config'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js'
import { CSS3DRenderer } from 'three/examples/jsm/renderers/CSS3DRenderer.js'

import { registerCoreSnapshot, unregisterCoreSnapshot } from './glCapture'
import { PanelCompositor } from './panelCompositor'
import { PanelSurface } from './panelSurface'
import {
  attachStudioEnvironment,
  configureStudioColor,
  loadStudioEnvironment,
  type EnvironmentLoader,
} from './studioEnvironment'

export const WEBGL_UNAVAILABLE_MESSAGE = // WebGL 不可用时的提示文案
  '当前环境不支持 WebGL，无法渲染 3D 模型'

const CAMERA_FOV_DEG = 45 // 默认相机垂直视野角度
const INITIAL_NEAR = 0.01 // 初始近剪裁面距离
const INITIAL_FAR = 5000 // 初始远剪裁面距离
const MAX_PIXEL_RATIO = 2 // 设备像素比上限
const INITIAL_CAMERA_POSITION: readonly [number, number, number] = [6, 5, 8] // 初始相机位置
const FRAME_DIRECTION: readonly [number, number, number] = [1, 0.7, 1] // 默认取景方向向量
const FRAME_MARGIN = 1.25 // 自动取景留白系数
const MAX_FRAMED_PEDESTAL_RATIO = 1.1 // 取景计入的底座半径上限比例
const MIN_FRAME_RADIUS = 0.5 // 最小取景半径下限
const NEAR_RATIO = 1 / 1000 // 近剪裁面相对视距比例
const FAR_FACTOR = 20 // 远剪裁面相对视距倍数
const CONTENT_FAR_RATIO = 10 // 远剪裁面相对场景体量倍数
const WHITE = 0xffffff // 灯光纯白色值
const SKY_COLOR = 0xbfe6ff // 半球灯天空色
const GROUND_COLOR = 0x0a1622 // 半球灯地面色
const HEMISPHERE_INTENSITY = 1 // 半球灯强度
const AMBIENT_INTENSITY = 0.6 // 环境光强度
const KEY_LIGHT_INTENSITY = 2.2 // 主平行光强度
const FILL_LIGHT_INTENSITY = 0.9 // 补光平行光强度

/** 场景核心依赖的渲染器接口契约。 */
export interface SceneRenderer {
  toneMapping: THREE.ToneMapping
  toneMappingExposure: number
  outputColorSpace: string
  readonly domElement: HTMLCanvasElement
  autoClear: boolean
  /** 全局剖切面列表，空数组表示不剖切。 */
  clippingPlanes: THREE.Plane[]
  render(scene: THREE.Object3D, camera: THREE.Camera): void
  setSize(width: number, height: number): void
  setPixelRatio(value: number): void
  setClearColor(color: THREE.ColorRepresentation, alpha?: number): void
  dispose(): void
  forceContextLoss(): void
}

/** 创建渲染器实例的工厂函数类型。 */
export type SceneRendererFactory = () => SceneRenderer | null

/** 场景运行核心对象集合。 */
export interface SceneCore {
  pedestalDisc: THREE.Sphere | null
  /** 跟随视口自动取景的目标配置。 */
  autoFrame: { object: THREE.Object3D; orbit: boolean } | null
  readonly releaseAutoFrame: () => void
  readonly cancelEnvironment: () => void
  readonly panelCompositor: PanelCompositor
  readonly prepareSnapshot: () => void
  readonly scene: THREE.Scene
  readonly camera: THREE.PerspectiveCamera
  readonly renderer: SceneRenderer
  readonly controls: OrbitControls
  readonly labelRenderer: CSS2DRenderer
  /** 三维空间 DOM 信息牌渲染器。 */
  readonly spatialRenderer: CSS3DRenderer
  /** 模型对象挂载根节点。 */
  readonly modelRoot: THREE.Group
}

/** 创建场景核心所需的宿主与渲染器选项。 */
export interface SceneCoreOptions {
  environmentLoader?: EnvironmentLoader
  /** 画布与覆盖层挂载的宿主元素。 */
  container: HTMLElement
  renderer: SceneRenderer
}

/** 检测当前运行环境是否支持 WebGL 上下文。 */
function hasWebGL(): boolean {
  if (typeof document === 'undefined') return false
  try {
    const probe = document.createElement('canvas')
    return (
      probe.getContext('webgl2') !== null || probe.getContext('webgl') !== null
    )
  } catch {
    return false
  }
}

/** 创建原生 WebGL 渲染器；环境不支持时返回空。 */
export const createWebGLRenderer: SceneRendererFactory = () => {
  if (!hasWebGL()) return null
  return new THREE.WebGLRenderer({ alpha: true, antialias: true })
}

/**
 * 获取并按上限夹取设备像素比。
 * @param max 像素比上限
 */
export function clampPixelRatio(max: number = MAX_PIXEL_RATIO): number {
  const ratio = typeof window === 'undefined' ? 1 : window.devicePixelRatio
  const usable = Number.isFinite(ratio) && ratio > 0 ? ratio : 1
  return Math.min(usable, max)
}

const MAX_EFFECTIVE_PIXEL_RATIO = 2.5 // 计入 CSS 缩放后的有效像素比上限

/**
 * 计算结合宿主 CSS 缩放后的有效渲染像素比。
 * @param element 渲染宿主元素
 * @param max 有效像素比上限
 */
export function effectivePixelRatio(
  element: HTMLElement | null,
  max: number = MAX_EFFECTIVE_PIXEL_RATIO,
): number {
  const base = clampPixelRatio()
  if (element === null || element.clientWidth <= 0) return base
  const rect = element.getBoundingClientRect()
  const visualScale =
    Number.isFinite(rect.width) && rect.width > 0
      ? rect.width / element.clientWidth
      : 1
  if (visualScale <= 1.05) return base
  return Math.min(max, Math.max(base, base * visualScale))
}

/**
 * 将画布或标签层设为铺满宿主并配置指针事件响应。
 * @param element 目标图层元素
 * @param interactive 是否接收指针交互
 */
function fillContainer(element: HTMLElement, interactive: boolean): void {
  element.style.position = 'absolute'
  element.style.inset = '0'
  element.style.width = '100%'
  element.style.height = '100%'
  element.style.pointerEvents = interactive ? 'auto' : 'none'
}

/**
 * 将渲染各层按顺序插入宿主现有子节点之前。
 * @param container 宿主元素
 * @param layers 按从下到上排列的图层元素
 */
function stackUnderContent(
  container: HTMLElement,
  layers: readonly HTMLElement[],
): void {
  const anchor = container.firstChild
  for (const layer of layers) container.insertBefore(layer, anchor)
}

/** 创建默认场景灯光组。 */
function createLighting(): THREE.Group {
  const group = new THREE.Group()
  group.name = 'twin-lighting'
  group.add(
    new THREE.HemisphereLight(SKY_COLOR, GROUND_COLOR, HEMISPHERE_INTENSITY),
  )
  group.add(new THREE.AmbientLight(WHITE, AMBIENT_INTENSITY))
  const key = new THREE.DirectionalLight(WHITE, KEY_LIGHT_INTENSITY)
  key.position.set(5, 8, 6)
  group.add(key)
  const fill = new THREE.DirectionalLight(WHITE, FILL_LIGHT_INTENSITY)
  fill.position.set(-6, -2, -4)
  group.add(fill)
  return group
}

/**
 * 初始化场景基础灯光与异步环境光，返回取消回调。
 * @param scene 目标场景
 * @param options 场景创建选项
 */
function setupLighting(
  scene: THREE.Scene,
  options: SceneCoreOptions,
): () => void {
  const lighting = createLighting()
  scene.add(lighting)
  const load =
    options.environmentLoader ??
    (options.renderer instanceof THREE.WebGLRenderer
      ? loadStudioEnvironment
      : null)
  return load === null
    ? () => {}
    : attachStudioEnvironment(scene, lighting, load)
}

/**
 * 创建并挂载画布、标签层、空间信息牌层与合成层。
 * @param container 宿主元素
 * @param renderer 渲染器实例
 */
function mountSurfaces(
  container: HTMLElement,
  renderer: SceneRenderer,
): Pick<SceneCore, 'labelRenderer' | 'spatialRenderer' | 'panelCompositor'> {
  const labelRenderer = new CSS2DRenderer()
  const spatialRenderer = new CSS3DRenderer()
  const panelCompositor = new PanelCompositor(renderer)
  fillContainer(panelCompositor.element, false)
  fillContainer(renderer.domElement, true)
  fillContainer(labelRenderer.domElement, false)
  fillContainer(spatialRenderer.domElement, false)
  stackUnderContent(container, [
    panelCompositor.element,
    spatialRenderer.domElement,
    renderer.domElement,
    labelRenderer.domElement,
  ])
  return { labelRenderer, spatialRenderer, panelCompositor }
}

/**
 * 装配场景、相机、控制器与各类渲染覆盖层。
 * @param options 宿主元素与渲染器配置
 */
export function createSceneCore(options: SceneCoreOptions): SceneCore {
  const { container, renderer } = options
  configureStudioColor(renderer)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(
    CAMERA_FOV_DEG,
    1,
    INITIAL_NEAR,
    INITIAL_FAR,
  )
  camera.position.set(...INITIAL_CAMERA_POSITION)

  renderer.setPixelRatio(clampPixelRatio())
  renderer.setClearColor(0x000000, 0)
  const surfaces = mountSurfaces(container, renderer)

  const controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true

  const modelRoot = new THREE.Group()
  modelRoot.name = 'twin-model-root'
  scene.add(modelRoot)
  const cancelEnvironment = setupLighting(scene, options)

  const core: SceneCore = {
    pedestalDisc: null,
    autoFrame: null,
    releaseAutoFrame: () => {
      core.autoFrame = null
    },
    cancelEnvironment,
    ...surfaces,
    prepareSnapshot: () => renderScene(core),
    scene,
    camera,
    renderer,
    controls,
    modelRoot,
  }
  controls.addEventListener('start', core.releaseAutoFrame)
  registerCoreSnapshot(core)
  return core
}

/**
 * 按宿主尺寸与可选像素比更新相机投影及全部渲染层尺寸。
 * @param core 场景核心
 * @param width 宿主宽度
 * @param height 宿主高度
 * @param pixelRatio 可选有效渲染像素比
 */
export function resizeScene(
  core: SceneCore,
  width: number,
  height: number,
  pixelRatio?: number,
): void {
  const w = Math.max(1, Math.floor(width))
  const h = Math.max(1, Math.floor(height))
  if (
    pixelRatio !== undefined &&
    Number.isFinite(pixelRatio) &&
    pixelRatio > 0
  ) {
    core.renderer.setPixelRatio(pixelRatio)
  }
  const aspectChanged = core.camera.aspect !== w / h
  core.camera.aspect = w / h
  core.camera.updateProjectionMatrix()
  if (aspectChanged && width > 0 && height > 0) refitOverview(core)
  core.renderer.setSize(w, h)
  core.labelRenderer.setSize(w, h)
  core.spatialRenderer.setSize(w, h)
  core.panelCompositor.resize(w, h)
}

/**
 * 渲染当前帧的主场景与标签、信息牌覆盖层。
 * @param core 场景核心
 * @param overlayRoot 覆盖层场景根节点
 */
export function renderScene(
  core: SceneCore,
  overlayRoot: THREE.Scene | null = null,
): void {
  core.controls.update()
  const labels = overlayRoot ?? core.scene
  core.labelRenderer.render(labels, core.camera)
  core.spatialRenderer.render(labels, core.camera)
  core.panelCompositor.render(core.scene, labels, core.camera, core.modelRoot)
}

/** 模型缩放、位置与旋转的摆放配置。 */
export type ModelPlacement = Pick<
  TwinModelRef,
  'scale' | 'position' | 'rotation'
>

/**
 * 将缩放、位置与旋转角度配置应用到模型根节点。
 * @param root 模型根对象
 * @param model 模型摆放配置
 */
export function applyModelPlacement(
  root: THREE.Object3D,
  model: ModelPlacement,
): void {
  const [rx, ry, rz] = model.rotation
  root.scale.setScalar(model.scale)
  root.position.set(...model.position)
  root.rotation.set(
    THREE.MathUtils.degToRad(rx),
    THREE.MathUtils.degToRad(ry),
    THREE.MathUtils.degToRad(rz),
  )
}

/**
 * 计算对象世界包围盒的对角线长度。
 * @param object 待测量对象
 */
export function boundingDiagonal(object: THREE.Object3D): number {
  const box = new THREE.Box3().setFromObject(object)
  return box.isEmpty() ? 0 : box.getSize(new THREE.Vector3()).length()
}

/** 计算坐标基准原点所需的配置子集。 */
export type ModelFrame = Pick<TwinModelRef, 'coordFrame' | 'position'>

/**
 * 计算模型根节点在世界空间中的基准原点。
 * @param model 基准档位与模型位置配置
 * @param root 模型根对象
 */
export function modelFrameOrigin(
  model: ModelFrame,
  root: THREE.Object3D | null,
): Vec3 {
  return twinFrameOrigin(
    model.coordFrame,
    model.position,
    root === null ? null : horizontalSpanOf(root),
  )
}

/**
 * 计算对象在世界空间水平面上的跨度范围；空对象返回空。
 * @param object 待测量对象
 */
export function horizontalSpanOf(
  object: THREE.Object3D,
): TwinHorizontalSpan | null {
  const box = new THREE.Box3().setFromObject(object)
  if (box.isEmpty()) return null
  return { minX: box.min.x, maxX: box.max.x, minZ: box.min.z, maxZ: box.max.z }
}

/**
 * 调整相机以完整框住目标对象并记录自动取景状态。
 * @param core 场景核心
 * @param object 目标三维对象
 * @param orbit 是否按环绕取景方式留边
 * @param heading 可选取景方向向量
 */
export function frameObject(
  core: SceneCore,
  object: THREE.Object3D,
  orbit = core.controls.autoRotate,
  heading?: THREE.Vector3,
): void {
  const box = new THREE.Box3().setFromObject(object)
  if (box.isEmpty()) return
  frameBox(core, box, orbit, heading)
  core.autoFrame = { object, orbit }
}

/** 包围盒取景计算得到的目标位姿与场景跨度。 */
export interface FramedPose {
  pose: TwinPose
  span: number
}

/**
 * 按当前视口比例重新执行自动取景。
 * @param core 场景核心
 */
function refitOverview(core: SceneCore): void {
  if (!core.autoFrame) return
  const { object, orbit } = core.autoFrame
  const heading = core.camera.position
    .clone()
    .sub(core.controls.target)
    .normalize()
  frameObject(core, object, orbit, heading)
}

/**
 * 同步场景底座圆盘占地范围并按需刷新自动取景。
 * @param core 场景核心
 * @param disc 底座水平外接球
 */
export function syncPedestalDisc(
  core: SceneCore,
  disc: THREE.Sphere | null,
): void {
  if (
    disc === null ? core.pedestalDisc === null : core.pedestalDisc?.equals(disc)
  )
    return
  core.pedestalDisc = disc
  refitOverview(core)
}

/** 计算包围盒取景位姿时的可选参数。 */
interface FramingOptions {
  orbit?: boolean
  heading?: THREE.Vector3 | undefined
  pedestal?: THREE.Sphere | null
}

/**
 * 计算盒体与可选圆盘沿给定法线方向的最大投影范围。
 * @param normal 投影方向法线
 * @param half 盒体半尺寸向量
 * @param disc 可选底座外接球
 */
function frontExtent(
  normal: THREE.Vector3,
  half: THREE.Vector3,
  disc?: THREE.Sphere,
): number {
  const boxExtent =
    Math.abs(normal.x) * half.x +
    Math.abs(normal.y) * half.y +
    Math.abs(normal.z) * half.z
  if (!disc) return boxExtent
  const discExtent =
    normal.dot(disc.center) + disc.radius * Math.hypot(normal.x, normal.z)
  return Math.max(boxExtent, discExtent)
}

/**
 * 计算完整容纳目标体量与留白所需的相机距离。
 * @param camera 透视相机
 * @param half 目标包围盒半尺寸
 * @param direction 取景方向向量
 * @param orbit 是否按环绕模式计算距离
 * @param disc 可选底座外接球
 */
function framingDistance(
  camera: THREE.PerspectiveCamera,
  half: THREE.Vector3,
  direction: THREE.Vector3,
  orbit: boolean,
  disc?: THREE.Sphere,
): number {
  const tanY = Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV()) / 2)
  const tanX = tanY * camera.aspect
  const radius = Math.max(
    MIN_FRAME_RADIUS,
    half.length(),
    disc ? disc.center.length() + disc.radius : 0,
  )
  if (orbit)
    return (radius * FRAME_MARGIN) / Math.sin(Math.atan(Math.min(tanX, tanY)))

  const right = new THREE.Vector3()
    .crossVectors(camera.up, direction)
    .normalize()
  const up = new THREE.Vector3().crossVectors(direction, right)
  const nearClearance = 2 * Math.max(INITIAL_NEAR, radius * NEAR_RATIO)
  let distance = Math.max(
    (MIN_FRAME_RADIUS * FRAME_MARGIN) / Math.min(tanX, tanY),
    frontExtent(direction, half, disc) + nearClearance,
  )
  for (const sign of [-1, 1]) {
    const horizontal = direction
      .clone()
      .addScaledVector(right, (sign * FRAME_MARGIN) / tanX)
    const vertical = direction
      .clone()
      .addScaledVector(up, (sign * FRAME_MARGIN) / tanY)
    distance = Math.max(
      distance,
      frontExtent(horizontal, half, disc),
      frontExtent(vertical, half, disc),
    )
  }
  return distance
}

/**
 * 计算能完整框住包围盒的目标相机位姿与内容跨度。
 * @param camera 当前透视相机
 * @param box 世界坐标包围盒
 * @param options 取景模式、方向与底座选项
 */
export function frameBoxPose(
  camera: THREE.PerspectiveCamera,
  box: THREE.Box3,
  options: FramingOptions = {},
): FramedPose | null {
  if (box.isEmpty()) return null
  const center = box.getCenter(new THREE.Vector3())
  const half = box.getSize(new THREE.Vector3()).multiplyScalar(0.5)
  const span = Math.max(half.length(), MIN_FRAME_RADIUS) * 2
  const direction =
    options.heading ?? new THREE.Vector3(...FRAME_DIRECTION).normalize()
  const disc = options.pedestal?.clone()
  if (disc) {
    disc.center.sub(center)
    disc.radius = Math.min(disc.radius, span * MAX_FRAMED_PEDESTAL_RATIO)
  }
  const distance = framingDistance(
    camera,
    half,
    direction,
    options.orbit ?? false,
    disc,
  )
  const eye = center.clone().addScaledVector(direction, distance)
  return {
    pose: {
      position: [eye.x, eye.y, eye.z],
      target: [center.x, center.y, center.z],
      fov: camera.fov,
    },
    span,
  }
}

/**
 * 将镜头定位到能够完整框住指定包围盒的位置。
 * @param core 场景核心
 * @param box 世界坐标包围盒
 * @param orbit 是否按环绕取景方式留边
 * @param heading 可选取景方向向量
 */
export function frameBox(
  core: SceneCore,
  box: THREE.Box3,
  orbit = core.controls.autoRotate,
  heading?: THREE.Vector3,
): void {
  const framed = frameBoxPose(core.camera, box, {
    orbit,
    heading,
    pedestal: core.pedestalDisc,
  })
  if (framed === null) return
  applyCameraPose(core, framed.pose, framed.span)
  core.controls.update()
}

/**
 * 将指定位姿应用到相机与轨道控制器并同步剪裁面。
 * @param core 场景核心
 * @param pose 目标相机位姿
 * @param contentSpan 场景内容参照跨度
 */
export function applyCameraPose(
  core: SceneCore,
  pose: TwinPose,
  contentSpan = 0,
): void {
  core.autoFrame = null
  core.camera.position.set(...pose.position)
  core.camera.fov = pose.fov
  core.controls.target.set(...pose.target)
  const distance = Math.hypot(
    pose.position[0] - pose.target[0],
    pose.position[1] - pose.target[1],
    pose.position[2] - pose.target[2],
  )
  applyClipPlanes(core, distance, contentSpan)
  core.camera.updateProjectionMatrix()
}

/**
 * 根据视距与场景体量更新相机近远剪裁面。
 * @param core 场景核心
 * @param distance 相机到目标点的距离
 * @param contentSpan 场景内容参照跨度
 */
function applyClipPlanes(
  core: SceneCore,
  distance: number,
  contentSpan: number,
): void {
  const usable = Number.isFinite(distance) && distance > 0 ? distance : 1
  core.camera.near = Math.max(usable * NEAR_RATIO, INITIAL_NEAR)
  core.camera.far = Math.max(
    usable * FAR_FACTOR,
    contentSpan * CONTENT_FAR_RATIO,
  )
}

/** 具有几何与材质的可渲染三维对象联合类型。 */
type Renderable = THREE.Mesh | THREE.Line | THREE.Points

/**
 * 判断对象是否为可渲染的网格、线条或点云。
 * @param object 待检查的三维对象
 */
function isRenderable(object: THREE.Object3D): object is Renderable {
  return (
    object instanceof THREE.Mesh ||
    object instanceof THREE.Line ||
    object instanceof THREE.Points
  )
}

/**
 * 释放材质及其引用的纹理资源。
 * @param material 待释放的材质对象
 */
function disposeMaterial(material: THREE.Material): void {
  for (const key of Object.keys(material)) {
    const value = Reflect.get(material, key) as unknown
    if (value instanceof THREE.Texture) value.dispose()
  }
  material.dispose()
}

/**
 * 将单个或数组材质收集到目标集合中。
 * @param material 待收集的材质或材质数组
 * @param into 收集目标集合
 */
function collectMaterials(
  material: THREE.Material | THREE.Material[],
  into: Set<THREE.Material>,
): void {
  if (Array.isArray(material)) for (const item of material) into.add(item)
  else into.add(material)
}

/**
 * 释放对象子树中的灯光、几何、材质与贴图并清空子节点。
 * @param root 待释放的子树根节点
 */
export function disposeSceneGraph(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>()
  const materials = new Set<THREE.Material>()
  root.traverse((object) => {
    if (object instanceof THREE.Light) object.dispose()
    if (!isRenderable(object)) return
    geometries.add(object.geometry)
    collectMaterials(object.material, materials)
  })
  for (const geometry of geometries) geometry.dispose()
  for (const material of materials) disposeMaterial(material)
  root.clear()
}

/**
 * 若值为纹理对象则执行释放。
 * @param value 场景背景或环境属性
 */
function disposeIfTexture(value: THREE.Texture | THREE.Color | null): void {
  if (value instanceof THREE.Texture) value.dispose()
}

/**
 * 释放场景核心的全部渲染器、控制器、覆盖层及图形资源。
 * @param core 场景核心
 */
export function disposeScene(core: SceneCore): void {
  core.releaseAutoFrame()
  core.controls.removeEventListener('start', core.releaseAutoFrame)
  core.cancelEnvironment()
  unregisterCoreSnapshot(core)
  core.controls.dispose()
  core.panelCompositor.dispose()
  core.scene.traverse((node) => {
    if (node instanceof PanelSurface) node.dispose()
  })
  core.labelRenderer.domElement.remove()
  core.spatialRenderer.domElement.remove()
  disposeIfTexture(core.scene.environment)
  core.scene.environment = null
  disposeIfTexture(core.scene.background)
  core.scene.background = null
  disposeSceneGraph(core.scene)
  core.renderer.domElement.remove()
  core.renderer.dispose()
  core.renderer.forceContextLoss()
}
