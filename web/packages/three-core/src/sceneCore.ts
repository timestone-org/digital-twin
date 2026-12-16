/**
 * @fileoverview 场景 / 相机 / 渲染器 / 灯光的装配与销毁，以及模型的摆放与取景。
 * ⚠ three 的 GPU 资源 GC 收不走，释放全部收口在 `disposeScene`——它是本包
 * 「卸载必须清理」这条的落点（code-style-typescript §5.2）。
 */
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

// ⚠ glCapture 对本模块只有类型依赖，这条运行时依赖不构成环
import { registerCoreSnapshot, unregisterCoreSnapshot } from './glCapture'
import { PanelCompositor } from './panelCompositor'
import { PanelSurface } from './panelSurface'
import {
  attachStudioEnvironment,
  configureStudioColor,
  loadStudioEnvironment,
  type EnvironmentLoader,
} from './studioEnvironment'

/** WebGL 不可用时的统一文案，降级提示由宿主渲染。 */
export const WEBGL_UNAVAILABLE_MESSAGE =
  '当前环境不支持 WebGL，无法渲染 3D 模型'

const CAMERA_FOV_DEG = 45
const INITIAL_NEAR = 0.01
const INITIAL_FAR = 5000
/** 像素比上限，高 DPR 屏封顶防显存撑爆 */
const MAX_PIXEL_RATIO = 2
/** 相机初始站位 */
const INITIAL_CAMERA_POSITION: readonly [number, number, number] = [6, 5, 8]
/** 取景方向 */
const FRAME_DIRECTION: readonly [number, number, number] = [1, 0.7, 1]
/** 取景留白系数 */
const FRAME_MARGIN = 1.25
/** 自动取景计入的底座半径上限，相对模型对角线。 */
const MAX_FRAMED_PEDESTAL_RATIO = 1.1
/** 空模型的取景半径下限 */
const MIN_FRAME_RADIUS = 0.5
/** 近剪裁面相对相机距离的比例 */
const NEAR_RATIO = 1 / 1000
/** 远剪裁面相对相机距离的倍数 */
const FAR_FACTOR = 20
/**
 * 远剪裁面至少要罩住的场景内容倍数（相对模型对角线）。
 * ⚠ 星空壳是对角线的 6 倍：只按相机距离算 far 的话，凑近看某个部件时
 * 星空会整片被裁掉——画面突然变成纯色底，而没有任何一处报错。
 */
const CONTENT_FAR_RATIO = 10
const WHITE = 0xffffff
/** 半球灯天空色 */
const SKY_COLOR = 0xbfe6ff
/** 半球灯地面色 */
const GROUND_COLOR = 0x0a1622
const HEMISPHERE_INTENSITY = 1
const AMBIENT_INTENSITY = 0.6
const KEY_LIGHT_INTENSITY = 2.2
const FILL_LIGHT_INTENSITY = 0.9

/**
 * 宿主用到的渲染器成员全集。
 * ⚠ 宿主只声明成本接口，用到接口外的成员即编译期报错——headless 替身与真渲染器
 * 的漂移由类型双向兜住，测试里那份不会悄悄少实现一个方法。
 */
export interface SceneRenderer {
  toneMapping: THREE.ToneMapping
  toneMappingExposure: number
  outputColorSpace: string
  readonly domElement: HTMLCanvasElement
  autoClear: boolean
  /**
   * 全局剖切面；空数组 = 不剖切。
   * ⚠ 是可写属性不是方法：three 的 `WebGLRenderer` 就是这么用的，包一层 setter
   * 会让替身与真渲染器的用法分叉。
   */
  clippingPlanes: THREE.Plane[]
  render(scene: THREE.Object3D, camera: THREE.Camera): void
  setSize(width: number, height: number): void
  setPixelRatio(value: number): void
  setClearColor(color: THREE.ColorRepresentation, alpha?: number): void
  dispose(): void
  forceContextLoss(): void
}

/** 渲染器工厂：环境不可用时返回 null。 */
export type SceneRendererFactory = () => SceneRenderer | null

export interface SceneCore {
  pedestalDisc: THREE.Sphere | null
  /** 随视口尺寸自动框住的模型；手动操作或切换机位时清除。 */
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
  /**
   * 3D 空间里的 DOM 层，信息牌用它。
   * ⚠ 与 `labelRenderer` 是两回事：那一层是屏幕空间的，元素恒定像素大小、
   * 永远正对屏幕；这一层的元素真进 3D，会随距离透视、也能摆任意朝向。
   */
  readonly spatialRenderer: CSS3DRenderer
  /** 模型挂载点：换模型只清空它，灯光与锚点层不受影响。 */
  readonly modelRoot: THREE.Group
}

export interface SceneCoreOptions {
  environmentLoader?: EnvironmentLoader
  /** canvas 与 CSS2D 标签层的宿主元素。 */
  container: HTMLElement
  renderer: SceneRenderer
}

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

/** 真 WebGL 渲染器；环境不支持（happy-dom / 老浏览器）时返回 null。 */
export const createWebGLRenderer: SceneRendererFactory = () => {
  if (!hasWebGL()) return null
  return new THREE.WebGLRenderer({ alpha: true, antialias: true })
}

/**
 * 设备像素比，按上限夹取。
 * @param max 上限，缺省 2
 */
export function clampPixelRatio(max: number = MAX_PIXEL_RATIO): number {
  const ratio = typeof window === 'undefined' ? 1 : window.devicePixelRatio
  const usable = Number.isFinite(ratio) && ratio > 0 ? ratio : 1
  return Math.min(usable, max)
}

/** 结合 CSS 缩放（如 1080p 大屏投射至 4K 屏幕）的有效渲染像素比上限。 */
const MAX_EFFECTIVE_PIXEL_RATIO = 2.5

/**
 * 结合设备像素比与宿主元素的 CSS 视觉缩放系数，避免 1080p 画布放大至 4K 时 WebGL 拉伸发糊。
 * @param element 渲染宿主元素
 * @param max 上限，缺省 2.5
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

/** 让 canvas 与标签层各自铺满宿主；标签层不吃指针事件，否则 OrbitControls 收不到拖拽。 */
function fillContainer(element: HTMLElement, interactive: boolean): void {
  element.style.position = 'absolute'
  element.style.inset = '0'
  element.style.width = '100%'
  element.style.height = '100%'
  element.style.pointerEvents = interactive ? 'auto' : 'none'
}

/**
 * 把三层画布垫在宿主**原有子节点之前**，从下到上按 `layers` 的顺序。
 *
 * ⚠ 不许改回 append：画布是运行时挂进来的，append 会让它在 DOM 里排到覆盖层
 * 之后，而同为 `z-index: auto` 的定位兄弟是按树序绘制的——吃指针的那层（canvas）
 * 就盖在视点切换、漫游控件、场景工具条上面，表现是「看得见、点不动」，
 * 而画面上一点异样都没有。
 *
 * @param container 宿主元素
 * @param layers 从下到上的各层
 */
function stackUnderContent(
  container: HTMLElement,
  layers: readonly HTMLElement[],
): void {
  // ⚠ 锚点只取一次：逐层插到同一个原有首节点之前，各层之间的先后才不会颠倒
  const anchor = container.firstChild
  for (const layer of layers) container.insertBefore(layer, anchor)
}

/** 半球 + 环境 + 主次平行光，收进一个 Group 便于整组释放。 */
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
 * 装配场景，并挂载模型、原生卡片与标签的合成层。
 * @param options 宿主元素与已造好的渲染器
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
  // 建好即进快照登记处：DOM 截图方靠它拿「先画一帧再拷」的 2D 替身，
  // 注销收在 disposeScene 里，宿主组件不用各自记着这件事
  registerCoreSnapshot(core)
  return core
}

/**
 * 按宿主尺寸重算相机与两层画布。
 * @param core 场景内核
 * @param width 宿主宽度（CSS 像素）
 * @param height 宿主高度（CSS 像素）
 * @param pixelRatio 可选有效渲染像素比（处理大屏 CSS 缩放放大到 4K）
 */
export function resizeScene(
  core: SceneCore,
  width: number,
  height: number,
  pixelRatio?: number,
): void {
  // ⚠ 下限取 1：宿主被折叠时 height 是 0，aspect 变 Infinity 会让投影矩阵整片 NaN，
  // 模型直接消失且控制台一声不吭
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
 * 渲染一帧：阻尼需要每帧 update，否则惯性停在半路。
 *
 * ⚠ 两个 CSS 渲染器只该走**覆盖层那一棵**，不该走整个 scene：它们每帧都会把
 * 传进去的树整个递归一遍、并各自再 `updateMatrixWorld` 一次，而 DOM 元素只可能
 * 挂在覆盖层里。传 scene 的话一棵几千节点的模型每帧被白走四遍，表现只是
 * 「模型一大就掉帧」，看不出是谁干的。
 * @param core 场景核心
 * @param overlayRoot 挂着 CSS2D / CSS3D 元素的那棵子树；不给就退回整个 scene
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

/**
 * 摆放三件套。⚠ 只要这三样而不是整个 `TwinModelRef`：多要一个字段就多一处
 * 「加了字段却要改调用点」，而摆放本身与素材、特效、动画毫无关系。
 */
export type ModelPlacement = Pick<
  TwinModelRef,
  'scale' | 'position' | 'rotation'
>

/**
 * 把配置里的摆放落到模型根上；旋转角配置里是度，three 要弧度。
 * @param root 模型根对象
 * @param model 归一化后的摆放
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
 * 对象包围盒的对角线长度；空包围盒返回 0。
 * @param object 要量的对象
 */
export function boundingDiagonal(object: THREE.Object3D): number {
  const box = new THREE.Box3().setFromObject(object)
  return box.isEmpty() ? 0 : box.getSize(new THREE.Vector3()).length()
}

/** 算基准原点要的两样：档位与模型原点。 */
export type ModelFrame = Pick<TwinModelRef, 'coordFrame' | 'position'>

/**
 * 模型根在世界里的基准原点。
 * ⚠ 必须在摆放落到根上之后再算：`center` 那一档取的是**世界**包围盒的中心，
 * 拿上一帧的矩阵算出来的中心差一个位移，而画面上只表现为网格偏了一点。
 * @param model 档位与模型原点
 * @param root 模型根；null = 还没装载，那时没有中心可言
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
 * 对象的世界水平跨度；空包围盒（没有几何）给 null。
 * ⚠ 给 null 而不是给一个零跨度的盒：零跨度会被当成「中心就在原点」，
 * 而调用方需要区分「量出来在原点」与「压根没量到」。
 * @param object 要量的对象
 */
export function horizontalSpanOf(
  object: THREE.Object3D,
): TwinHorizontalSpan | null {
  const box = new THREE.Box3().setFromObject(object)
  if (box.isEmpty()) return null
  return { minX: box.min.x, maxX: box.max.x, minZ: box.min.z, maxZ: box.max.z }
}

/**
 * 把相机拉到能完整看见对象的位置，并按包围盒收紧剪裁面。
 * @param core 场景内核
 * @param object 要取景的对象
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

/** 框住一个包围盒的机位，以及取景内容的体量（剪裁面按它罩住内容）。 */
export interface FramedPose {
  pose: TwinPose
  span: number
}

function refitOverview(core: SceneCore): void {
  if (!core.autoFrame) return
  const { object, orbit } = core.autoFrame
  const heading = core.camera.position
    .clone()
    .sub(core.controls.target)
    .normalize()
  frameObject(core, object, orbit, heading)
}

/** 同步舞台的实际占地，仅自动取景跟随可见底座。 */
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

interface FramingOptions {
  orbit?: boolean
  heading?: THREE.Vector3 | undefined
  pedestal?: THREE.Sphere | null
}

/** 盒体八角和水平圆盘沿给定视锥平面法线的最远投影。 */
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

/** 沿两个视野轴为模型和舞台留边，外接圆盘无需算进方形边角。 */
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
 * 算出能框住包围盒的机位，不动相机——瞬移与飞行两条路共用这一份几何。
 * @param camera 当前相机；取景距离按它的视野算
 * @param box 世界坐标下的包围盒；空盒给 null，不把镜头甩到原点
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
    // 超大装饰底座只影响自身外沿的裁切，不能把主体压成远处的一点。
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
    // ⚠ 剪裁面必须跟着包围盒走：固定的 0.01/5000 在大模型上深度精度不够，
    // 表面会互相穿插闪烁，而这既不报错也不好归因
    span,
  }
}

/**
 * 把镜头对到一个包围盒上。部件由多个对象组成，框它们要先并出一个盒。
 * @param core 场景核心
 * @param box 世界坐标下的包围盒；空盒直接返回，不把镜头甩到原点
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
 * 把一个机位落到相机与轨道中心上。
 * ⚠ 不在这里调 `controls.update()`：渲染循环每帧已经调过一次，漫游逐帧落位姿
 * 时再调一次等于把阻尼多衰减一遍，转起来会发涩。要立刻生效的调用方自己补一次。
 * @param core 场景内核
 * @param pose 机位、注视点与视野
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
  // ⚠ 剪裁面必须跟着一起换：`frameBox` 那条路会重算，这条路不算的话，
  // 相机停在初始的 0.01/5000 上——大模型上远处连同星空一起被裁掉，
  // 小模型上近处则因精度不足互相穿插闪烁
  const distance = Math.hypot(
    pose.position[0] - pose.target[0],
    pose.position[1] - pose.target[1],
    pose.position[2] - pose.target[2],
  )
  applyClipPlanes(core, distance, contentSpan)
  core.camera.updateProjectionMatrix()
}

/**
 * 按取景距离与场景内容体量定近远剪裁面。
 * @param core 场景内核
 * @param distance 相机到注视点的距离
 * @param contentSpan 场景内容的体量（模型包围盒对角线）；0 = 只按距离算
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

type Renderable = THREE.Mesh | THREE.Line | THREE.Points

function isRenderable(object: THREE.Object3D): object is Renderable {
  return (
    object instanceof THREE.Mesh ||
    object instanceof THREE.Line ||
    object instanceof THREE.Points
  )
}

/** ⚠ `Material.dispose()` 不带走贴图，而贴图槽的名字随材质类型变，只能按属性扫。 */
function disposeMaterial(material: THREE.Material): void {
  for (const key of Object.keys(material)) {
    const value = Reflect.get(material, key) as unknown
    if (value instanceof THREE.Texture) value.dispose()
  }
  material.dispose()
}

function collectMaterials(
  material: THREE.Material | THREE.Material[],
  into: Set<THREE.Material>,
): void {
  if (Array.isArray(material)) for (const item of material) into.add(item)
  else into.add(material)
}

/**
 * 逐个释放一棵对象图的灯光、几何、材质与贴图，并清空 root 的子节点。
 * @param root 要释放的子树根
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

function disposeIfTexture(value: THREE.Texture | THREE.Color | null): void {
  if (value instanceof THREE.Texture) value.dispose()
}

/**
 * 卸载收口：控制器、CSS2D 容器、场景图资源、环境贴图与渲染上下文逐个释放。
 * @param core 场景内核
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
  // ⚠ dispose 之后还要主动丢上下文：浏览器同时存活的 WebGL 上下文有硬上限，
  // 来回切大屏会让最早的那个被静默回收，表现是某张大屏毫无征兆地黑掉
  core.renderer.forceContextLoss()
}
