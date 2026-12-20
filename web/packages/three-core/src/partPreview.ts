/** @fileoverview 单部件独立三维预览控制器，提供取景、旋转与交互视角管理。 */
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

const PREVIEW_FOV_DEG = 45 // 预览相机默认垂直视野角度
const SPIN_DEG_PER_S = 12 // 自动旋转角速度（度/秒）
const NEAR_RATIO = 0.01 // 近裁剪面相对内容跨度的比例
const FAR_RATIO = 40 // 远裁剪面相对内容跨度的比例
const MIN_NEAR = 1e-3 // 近裁剪面距离下限
const FIT_MARGIN = 1.12 // 自动取景留白系数
const FIT_DIRECTION: readonly [number, number, number] = [1, 0.7, 1] // 默认取景方向向量
const MIN_FIT_DISTANCE = 0.5 // 零体量部件的最小取景距离
const MIN_PREVIEW_VIEW_SPAN = 1e-6 // 有效预览机位与注视点的最小跨度

/** 创建部件独立预览所需的配置项。 */
export interface PartPreviewOptions {
  /** 预览画布挂载容器。 */
  container: HTMLElement
  /** 待预览的原始场景对象列表。 */
  objects: readonly THREE.Object3D[]
  autoRotate: boolean
  /** 初始世界坐标视角，缺省时自动取景。 */
  view?: TwinFocusView | null
  /** 是否允许右键平移镜头。 */
  allowPan?: boolean
  /** 可选的自定义渲染器工厂。 */
  renderer?: SceneRendererFactory
}

/** 部件独立预览实例对外操作接口。 */
export interface PartPreview {
  /** 更新视口尺寸并在未手动操作镜头时重新取景。 */
  measure: (width: number, height: number) => void
  /** 推进预览状态并渲染一帧。 */
  frame: (deltaS: number) => void
  /** 停止后续尺寸变更时的自动取景。 */
  releaseFraming: () => void
  /** 获取当前世界坐标预览视角快照。 */
  snapshot: () => TwinFocusView
  /** 恢复默认视野并重新框选部件。 */
  frameDefault: () => void
  /** 释放预览实例自有的渲染与场景资源。 */
  dispose: () => void
}

/** 创建部件预览所需的基础照明组。 */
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
 * 克隆场景对象并应用其世界变换。
 * @param source 原始场景对象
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

/**
 * 判断对象是否为网格实例。
 * @param object 待检查的场景对象
 */
function isMesh(object: THREE.Object3D): object is THREE.Mesh {
  return object instanceof THREE.Mesh
}

/**
 * 构建包含旋转轴与内容容器的预览舞台。
 * @param objects 待预览的原始场景对象列表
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

/**
 * 为预览子树中需要排序的透明网格创建排序资源。
 * @param root 预览舞台根节点
 */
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

/**
 * 判断对象是否存在位于指定集合中的祖先节点。
 * @param object 待检查对象
 * @param all 目标对象集合
 */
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
 * 去除重复对象以及已被祖先覆盖的后代对象。
 * @param objects 待筛选的对象列表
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
 * 计算完整容纳指定包围盒所需的相机距离。
 * @param camera 预览透视相机
 * @param box 已居中的对象包围盒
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

/**
 * 将相机定位至刚好容纳包围盒的默认取景位。
 * @param camera 预览透视相机
 * @param controls 轨道控制器
 * @param box 已居中的包围盒
 */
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

/**
 * 将对象组包围盒中心平移至世界原点并返回居中后的包围盒与原中心点。
 * @param group 待居中的内容组
 */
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

/**
 * 校验并返回可用的初始预览视角配置。
 * @param view 待校验的世界坐标视角
 */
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

/**
 * 将世界坐标视角应用到已居中的预览相机与控制器。
 * @param camera 预览透视相机
 * @param controls 轨道控制器
 * @param view 目标世界坐标视角
 * @param center 预览内容原世界中心
 */
function applyPreviewView(
  camera: THREE.PerspectiveCamera,
  controls: OrbitControls,
  view: TwinFocusView,
  center: THREE.Vector3,
): void {
  camera.position.set(...view.position).sub(center)
  controls.target.set(...view.target).sub(center)
  controls.update()
}

/**
 * 按内容跨度与相机距离更新近远裁剪面。
 * @param camera 预览透视相机
 * @param span 预览内容包围盒对角线跨度
 */
function updateClipping(camera: THREE.PerspectiveCamera, span: number): void {
  const near = Math.max(span * NEAR_RATIO, MIN_NEAR)
  const far = Math.max(span * FAR_RATIO, camera.position.length() + span * 2)
  if (camera.near === near && camera.far === far) return
  camera.near = near
  camera.far = far
  camera.updateProjectionMatrix()
}

/**
 * 配置渲染器像素比与背景并挂载画布到容器。
 * @param renderer 预览场景渲染器
 * @param container 画布挂载容器
 */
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
 * 创建单部件独立三维预览实例；无法创建渲染器时返回 null。
 * @param options 预览创建选项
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
  controls.addEventListener('start', handle.releaseFraming)
  return handle
}

/** 预览实例句柄内部持有的场景对象与配置集合。 */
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
  /** 已居中到原点的包围盒。 */
  box: THREE.Box3
  center: THREE.Vector3
  /** 预览内容包围盒跨度。 */
  span: number
  autoRotate: boolean
  framing: boolean
}

/**
 * 组装对外暴露的预览实例控制句柄。
 * @param parts 预览内部场景资源集合
 */
function makeHandle(parts: HandleParts): PartPreview {
  const { renderer, scene, camera, controls, stage } = parts
  let framing = parts.framing
  /** 停止后续尺寸变更时的自动重新取景。 */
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
      const w = Math.max(1, Math.floor(width))
      const h = Math.max(1, Math.floor(height))
      camera.aspect = w / h
      renderer.setSize(w, h)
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

/**
 * 将当前预览相机状态还原为世界坐标视角快照。
 * @param parts 预览内部场景资源集合
 */
function snapshotPreview(parts: HandleParts): TwinFocusView {
  const position = parts.camera.position.clone().add(parts.center)
  const target = parts.controls.target.clone().add(parts.center)
  return {
    position: [position.x, position.y, position.z],
    target: [target.x, target.y, target.z],
    fov: parts.camera.fov,
  }
}

/**
 * 重置预览视角至默认视野并重新框选部件。
 * @param parts 预览内部场景资源集合
 */
function frameDefaultPreview(parts: HandleParts): void {
  const { camera, controls } = parts
  const damping = controls.enableDamping
  controls.enableDamping = false
  controls.update()
  controls.enableDamping = damping
  camera.fov = PREVIEW_FOV_DEG
  parts.stage.rotation.y = 0
  frameBox(camera, controls, parts.box)
  updateClipping(camera, parts.span)
  camera.updateProjectionMatrix()
}

/**
 * 释放预览实例自有的灯光、控制器、排序与渲染器资源。
 * @param parts 预览内部场景资源集合
 * @param releaseFraming 待解绑的自动取景释放回调
 */
function disposePreview(parts: HandleParts, releaseFraming: () => void): void {
  const { scene, controls, lighting, canvas, renderer } = parts
  for (const sorting of parts.sorting) sorting.dispose()
  parts.cancelEnvironment()
  scene.environment?.dispose()
  scene.environment = null
  controls.removeEventListener('start', releaseFraming)
  controls.dispose()
  lighting.traverse((node) => {
    if (node instanceof THREE.Light) node.dispose()
  })
  scene.clear()
  canvas.remove()
  renderer.dispose()
  renderer.forceContextLoss()
}
