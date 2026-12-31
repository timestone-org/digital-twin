/** @fileoverview 三维视口的游戏式导航控制器，支持指针锁定转向与键盘六向移动。 */
import type { TwinNavigationMode } from '@dt/twin-config'
import * as THREE from 'three'

import type { SceneCore } from './sceneCore'

// 游戏式移动支持的键盘按键码列表
const MOVE_CODES = [
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'Space',
  'ShiftLeft',
  'ShiftRight',
] as const
/** 支持的移动按键码联合类型。 */
type MoveCode = (typeof MOVE_CODES)[number]

const LOOK_SENSITIVITY = 0.002 // 鼠标转向灵敏度系数
const LOOK_RESPONSE = 18 // 视角平滑响应系数
const MOVE_RESPONSE = 10 // 移动平滑响应系数
const MOVE_SPEED_RATIO = 0.22 // 移动速度相对模型跨度比例
const MIN_MOVE_SPEED = 0.5 // 最小移动速度
const MIN_FOCUS_DISTANCE = 0.1 // 最小注视目标距离
const MAX_PITCH = Math.PI / 2 - 0.02 // 最大俯仰角限制（弧度）
const VELOCITY_EPSILON_SQ = 1e-6 // 速度归零阈值平方
const ANGLE_EPSILON = 1e-4 // 角度收敛阈值

/** 游戏式导航控制器初始化选项。 */
export interface GameNavigationOptions {
  core: SceneCore
  surface: HTMLElement
  /** 获取场景模型包围盒对角线长度的函数。 */
  span: () => number
}

/**
 * 判断按键码是否为受支持的移动键。
 * @param code 键盘按键码
 */
function isMoveCode(code: string): code is MoveCode {
  return MOVE_CODES.some((item) => item === code)
}

/**
 * 计算基于帧间隔的平滑响应插值因子。
 * @param response 响应速率系数
 * @param deltaS 帧间隔秒数
 */
function responseFactor(response: number, deltaS: number): number {
  return 1 - Math.exp(-response * Math.max(0, deltaS))
}

/**
 * 将俯仰角限制在允许范围内。
 * @param value 原始俯仰角（弧度）
 */
function clampedPitch(value: number): number {
  return Math.max(-MAX_PITCH, Math.min(MAX_PITCH, value))
}

/** 游戏式相机导航控制器，可在轨道模式与自由漫游模式间切换。 */
export class GameNavigationControls {
  private readonly core: SceneCore
  private readonly surface: HTMLElement
  private readonly span: () => number
  private readonly pressed = new Set<MoveCode>()
  private readonly velocity = new THREE.Vector3()
  private readonly desired = new THREE.Vector3()
  private readonly forward = new THREE.Vector3()
  private readonly right = new THREE.Vector3()
  private readonly direction = new THREE.Vector3()
  private mode: TwinNavigationMode = 'orbit'
  private yaw = 0
  private pitch = 0
  private targetYaw = 0
  private targetPitch = 0
  private focusDistance = 1
  private orbitAutoRotate = false
  private lookDirty = false
  private interacting = false
  private attached = false
  private disposed = false

  /**
   * 初始化游戏式导航控制器。
   * @param options 控制器配置选项
   */
  constructor(options: GameNavigationOptions) {
    this.core = options.core
    this.surface = options.surface
    this.span = options.span
  }

  /**
   * 切换导航操控模式并在切回轨道模式时清理锁定与惯性。
   * @param mode 目标导航模式
   */
  setMode(mode: TwinNavigationMode): void {
    if (this.disposed || mode === this.mode) return
    this.mode = mode
    this.core.controls.enabled = mode === 'orbit'
    this.surface.style.cursor = mode === 'game' ? 'crosshair' : ''
    if (mode === 'game') {
      this.attach()
      this.orbitAutoRotate = this.core.controls.autoRotate
      this.core.controls.autoRotate = false
      this.flushOrbitMomentum()
      this.syncFromCamera()
      return
    }
    this.core.controls.autoRotate = this.orbitAutoRotate
    this.clearMotion()
    if (document.pointerLockElement === this.surface) {
      document.exitPointerLock()
    }
    this.finishInteraction()
    this.detach()
  }

  /**
   * 按帧间隔推进视角与移动状态，返回位姿是否发生变化。
   * @param deltaS 帧间隔秒数
   */
  advance(deltaS: number): boolean {
    if (this.disposed || this.mode !== 'game') return false
    const looked = this.advanceLook(deltaS)
    const moved = this.advanceMove(deltaS)
    if (!this.isLocked() && !this.lookDirty && this.velocity.lengthSq() === 0) {
      this.finishInteraction()
    }
    return looked || moved
  }

  /** 销毁控制器并释放事件监听与指针锁定状态。 */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.detach()
    this.clearMotion()
    if (document.pointerLockElement === this.surface) {
      document.exitPointerLock()
    }
    this.core.controls.enabled = true
    if (this.mode === 'game') {
      this.core.controls.autoRotate = this.orbitAutoRotate
    }
    this.surface.style.cursor = ''
    this.finishInteraction()
  }

  /** 绑定鼠标、指针锁定与键盘事件监听。 */
  private attach(): void {
    if (this.attached) return
    this.attached = true
    this.surface.addEventListener('pointerdown', this.onPointerDown)
    document.addEventListener('pointerlockchange', this.onPointerLockChange)
    document.addEventListener('mousemove', this.onMouseMove)
    document.addEventListener('visibilitychange', this.onVisibilityChange)
    window.addEventListener('keydown', this.onKeyDown)
    window.addEventListener('keyup', this.onKeyUp)
    window.addEventListener('blur', this.onBlur)
  }

  /** 解绑鼠标、指针锁定与键盘事件监听。 */
  private detach(): void {
    if (!this.attached) return
    this.attached = false
    this.surface.removeEventListener('pointerdown', this.onPointerDown)
    document.removeEventListener('pointerlockchange', this.onPointerLockChange)
    document.removeEventListener('mousemove', this.onMouseMove)
    document.removeEventListener('visibilitychange', this.onVisibilityChange)
    window.removeEventListener('keydown', this.onKeyDown)
    window.removeEventListener('keyup', this.onKeyUp)
    window.removeEventListener('blur', this.onBlur)
  }

  /** 从当前相机姿态同步偏航、俯仰角与注视距离。 */
  private syncFromCamera(): void {
    this.core.camera.getWorldDirection(this.direction)
    this.pitch = Math.asin(THREE.MathUtils.clamp(this.direction.y, -1, 1))
    this.yaw = Math.atan2(-this.direction.x, -this.direction.z)
    this.targetPitch = this.pitch
    this.targetYaw = this.yaw
    this.focusDistance = Math.max(
      MIN_FOCUS_DISTANCE,
      this.core.camera.position.distanceTo(this.core.controls.target),
    )
    this.lookDirty = false
  }

  /** 结算轨道控制器的残余阻尼惯性。 */
  private flushOrbitMomentum(): void {
    const damping = this.core.controls.enableDamping
    this.core.controls.enableDamping = false
    this.core.controls.update()
    this.core.controls.enableDamping = damping
  }

  /**
   * 推进视角转向插值。
   * @param deltaS 帧间隔秒数
   */
  private advanceLook(deltaS: number): boolean {
    if (!this.lookDirty) return false
    const factor = responseFactor(LOOK_RESPONSE, deltaS)
    this.yaw += (this.targetYaw - this.yaw) * factor
    this.pitch += (this.targetPitch - this.pitch) * factor
    if (
      Math.abs(this.targetYaw - this.yaw) < ANGLE_EPSILON &&
      Math.abs(this.targetPitch - this.pitch) < ANGLE_EPSILON
    ) {
      this.yaw = this.targetYaw
      this.pitch = this.targetPitch
      this.lookDirty = false
    }
    this.core.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ')
    this.syncTarget()
    return true
  }

  /**
   * 推进键盘移动速度与相机位置更新。
   * @param deltaS 帧间隔秒数
   */
  private advanceMove(deltaS: number): boolean {
    const desired = this.desiredVelocity()
    this.velocity.lerp(desired, responseFactor(MOVE_RESPONSE, deltaS))
    if (this.velocity.lengthSq() < VELOCITY_EPSILON_SQ)
      this.velocity.set(0, 0, 0)
    if (this.velocity.lengthSq() === 0 || deltaS <= 0) return false
    this.core.camera.position.addScaledVector(this.velocity, deltaS)
    this.syncTarget()
    return true
  }

  /** 根据当前按键状态与场景体量计算目标移动速度。 */
  private desiredVelocity(): THREE.Vector3 {
    this.desired.set(0, 0, 0)
    this.core.camera.getWorldDirection(this.forward)
    this.forward.y = 0
    if (this.forward.lengthSq() > 0) this.forward.normalize()
    this.right.crossVectors(this.forward, this.core.camera.up).normalize()
    if (this.pressed.has('KeyW')) this.desired.add(this.forward)
    if (this.pressed.has('KeyS')) this.desired.sub(this.forward)
    if (this.pressed.has('KeyD')) this.desired.add(this.right)
    if (this.pressed.has('KeyA')) this.desired.sub(this.right)
    const vertical =
      Number(this.pressed.has('Space')) -
      Number(this.pressed.has('ShiftLeft') || this.pressed.has('ShiftRight'))
    this.desired.addScaledVector(this.core.camera.up, vertical)
    if (this.desired.lengthSq() > 0) {
      const speed = Math.max(MIN_MOVE_SPEED, this.span() * MOVE_SPEED_RATIO)
      this.desired.normalize().multiplyScalar(speed)
    }
    return this.desired
  }

  /** 根据相机朝向与注视距离同步轨道目标点。 */
  private syncTarget(): void {
    this.core.camera.getWorldDirection(this.direction)
    this.core.controls.target
      .copy(this.core.camera.position)
      .addScaledVector(this.direction, this.focusDistance)
  }

  /** 通知控制器交互开始。 */
  private beginInteraction(): void {
    if (this.interacting) return
    this.interacting = true
    this.core.controls.dispatchEvent({ type: 'start' })
  }

  /** 通知控制器交互结束。 */
  private finishInteraction(): void {
    if (!this.interacting) return
    this.interacting = false
    this.core.controls.dispatchEvent({ type: 'end' })
  }

  /** 清空按键集合、移动速度与转向待更新状态。 */
  private clearMotion(): void {
    this.pressed.clear()
    this.velocity.set(0, 0, 0)
    this.desired.set(0, 0, 0)
    this.lookDirty = false
  }

  /** 判断当前画布是否处于指针锁定状态。 */
  private isLocked(): boolean {
    return document.pointerLockElement === this.surface
  }

  /**
   * 处理画布左键按下以请求进入指针锁定。
   * @param event 指针事件
   */
  private readonly onPointerDown = (event: PointerEvent): void => {
    if (this.mode !== 'game' || event.button !== 0 || this.isLocked()) return
    if (typeof this.surface.requestPointerLock !== 'function') return
    this.syncFromCamera()
    const request = this.surface.requestPointerLock()
    if (request !== undefined) void request.catch(() => undefined)
  }

  /** 处理指针锁定状态变化。 */
  private readonly onPointerLockChange = (): void => {
    if (this.isLocked()) {
      this.syncFromCamera()
      this.beginInteraction()
      return
    }
    this.pressed.clear()
    if (this.velocity.lengthSq() === 0) this.finishInteraction()
  }

  /**
   * 根据鼠标移动增量更新目标转向角度。
   * @param event 鼠标事件
   */
  private readonly onMouseMove = (event: MouseEvent): void => {
    if (this.mode !== 'game' || !this.isLocked()) return
    this.targetYaw -= event.movementX * LOOK_SENSITIVITY
    this.targetPitch = clampedPitch(
      this.targetPitch - event.movementY * LOOK_SENSITIVITY,
    )
    this.lookDirty = true
  }

  /**
   * 记录按下的移动控制键。
   * @param event 键盘事件
   */
  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (this.mode !== 'game' || !this.isLocked() || !isMoveCode(event.code))
      return
    event.preventDefault()
    this.pressed.add(event.code)
    this.beginInteraction()
  }

  /**
   * 移除抬起的移动控制键。
   * @param event 键盘事件
   */
  private readonly onKeyUp = (event: KeyboardEvent): void => {
    if (!isMoveCode(event.code)) return
    this.pressed.delete(event.code)
  }

  /** 窗口失焦时清空已按下按键。 */
  private readonly onBlur = (): void => this.pressed.clear()

  /** 页面隐藏时清空已按下按键。 */
  private readonly onVisibilityChange = (): void => {
    if (document.hidden) this.pressed.clear()
  }
}
