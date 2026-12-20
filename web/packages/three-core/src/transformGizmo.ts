/** @fileoverview 编辑视口坐标轴手柄管理，支持锚点、信息牌和箭头的平移与旋转交互。 */
import type { Vec3 } from '@dt/twin-config'
import * as THREE from 'three'
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'

import type { SceneCore } from './sceneCore'

const GIZMO_SIZE = 0.6 // 手柄相对视口的大小

const ARROW_AXIS = new THREE.Vector3(0, 1, 0) // 箭头几何默认本地轴向

/** 支持手柄编辑的实体类别。 */
export type GizmoKind = 'anchors' | 'panels' | 'arrows'

/** 手柄编辑模式。 */
export type GizmoMode = 'translate' | 'rotate'

/** 手柄附着目标的位置与姿态。 */
export interface GizmoTarget {
  kind: GizmoKind
  id: string
  position: Vec3
  /** 箭头朝向向量，其余类别为空。 */
  direction: Vec3 | null
  /** 信息牌欧拉角（度），其余类别为空。 */
  rotation: Vec3 | null
}

/** 单次拖动产生的位置与姿态变更。 */
export interface GizmoChange {
  kind: GizmoKind
  id: string
  position: Vec3
  /** 箭头旋转后的朝向向量。 */
  direction: Vec3 | null
  /** 信息牌旋转后的欧拉角（度）。 */
  rotation: Vec3 | null
}

/** 坐标轴手柄初始化选项。 */
export interface TransformGizmoOptions {
  core: SceneCore
  /** 拖动过程中的变更回调。 */
  onChange: (change: GizmoChange) => void
  /** 单次拖动结束回调。 */
  onDragEnd: () => void
  /** 判定拖动结束后是否允许恢复轨道控制。 */
  orbitAllowed?: () => boolean
}

/** 场景坐标轴手柄控制器，负责附着、分离、交互同步与资源释放。 */
export class TransformGizmo {
  private readonly core: SceneCore
  private readonly onChange: (change: GizmoChange) => void
  private readonly onDragEnd: () => void
  private readonly orbitAllowed: () => boolean
  private readonly controls: TransformControls
  private readonly helper: THREE.Object3D
  private readonly proxy = new THREE.Object3D()
  private target: GizmoTarget | null = null
  private applying = false
  private dragging = false

  /**
   * 创建坐标轴手柄实例并挂载到场景。
   * @param options 场景核心及交互回调配置
   */
  constructor(options: TransformGizmoOptions) {
    this.core = options.core
    this.onChange = options.onChange
    this.onDragEnd = options.onDragEnd
    this.orbitAllowed = options.orbitAllowed ?? (() => true)
    this.proxy.name = 'twin-gizmo-proxy'
    this.proxy.visible = false
    this.core.scene.add(this.proxy)

    this.controls = new TransformControls(
      this.core.camera,
      this.core.renderer.domElement,
    )
    this.controls.setSize(GIZMO_SIZE)
    this.controls.addEventListener('dragging-changed', this.onDraggingChanged)
    this.controls.addEventListener('objectChange', this.onObjectChange)
    this.helper = this.controls.getHelper()
    this.helper.name = 'twin-gizmo'
    this.helper.visible = false
    this.core.scene.add(this.helper)
  }

  /** 获取手柄当前是否可见。 */
  get isShown(): boolean {
    return this.helper.visible
  }

  /** 获取用户当前是否正在拖动。 */
  get isDragging(): boolean {
    return this.dragging
  }

  /**
   * 将手柄附着到目标实体并设置操作模式。
   * @param target 目标实体信息，为空时收起手柄
   * @param mode 手柄操作模式
   */
  attach(target: GizmoTarget | null, mode: GizmoMode = 'translate'): void {
    if (this.dragging) return
    if (target === null) return this.detach()

    this.applying = true
    this.target = target
    this.proxy.position.set(...target.position)
    this.proxy.quaternion.copy(orientationOf(target))
    this.proxy.visible = true
    this.controls.setMode(mode)
    this.controls.setSpace(mode === 'rotate' ? 'local' : 'world')
    this.controls.attach(this.proxy)
    this.helper.visible = true
    this.applying = false
  }

  /** 分离并隐藏手柄。 */
  detach(): void {
    this.controls.detach()
    this.helper.visible = false
    this.proxy.visible = false
    this.target = null
  }

  /** 移除事件监听并释放手柄资源。 */
  dispose(): void {
    this.controls.removeEventListener(
      'dragging-changed',
      this.onDraggingChanged,
    )
    this.controls.removeEventListener('objectChange', this.onObjectChange)
    this.controls.detach()
    this.core.scene.remove(this.helper, this.proxy)
    this.controls.dispose()
  }

  /**
   * 处理拖动状态切换并同步轨道控制开关。
   * @param event 拖动状态变更事件
   */
  private readonly onDraggingChanged = (event: { value: unknown }): void => {
    const wasDragging = this.dragging
    this.dragging = event.value === true
    this.core.controls.enabled = !this.dragging && this.orbitAllowed()
    if (wasDragging && !this.dragging) this.onDragEnd()
  }

  /** 处理手柄变换事件并回传实体变更。 */
  private readonly onObjectChange = (): void => {
    const target = this.target
    if (this.applying || target === null) return
    const p = this.proxy.position
    const direction =
      target.direction === null ? null : axisOf(this.proxy.quaternion)
    const rotation =
      target.rotation === null ? null : eulerDegreesOf(this.proxy.quaternion)
    this.onChange({
      kind: target.kind,
      id: target.id,
      position: [p.x, p.y, p.z],
      direction,
      rotation,
    })
  }
}

/**
 * 计算实体目标姿态对应的四元数。
 * @param target 实体姿态描述
 */
function orientationOf(target: GizmoTarget): THREE.Quaternion {
  if (target.direction !== null) return directionQuaternion(target.direction)
  if (target.rotation !== null) {
    return new THREE.Quaternion().setFromEuler(eulerOf(target.rotation))
  }
  return new THREE.Quaternion()
}

/**
 * 将朝向向量转换为四元数。
 * @param direction 目标朝向向量
 */
function directionQuaternion(direction: Vec3): THREE.Quaternion {
  const quaternion = new THREE.Quaternion()
  const target = new THREE.Vector3(...direction)
  if (target.lengthSq() === 0) return quaternion
  target.normalize()
  if (target.dot(ARROW_AXIS) < -0.9999) {
    return quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI)
  }
  return quaternion.setFromUnitVectors(ARROW_AXIS, target)
}

/**
 * 从四元数提取箭头朝向向量。
 * @param quaternion 当前姿态四元数
 */
function axisOf(quaternion: THREE.Quaternion): Vec3 {
  const axis = ARROW_AXIS.clone().applyQuaternion(quaternion).normalize()
  return [axis.x, axis.y, axis.z]
}

/**
 * 将角度制欧拉角转换为弧度制欧拉对象。
 * @param rotation 角度制欧拉角
 */
function eulerOf(rotation: Vec3): THREE.Euler {
  return new THREE.Euler(
    THREE.MathUtils.degToRad(rotation[0]),
    THREE.MathUtils.degToRad(rotation[1]),
    THREE.MathUtils.degToRad(rotation[2]),
    'XYZ',
  )
}

/**
 * 从四元数提取角度制欧拉角。
 * @param quaternion 当前姿态四元数
 */
function eulerDegreesOf(quaternion: THREE.Quaternion): Vec3 {
  const euler = new THREE.Euler().setFromQuaternion(quaternion, 'XYZ')
  return [
    THREE.MathUtils.radToDeg(euler.x),
    THREE.MathUtils.radToDeg(euler.y),
    THREE.MathUtils.radToDeg(euler.z),
  ]
}
