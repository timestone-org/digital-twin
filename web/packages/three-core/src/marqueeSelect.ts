/** @fileoverview 框选几何判定工具，负责计算屏幕矩形并筛选落在框内的具名模型节点。 */
import * as THREE from 'three'

/** 屏幕坐标系下的矩形区域。 */
export interface ScreenRect {
  left: number
  top: number
  width: number
  height: number
}

/**
 * 由两个端点生成规范化的屏幕矩形。
 * @param ax 起点横坐标
 * @param ay 起点纵坐标
 * @param bx 终点横坐标
 * @param by 终点纵坐标
 */
export function rectFromPoints(
  ax: number,
  ay: number,
  bx: number,
  by: number,
): ScreenRect {
  return {
    left: Math.min(ax, bx),
    top: Math.min(ay, by),
    width: Math.abs(ax - bx),
    height: Math.abs(ay - by),
  }
}

/**
 * 判断对象包围盒投影到屏幕后是否完整落在指定矩形内。
 * @param object 待判定的场景对象
 * @param rect 屏幕选择矩形
 * @param camera 当前相机
 * @param viewport 画布在屏幕上的位置与尺寸
 */
export function projectedBoxInRect(
  object: THREE.Object3D,
  rect: ScreenRect,
  camera: THREE.Camera,
  viewport: ScreenRect,
): boolean {
  const box = new THREE.Box3().setFromObject(object)
  if (box.isEmpty()) return false

  const point = new THREE.Vector3()
  for (const [x, y, z] of BOX_CORNERS) {
    point.set(
      x === 0 ? box.min.x : box.max.x,
      y === 0 ? box.min.y : box.max.y,
      z === 0 ? box.min.z : box.max.z,
    )
    if (!cornerInRect(point, rect, camera, viewport)) return false
  }
  return true
}

/**
 * 判断单个顶点投影到屏幕后是否落在指定矩形内。
 * @param point 待投影的世界坐标点
 * @param rect 屏幕选择矩形
 * @param camera 当前相机
 * @param viewport 画布在屏幕上的位置与尺寸
 */
function cornerInRect(
  point: THREE.Vector3,
  rect: ScreenRect,
  camera: THREE.Camera,
  viewport: ScreenRect,
): boolean {
  point.project(camera)
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return false
  if (point.z < -1 || point.z > 1) return false
  const screenX = viewport.left + ((point.x + 1) / 2) * viewport.width
  const screenY = viewport.top + ((1 - point.y) / 2) * viewport.height
  return (
    screenX >= rect.left &&
    screenX <= rect.left + rect.width &&
    screenY >= rect.top &&
    screenY <= rect.top + rect.height
  )
}

// 包围盒八个角点的极值组合
const BOX_CORNERS: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [0, 0, 1],
  [0, 1, 0],
  [0, 1, 1],
  [1, 0, 0],
  [1, 0, 1],
  [1, 1, 0],
  [1, 1, 1],
]

/**
 * 判断对象及其全部祖先是否均为可见状态。
 * @param object 待判定的场景对象
 */
export function isRenderable(object: THREE.Object3D): boolean {
  for (let node: THREE.Object3D | null = object; node; node = node.parent) {
    if (!node.visible) return false
  }
  return true
}

/**
 * 获取完整落在选择矩形内的具名节点名称列表，去重后按字典序排序。
 * @param root 模型根对象
 * @param rect 屏幕选择矩形
 * @param camera 当前相机
 * @param viewport 画布在屏幕上的位置与尺寸
 */
export function nodeNamesInRect(
  root: THREE.Object3D,
  rect: ScreenRect,
  camera: THREE.Camera,
  viewport: ScreenRect,
): string[] {
  const found = new Set<string>()
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return
    if (!isRenderable(object)) return
    if (!projectedBoxInRect(object, rect, camera, viewport)) return
    const name = namedAncestorOf(object)
    if (name !== '') found.add(name)
  })
  return [...found].sort()
}

/**
 * 查找对象自身或最近的非空命名祖先名称。
 * @param object 起始场景对象
 */
function namedAncestorOf(object: THREE.Object3D): string {
  for (let node: THREE.Object3D | null = object; node; node = node.parent) {
    const name = node.name.trim()
    if (name !== '') return name
  }
  return ''
}
