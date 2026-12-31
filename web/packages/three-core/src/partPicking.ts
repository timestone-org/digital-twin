/** @fileoverview 视口部件点击手势判定与射线拾取工具。 */
import type { TwinPart } from '@dt/twin-config'
import * as THREE from 'three'

import { distanceResolver, type DistanceContext } from './distanceContext'
import { resolveClickGate } from './distanceRules'

export const DRAG_SLOP_PX = 4 // 判定点击与拖拽的位移像素阈值

/** 指针按下时的客户端坐标。 */
interface PointerStart {
  x: number
  y: number
}

/** 指针点击与拖拽手势判定器。 */
export class ClickGesture {
  private start: PointerStart | null = null

  /**
   * 记录指针按下起点。
   * @param event 指针按下事件
   */
  down(event: PointerEvent): void {
    this.start = { x: event.clientX, y: event.clientY }
  }

  /**
   * 判断松手事件是否构成一次点击，并清除记录的起点。
   * @param event 指针松开事件
   */
  isClick(event: PointerEvent): boolean {
    const start = this.start
    this.start = null
    if (start === null) return false
    return (
      Math.hypot(event.clientX - start.x, event.clientY - start.y) <=
      DRAG_SLOP_PX
    )
  }

  /** 清除当前手势起点。 */
  cancel(): void {
    this.start = null
  }
}

/**
 * 将指针事件坐标转换为归一化设备坐标。
 * @param event 指针事件
 * @param element 视口容器元素
 */
function ndcOf(event: PointerEvent, element: HTMLElement): THREE.Vector2 {
  const rect = element.getBoundingClientRect()
  return new THREE.Vector2(
    ((event.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
    -((event.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1,
  )
}

/**
 * 判断对象及其全部祖先节点是否均处于可见状态。
 * @param object 待检查的场景对象
 */
function isRenderable(object: THREE.Object3D): boolean {
  for (let node: THREE.Object3D | null = object; node; node = node.parent) {
    if (!node.visible) return false
  }
  return true
}

/**
 * 拾取射线命中的最近可见对象，未命中时返回 null。
 * @param event 指针事件
 * @param element 视口容器元素
 * @param camera 当前相机
 * @param root 参与拾取的场景子树根节点
 */
export function pickObject(
  event: PointerEvent,
  element: HTMLElement,
  camera: THREE.Camera,
  root: THREE.Object3D,
): THREE.Object3D | null {
  return pickIntersection(event, element, camera, root)?.object ?? null
}

/**
 * 拾取射线命中的最近可见对象及其世界交点坐标，未命中时返回 null。
 * @param event 指针事件
 * @param element 视口容器元素
 * @param camera 当前相机
 * @param root 参与拾取的场景子树根节点
 */
export function pickIntersection(
  event: PointerEvent,
  element: HTMLElement,
  camera: THREE.Camera,
  root: THREE.Object3D,
): { object: THREE.Object3D; point: THREE.Vector3 } | null {
  const raycaster = new THREE.Raycaster()
  raycaster.setFromCamera(ndcOf(event, element), camera)
  const hit = raycaster
    .intersectObject(root, true)
    .find((item) => isRenderable(item.object))
  if (hit === undefined) return null
  return { object: hit.object, point: hit.point }
}

/** 部件有效点击事件数据。 */
export interface TwinPartClick {
  partId: string
  partName: string
}

/** 视口部件点击判定结果联合类型。 */
export type PartClickOutcome =
  | { kind: 'none' }
  /** 距离过远，提示接近目标部件。 */
  | { kind: 'far'; part: TwinPart; box: THREE.Box3 | null }
  /** 处于可交互距离内的有效点击。 */
  | { kind: 'near'; part: TwinPart }

const NOTHING: PartClickOutcome = { kind: 'none' } // 未命中或被拦截时的空点击结果

/**
 * 判定一次指针松开事件命中的部件及距离交互结果。
 * @param deps 点击判定所需的事件、视口、相机、模型与部件查询依赖
 */
export function resolvePartClick(deps: {
  event: PointerEvent
  element: HTMLElement
  camera: THREE.Camera
  modelRoot: THREE.Object3D
  parts: PartClickParts
  context: DistanceContext
}): PartClickOutcome {
  const object = pickObject(
    deps.event,
    deps.element,
    deps.camera,
    deps.modelRoot,
  )
  if (object === null) return NOTHING
  const part = deps.parts.partAt(object)
  if (part === null) return NOTHING

  const center = deps.parts.centerOf(part.id)
  const gate = resolveClickGate(
    part.clickDistance,
    distanceResolver(deps.context, center, center),
  )
  if (gate === 'block') return NOTHING
  if (gate === 'approach') {
    return { kind: 'far', part, box: deps.parts.boxOf(part.id) }
  }
  return { kind: 'near', part }
}

/** 点击判定所需的部件查询能力接口。 */
export interface PartClickParts {
  partAt: (object: THREE.Object3D) => TwinPart | null
  centerOf: (partId: string) => THREE.Vector3 | null
  boxOf: (partId: string) => THREE.Box3 | null
}
