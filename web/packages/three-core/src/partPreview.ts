/**
 * @fileoverview 弹窗里那一小块 3D：只装一个部件，自己一套场景、相机与渲染器。
 *
 * ⚠ 部件的对象是**克隆**进来的，几何与材质仍与画布上那棵模型树**共用**——所以
 * 释放时只许收自己造的那几样（灯光、控制器、渲染器），绝不能走
 * `disposeSceneGraph`：那会把主场景正在用的几何与材质一并释放，表现是大屏上
 * 那个部件整块消失，而这里已经关掉了、没有任何线索指回来。
 * ⚠ 克隆要把祖先的变换**烘进去**：`clone()` 只带自己那一层的 position/rotation，
 * 挂在别处的部件会以模型原点为准摆放，看着像「模型跑到画面外去了」。
 * ⚠ 上下文有硬上限：开一次弹窗多一个 WebGL 上下文，关掉必须 `forceContextLoss`，
 * 否则来回点几次部件之后最早的那个会被浏览器静默回收，主画布毫无征兆地黑掉。
 * ⚠ 父件带着后代一起进来时先按祖先关系去重：GLB 里子件的网格通常就挂在父件节点
 * 下面，不去重就是同一块几何重叠着画两遍，表面闪烁得像模型坏了。
 */
import * as THREE from 'three'
import {
  MIN_CAMERA_FOV,
  MAX_CAMERA_FOV,
  type TwinFocusView,
} from '@dt/twin-config'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { TransparentGeometry } from './transparentGeometry'
import {
  attachStudioEnvironment,
  configureStudioColor,
  loadStudioEnvironment,
} from './studioEnvironment'

import {
  clampPixelRatio,
  createWebGLRenderer,
  type SceneRenderer,
  type SceneRendererFactory,
} from './sceneCore'

/** 视野，与主画布同一档，换个视野会让同一个部件看着胖瘦不同。 */
const PREVIEW_FOV_DEG = 45
/** 自转速度，度/秒。慢到能看清结构，又不至于像没在动。 */
const SPIN_DEG_PER_S = 12
/** 剪裁面按部件体量给，固定值在小件上会把它整个裁掉。 */
const NEAR_RATIO = 0.01
const FAR_RATIO = 40
/** 近剪裁面的下限；再小会让深度精度不够，表面互相穿插闪烁。 */
const MIN_NEAR = 1e-3
/** 取景留白，1 = 贴边。 */
const FIT_MARGIN = 1.12
/** 取景方向，与主画布同一档，换个方向会让同一个部件看着不是同一件东西。 */
const FIT_DIRECTION: readonly [number, number, number] = [1, 0.7, 1]
/** 体量为 0 的部件（单个点）也得有个距离，否则相机与它重合。 */
const MIN_FIT_DISTANCE = 0.5
/** 可用取景的最小机位跨度。 */
const MIN_PREVIEW_VIEW_SPAN = 1e-6

export interface PartPreviewOptions {
  /** 画布挂到这里。 */
  container: HTMLElement
  /** 要展示的对象，画布上那棵模型树里的原件。 */
  objects: readonly THREE.Object3D[]
  autoRotate: boolean
  /** 世界坐标取景；缺省或 null = 自动框住部件。 */
  view?: TwinFocusView | null
  /** 编辑视角时允许右键平移。 */
  allowPan?: boolean
  /** 渲染器工厂；测试里换成 headless 替身。 */
  renderer?: SceneRendererFactory
}

export interface PartPreview {
  /** 按宿主尺寸重算相机与画布，并（在用户还没动过镜头时）重新取景。 */
  measure: (width: number, height: number) => void
  /** 推进并画一帧。 */
  frame: (deltaS: number) => void
  /** 用户接管了镜头，之后不再自动取景。 */
  releaseFraming: () => void
  /** 当前预览机位转换回世界坐标。 */
  snapshot: () => TwinFocusView
  /** 恢复默认视野并重新框住部件。 */
  frameDefault: () => void
  dispose: () => void
}

/** 半球 + 环境 + 一盏主光：够看清形体，不追求与主画布逐灯一致。 */
function createLighting(): THREE.Group {
  const group = new THREE.Group()
  group.add(new THREE.HemisphereLight(0xdfefff, 0x202634, 1.1))
  group.add(new THREE.AmbientLight(0xffffff, 0.6))
  const key = new THREE.DirectionalLight(0xffffff, 1.1)
  key.position.set(5, 8, 6)
  group.add(key)
  return group
}

/**
 * 把一个对象连同祖先的变换克隆出来。
 * ⚠ 先清掉自己那一层的变换再叠世界矩阵：不清的话它自己那一份会被算两遍。
 */
function bakedClone(source: THREE.Object3D): THREE.Object3D {
  const clone = source.clone()
  clone.position.set(0, 0, 0)
  clone.quaternion.identity()
  clone.scale.set(1, 1, 1)
  source.updateWorldMatrix(true, false)
  clone.applyMatrix4(source.matrixWorld)
  return clone
}

function isMesh(object: THREE.Object3D): object is THREE.Mesh {
  return object instanceof THREE.Mesh
}

/**
 * 舞台分两层：外层 `pivot` 只管自转，内层 `content` 装克隆件并负责居中。
 * ⚠ 同一层既居中又自转的话，转轴是模型原点而不是部件中心，部件会画着圈甩出画面。
 */
function createStage(objects: readonly THREE.Object3D[]): {
  pivot: THREE.Group
  content: THREE.Group
} {
  const pivot = new THREE.Group()
  const content = new THREE.Group()
  for (const object of dropNestedObjects(objects))
    content.add(bakedClone(object))
  pivot.add(content)
  return { pivot, content }
}

function sortPreviewGeometry(root: THREE.Object3D): TransparentGeometry[] {
  const sorting: TransparentGeometry[] = []
  root.traverse((object) => {
    if (!isMesh(object)) return
    const mesh = object
    const materials = Array.isArray(mesh.material)
      ? mesh.material
      : [mesh.material]
    const needsSorting = materials.some(
      (material) => material.transparent && material.forceSinglePass,
    )
    if (needsSorting && TransparentGeometry.supports(mesh))
      sorting.push(new TransparentGeometry(mesh))
  })
  return sorting
}

/** 这个对象的某个祖先也在清单里吗。 */
function hasAncestorIn(
  object: THREE.Object3D,
  all: ReadonlySet<THREE.Object3D>,
): boolean {
  let cursor = object.parent
  while (cursor !== null) {
    if (all.has(cursor)) return true
    cursor = cursor.parent
  }
  return false
}

/**
 * 丢掉重复的、以及祖先已经在清单里的对象。
 * ⚠ 父件与子件在 GLB 里常常就是同一棵树上的两层：两份一起克隆进来，同一块几何
 * 会严丝合缝地重叠着画两遍，表面互相穿插闪烁——看着像模型本身坏了，而没有任何
 * 日志指回这里。
 * @param objects 要展示的对象，可能来自一个部件与它的全部后代
 */
export function dropNestedObjects(
  objects: readonly THREE.Object3D[],
): THREE.Object3D[] {
  const all = new Set(objects)
  const kept = new Set<THREE.Object3D>()
  const out: THREE.Object3D[] = []
  for (const object of objects) {
    if (kept.has(object) || hasAncestorIn(object, all)) continue
    kept.add(object)
    out.push(object)
  }
  return out
}

/**
 * 把相机摆到「刚好装下这个部件」的距离上。
 *
 * ⚠ 不按外接球算：一台长条形的机组，外接球半径由**长度**决定，于是相机被推到
 * 很远，画面里那个部件只占中间一小块——舞台再放大也只是黑边变多。
 * ⚠ 横向按 **XZ 平面的外接半径**而不是盒宽：自转是绕竖轴转的，按盒宽贴边取景
 * 的话，长轴转到正对镜头那一刻两头会被裁掉。
 * @param camera 预览相机，`aspect` 必须已经是当前舞台的
 * @param box 已居中到原点的包围盒
 */
export function fitDistance(
  camera: THREE.PerspectiveCamera,
  box: THREE.Box3,
): number {
  const size = box.getSize(new THREE.Vector3())
  const halfFov = THREE.MathUtils.degToRad(camera.fov) / 2
  const tangent = Math.tan(halfFov)
  const direction = new THREE.Vector3(...FIT_DIRECTION).normalize()
  const sin = direction.y,
    cos = Math.hypot(direction.x, direction.z)
  const radius = Math.hypot(size.x, size.z) / 2,
    h = size.y / 2
  // 斜俯视时，设备的纵深也占屏幕高度。对旋转包围圆柱分别计算四个视锥侧面的支撑距离。
  const forWidth =
    radius * Math.hypot(cos, 1 / (tangent * camera.aspect)) + h * sin
  const forHeight = Math.max(
    ...[-1, 1].map(
      (sign) =>
        radius * Math.abs(cos + (sign * sin) / tangent) +
        h * Math.abs(sin - (sign * cos) / tangent),
    ),
  )
  return Math.max(forWidth, forHeight, h / tangent) * FIT_MARGIN
}

/** 把相机摆到取景位；`box` 已居中到原点，故注视点就是原点。 */
function frameBox(
  camera: THREE.PerspectiveCamera,
  controls: OrbitControls,
  box: THREE.Box3,
): void {
  if (box.isEmpty()) return
  const distance = Math.max(fitDistance(camera, box), MIN_FIT_DISTANCE)
  camera.position
    .set(...FIT_DIRECTION)
    .normalize()
    .multiplyScalar(distance)
  controls.target.set(0, 0, 0)
  controls.update()
}

/** 把这一组对象搬到原点附近，免得相机得先飞很远才看得见。 */
function centerAt(group: THREE.Group): {
  box: THREE.Box3
  center: THREE.Vector3
} {
  const box = new THREE.Box3().setFromObject(group)
  const center = new THREE.Vector3()
  if (box.isEmpty()) return { box, center }
  box.getCenter(center)
  group.position.sub(center)
  return { box: box.translate(center.clone().negate()), center }
}

function usablePreviewView(
  view: TwinFocusView | null | undefined,
): TwinFocusView | null {
  if (view === null || view === undefined) return null
  const { position, target, fov } = view
  if (
    !position.every(Number.isFinite) ||
    !target.every(Number.isFinite) ||
    !Number.isFinite(fov) ||
    fov < MIN_CAMERA_FOV ||
    fov > MAX_CAMERA_FOV
  )
    return null
  return Math.hypot(
    position[0] - target[0],
    position[1] - target[1],
    position[2] - target[2],
  ) > MIN_PREVIEW_VIEW_SPAN
    ? view
    : null
}

function applyPreviewView(
  camera: THREE.PerspectiveCamera,
  controls: OrbitControls,
  view: TwinFocusView,
  center: THREE.Vector3,
): void {
  // ⚠ 克隆件已居中，机位与注视点必须一起平移，否则保存的角度会改变。
  camera.position.set(...view.position).sub(center)
  controls.target.set(...view.target).sub(center)
  controls.update()
}

function updateClipping(camera: THREE.PerspectiveCamera, span: number): void {
  const near = Math.max(span * NEAR_RATIO, MIN_NEAR)
  const far = Math.max(span * FAR_RATIO, camera.position.length() + span * 2)
  if (camera.near === near && camera.far === far) return
  camera.near = near
  camera.far = far
  camera.updateProjectionMatrix()
}

function attachPreviewCanvas(
  renderer: SceneRenderer,
  container: HTMLElement,
): HTMLCanvasElement {
  renderer.setPixelRatio(clampPixelRatio())
  renderer.setClearColor(0x000000, 0)
  const canvas = renderer.domElement
  canvas.style.position = 'absolute'
  canvas.style.inset = '0'
  canvas.style.width = '100%'
  canvas.style.height = '100%'
  container.append(canvas)
  return canvas
}

/**
 * 造一块只装这个部件的预览。渲染器造不出来（无 WebGL）时给 null。
 * @param options 宿主元素、要展示的对象与自转开关
 */
export function createPartPreview(
  options: PartPreviewOptions,
): PartPreview | null {
  const renderer: SceneRenderer | null = (
    options.renderer ?? createWebGLRenderer
  )()
  if (renderer === null) return null
  configureStudioColor(renderer)

  const scene = new THREE.Scene()
  const lighting = createLighting()
  const cancelEnvironment =
    renderer instanceof THREE.WebGLRenderer
      ? attachStudioEnvironment(scene, lighting, loadStudioEnvironment)
      : () => {}
  const { pivot: stage, content } = createStage(options.objects)
  const { box, center } = centerAt(content)
  const sorting = sortPreviewGeometry(stage)
  scene.add(lighting, stage)

  const view = usablePreviewView(options.view)
  const camera = new THREE.PerspectiveCamera(
    view?.fov ?? PREVIEW_FOV_DEG,
    1,
    MIN_NEAR,
    1,
  )
  const canvas = attachPreviewCanvas(renderer, options.container)

  const controls = new OrbitControls(camera, canvas)
  controls.enableDamping = true
  controls.enablePan = options.allowPan === true

  // ⚠ 真正的取景在 `measure` 里做：那时才知道舞台的宽高比，而宽高比正是
  //   「长条形部件能不能填满画面」的决定项。这里只先给一个不至于把它裁掉的距离
  if (view === null) frameBox(camera, controls, box)
  else applyPreviewView(camera, controls, view, center)

  const handle = makeHandle({
    cancelEnvironment,
    renderer,
    scene,
    camera,
    controls,
    canvas,
    stage,
    lighting,
    sorting,
    box,
    center,
    span: box.isEmpty() ? 1 : box.getSize(new THREE.Vector3()).length(),
    autoRotate: options.autoRotate,
    framing: view === null,
  })
  // 用户一碰控制器就不再自动取景：换宽高比时把他正看的角度拽走比画面小更糟
  controls.addEventListener('start', handle.releaseFraming)
  return handle
}

/** 造好之后能对外做的三件事：量尺寸、推一帧、释放。 */
interface HandleParts {
  sorting: readonly TransparentGeometry[]
  cancelEnvironment: () => void
  renderer: SceneRenderer
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  controls: OrbitControls
  canvas: HTMLCanvasElement
  stage: THREE.Group
  lighting: THREE.Group
  /** 已居中到原点的包围盒，换宽高比时按它重新取景。 */
  box: THREE.Box3
  center: THREE.Vector3
  /** 取景内容的体量，剪裁面按它给。 */
  span: number
  autoRotate: boolean
  framing: boolean
}

function makeHandle(parts: HandleParts): PartPreview {
  const { renderer, scene, camera, controls, stage } = parts
  /** 用户还没碰过镜头：换宽高比时可以替他重新取景。 */
  let framing = parts.framing
  // ⚠ 具名函数：内联箭头那个 `removeEventListener` 摘不掉，每开一次弹窗就往
  //   控制器上多留一个
  function releaseFraming(): void {
    framing = false
  }
  return {
    releaseFraming,
    snapshot: () => snapshotPreview(parts),
    frameDefault: () => {
      framing = true
      frameDefaultPreview(parts)
    },

    measure: (width, height) => {
      // ⚠ 下限取 1：宿主被折叠时 height 是 0，aspect 变 Infinity 会让投影矩阵
      //   整片 NaN，模型直接消失且控制台一声不吭
      const w = Math.max(1, Math.floor(width))
      const h = Math.max(1, Math.floor(height))
      camera.aspect = w / h
      renderer.setSize(w, h)
      // ⚠ 取景要等真实宽高比：舞台宽了，长条形的部件才填得满，否则放大弹窗
      //   只是把黑边一起放大
      if (framing) frameBox(camera, controls, parts.box)
      updateClipping(camera, parts.span)
      camera.updateProjectionMatrix()
    },

    frame: (deltaS) => {
      if (parts.autoRotate) {
        stage.rotation.y += THREE.MathUtils.degToRad(SPIN_DEG_PER_S) * deltaS
      }
      controls.update()
      updateClipping(camera, parts.span)
      renderer.render(scene, camera)
    },

    dispose: () => disposePreview(parts, releaseFraming),
  }
}

function snapshotPreview(parts: HandleParts): TwinFocusView {
  const position = parts.camera.position.clone().add(parts.center)
  const target = parts.controls.target.clone().add(parts.center)
  return {
    position: [position.x, position.y, position.z],
    target: [target.x, target.y, target.z],
    fov: parts.camera.fov,
  }
}

function frameDefaultPreview(parts: HandleParts): void {
  const { camera, controls } = parts
  const damping = controls.enableDamping
  // ⚠ 先耗尽手势余量，否则重框后下一帧又会继续旋转或平移。
  controls.enableDamping = false
  controls.update()
  controls.enableDamping = damping
  camera.fov = PREVIEW_FOV_DEG
  parts.stage.rotation.y = 0
  frameBox(camera, controls, parts.box)
  updateClipping(camera, parts.span)
  camera.updateProjectionMatrix()
}

function disposePreview(parts: HandleParts, releaseFraming: () => void): void {
  const { scene, controls, lighting, canvas, renderer } = parts
  for (const sorting of parts.sorting) sorting.dispose()
  parts.cancelEnvironment()
  scene.environment?.dispose()
  scene.environment = null
  controls.removeEventListener('start', releaseFraming)
  controls.dispose()
  // ⚠ 几何与材质仍由主场景持有，这里只释放独立灯光与渲染器。
  lighting.traverse((node) => {
    if (node instanceof THREE.Light) node.dispose()
  })
  scene.clear()
  canvas.remove()
  renderer.dispose()
  renderer.forceContextLoss()
}
