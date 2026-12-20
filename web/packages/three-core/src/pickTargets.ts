/** @fileoverview 编辑视口拾取标记层与坐标、节点命中判定工具。 */
import type {
  TwinAnchor,
  TwinConfig,
  TwinFlowLink,
  TwinPart,
  Vec3,
} from '@dt/twin-config'
import * as THREE from 'three'

import { flowMidpointOf, panelPositionOf } from './distanceBasis'
import { ACCENT_COLOR_TOKEN, resolveColorSpec } from './themeColor'

/** 场景配置中可增删的实体集合名称。 */
export type TwinSceneEntityKind =
  'parts' | 'anchors' | 'cameras' | 'panels' | 'arrows' | 'flows'

/** 编辑视口支持的选中对象联合类型。 */
export type TwinSceneSelection =
  | { kind: 'model' }
  | { kind: 'viewpoints' }
  | { kind: 'roam' }
  | { kind: TwinSceneEntityKind; id: string }

/** 可通过拾取标记直接点选的四类实体类型。 */
export type TwinPickableKind = 'anchors' | 'panels' | 'arrows' | 'flows'

/** 可点选实体在世界坐标下的位置描述。 */
export interface TwinPickPoint {
  kind: TwinPickableKind
  id: string
  position: Vec3
}

/** 画布在客户端坐标系下的矩形范围。 */
export interface ViewportRect {
  left: number
  top: number
  width: number
  height: number
}

const ACCENT_FALLBACK = '#00cefc' // 主题强调色不可用时的回退色
const SPHERE_SEGMENTS_H = 12 // 拾取标记球体水平分段数
const SPHERE_SEGMENTS_V = 8 // 拾取标记球体垂直分段数
const MARKER_DIAMETER_PX = 16 // 常态拾取标记直径（像素）
const SELECTED_DIAMETER_PX = 26 // 选中拾取标记直径（像素）
const IDLE_OPACITY = 0.18 // 常态拾取标记不透明度
const SELECTED_OPACITY = 0.85 // 选中拾取标记不透明度
const MARKER_RENDER_ORDER = 980 // 常态拾取标记渲染顺序
const SELECTED_RENDER_ORDER = 990 // 选中拾取标记渲染顺序
const INITIAL_MARKER_SCALE = 0.05 // 拾取标记初始缩放系数
const MIN_CAMERA_DISTANCE = 0.001 // 相机到标记的距离下限

/** 单个拾取标记及其选中标识与渲染对象。 */
interface PickEntry {
  selection: TwinSceneSelection
  mesh: THREE.Mesh
  material: THREE.MeshBasicMaterial
}

/**
 * 判断两个场景选中对象是否指向同一目标。
 * @param left 左侧选中对象
 * @param right 右侧选中对象
 */
export function isSameSceneSelection(
  left: TwinSceneSelection | null,
  right: TwinSceneSelection | null,
): boolean {
  if (left === null || right === null) return left === right
  if (left.kind !== right.kind) return false
  const leftId = 'id' in left ? left.id : ''
  const rightId = 'id' in right ? right.id : ''
  return leftId === rightId
}

/**
 * 提取所有可见且路径有效的能量流拾取点位。
 * @param flows 能量流配置列表
 * @param anchors 锚点配置列表
 */
function flowPickPoints(
  flows: readonly TwinFlowLink[],
  anchors: readonly TwinAnchor[],
): TwinPickPoint[] {
  const found: TwinPickPoint[] = []
  for (const flow of flows) {
    if (!flow.visibility.visible) continue
    const mid = flowMidpointOf(flow, anchors)
    if (mid !== null)
      found.push({
        kind: 'flows',
        id: flow.id,
        position: [mid.x, mid.y, mid.z],
      })
  }
  return found
}

/**
 * 收集配置中全部可见可点选实体的世界坐标点位。
 * @param config 归一化后的场景配置
 */
export function entityPickPoints(config: TwinConfig): TwinPickPoint[] {
  return [
    ...config.anchors
      .filter((anchor) => anchor.visibility.visible)
      .map((anchor): TwinPickPoint => ({
        kind: 'anchors',
        id: anchor.id,
        position: anchor.position,
      })),
    ...config.panels
      .filter((panel) => panel.visibility.visible)
      .map((panel): TwinPickPoint => ({
        kind: 'panels',
        id: panel.id,
        position: panelPositionOf(panel, config.anchors),
      })),
    ...config.arrows
      .filter((arrow) => arrow.visibility.visible)
      .map((arrow): TwinPickPoint => ({
        kind: 'arrows',
        id: arrow.id,
        position: arrow.position,
      })),
    ...flowPickPoints(config.flows, config.anchors),
  ]
}

/**
 * 将客户端坐标转换为归一化设备坐标；矩形无效时返回 null。
 * @param rect 画布在客户端坐标系下的矩形
 * @param clientX 指针客户端横坐标
 * @param clientY 指针客户端纵坐标
 */
export function ndcFromClient(
  rect: ViewportRect,
  clientX: number,
  clientY: number,
): { x: number; y: number } | null {
  if (rect.width <= 0 || rect.height <= 0) return null
  return {
    x: ((clientX - rect.left) / rect.width) * 2 - 1,
    y: -((clientY - rect.top) / rect.height) * 2 + 1,
  }
}

/**
 * 判断对象及其全部祖先节点是否均可见。
 * @param object 待检查的场景对象
 */
export function isVisibleInTree(object: THREE.Object3D): boolean {
  let node: THREE.Object3D | null = object
  while (node !== null) {
    if (!node.visible) return false
    node = node.parent
  }
  return true
}

/**
 * 沿祖先链查找最近非空节点名称，未找到时返回空串。
 * @param object 起始场景对象
 */
export function nearestNamedName(object: THREE.Object3D | null): string {
  let node = object
  while (node !== null) {
    const name = node.name.trim()
    if (name !== '') return name
    node = node.parent
  }
  return ''
}

/**
 * 沿祖先链查找命中对象所属的部件 ID，未匹配时返回空串。
 * @param object 起始场景对象
 * @param parts 归一化后的部件配置列表
 */
export function partIdOfObject(
  object: THREE.Object3D | null,
  parts: readonly TwinPart[],
): string {
  let node = object
  while (node !== null) {
    const name = node.name.trim()
    const part =
      name === '' ? undefined : parts.find((item) => item.nodes.includes(name))
    if (part !== undefined) return part.id
    node = node.parent
  }
  return ''
}

/**
 * 计算指定世界坐标处每个屏幕像素对应的世界单位长度。
 * @param camera 透视相机
 * @param worldPosition 目标世界坐标
 * @param viewportHeight 视口像素高度
 */
export function worldUnitsPerPixel(
  camera: THREE.PerspectiveCamera,
  worldPosition: THREE.Vector3,
  viewportHeight: number,
): number {
  const height = Math.max(1, viewportHeight)
  const distance = Math.max(
    MIN_CAMERA_DISTANCE,
    camera.position.distanceTo(worldPosition),
  )
  const halfFov = THREE.MathUtils.degToRad(camera.fov) * 0.5
  return (2 * Math.tan(halfFov) * distance) / height
}

/** 编辑视口拾取标记图层，管理实体的拾取球体与选中反馈。 */
export class PickTargets {
  readonly group = new THREE.Group()

  private readonly host: HTMLElement | null
  private entries: PickEntry[] = []
  private geometry: THREE.SphereGeometry | null = null
  private selected: TwinSceneSelection | null = null

  /**
   * 创建拾取标记图层实例。
   * @param host 用于解析主题色变量的宿主元素
   */
  constructor(host: HTMLElement | null) {
    this.host = host
    this.group.name = 'twin-pick-targets'
  }

  /**
   * 按场景配置重建全部拾取标记。
   * @param config 归一化后的场景配置
   */
  build(config: TwinConfig): void {
    this.clear()
    const points = entityPickPoints(config)
    if (points.length === 0) return
    const geometry = new THREE.SphereGeometry(
      1,
      SPHERE_SEGMENTS_H,
      SPHERE_SEGMENTS_V,
    )
    this.geometry = geometry
    const color =
      resolveColorSpec(ACCENT_COLOR_TOKEN, this.host) ??
      new THREE.Color(ACCENT_FALLBACK)
    for (const point of points) {
      this.entries.push(this.createEntry(point, geometry, color))
    }
    this.applySelectionStyle()
  }

  /**
   * 更新当前选中实体并刷新标记高亮样式。
   * @param selection 当前选中对象，null 表示取消选中
   */
  setSelected(selection: TwinSceneSelection | null): void {
    this.selected = selection
    this.applySelectionStyle()
  }

  /**
   * 按相机距离更新全部标记缩放以维持固定屏幕尺寸。
   * @param camera 透视相机
   * @param viewportHeight 视口像素高度
   */
  updateForCamera(
    camera: THREE.PerspectiveCamera,
    viewportHeight: number,
  ): void {
    for (const entry of this.entries) {
      const unit = worldUnitsPerPixel(
        camera,
        entry.mesh.position,
        viewportHeight,
      )
      const diameter = this.isSelected(entry)
        ? SELECTED_DIAMETER_PX
        : MARKER_DIAMETER_PX
      entry.mesh.scale.setScalar(unit * diameter * 0.5)
    }
  }

  /**
   * 对拾取标记执行射线检测并返回命中的实体选中标识。
   * @param raycaster 已配置方向的射线投射器
   */
  raycast(raycaster: THREE.Raycaster): TwinSceneSelection | null {
    this.group.updateMatrixWorld(true)
    const hit = raycaster.intersectObjects(
      this.entries.map((entry) => entry.mesh),
      false,
    )[0]
    if (hit === undefined) return null
    return (
      this.entries.find((entry) => entry.mesh === hit.object)?.selection ?? null
    )
  }

  /** 释放全部拾取标记及其共享几何体资源。 */
  dispose(): void {
    this.clear()
  }

  /**
   * 判断标记条目是否处于当前选中状态。
   * @param entry 拾取标记条目
   */
  private isSelected(entry: PickEntry): boolean {
    return isSameSceneSelection(this.selected, entry.selection)
  }

  /**
   * 为单个可点选实体创建拾取标记条目并加入图层组。
   * @param point 实体世界坐标点位
   * @param geometry 共享球体几何体
   * @param color 标记基础颜色
   */
  private createEntry(
    point: TwinPickPoint,
    geometry: THREE.SphereGeometry,
    color: THREE.Color,
  ): PickEntry {
    const material = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: IDLE_OPACITY,
      depthTest: false,
      depthWrite: false,
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.position.set(...point.position)
    mesh.scale.setScalar(INITIAL_MARKER_SCALE)
    mesh.renderOrder = MARKER_RENDER_ORDER
    this.group.add(mesh)
    return { selection: { kind: point.kind, id: point.id }, mesh, material }
  }

  /** 按当前选中状态更新全部标记的不透明度与渲染顺序。 */
  private applySelectionStyle(): void {
    for (const entry of this.entries) {
      const selected = this.isSelected(entry)
      entry.material.opacity = selected ? SELECTED_OPACITY : IDLE_OPACITY
      entry.mesh.renderOrder = selected
        ? SELECTED_RENDER_ORDER
        : MARKER_RENDER_ORDER
    }
  }

  /** 移除并释放全部拾取标记及其共享几何体。 */
  private clear(): void {
    for (const entry of this.entries) {
      this.group.remove(entry.mesh)
      entry.material.dispose()
    }
    this.geometry?.dispose()
    this.geometry = null
    this.entries = []
  }
}
