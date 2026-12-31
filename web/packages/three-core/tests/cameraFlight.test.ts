/** @fileoverview 相机飞行的位姿插值、终点落位、取消、续飞、减少动态偏好与包围盒取景契约。 */
import * as THREE from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CAMERA_FLIGHT_MS, createCameraFlight } from '../src/cameraFlight'
import { createSceneCore, frameBoxPose, type SceneCore } from '../src/sceneCore'
import { createHeadlessRenderer } from '../src/testing/createHeadlessRenderer'

let container: HTMLDivElement

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
})

afterEach(() => {
  vi.restoreAllMocks()
  container.remove()
})

/** 创建用于测试的场景核心实例。 */
function mount(): SceneCore {
  return createSceneCore({ container, renderer: createHeadlessRenderer() })
}

// 目标机位配置
const DEST = {
  position: [0, 5, 10] as [number, number, number],
  target: [0, 1, 0] as [number, number, number],
  fov: 45,
}

/**
 * 模拟系统“减少动态效果”媒体查询结果。
 * @param matches 是否偏好减少动态效果
 */
function mockReducedMotion(matches: boolean): void {
  vi.spyOn(window, 'matchMedia').mockReturnValue({
    matches,
  } as MediaQueryList)
}

/** 验证相机飞行各生命周期与边界行为。 */
describe('相机飞行', () => {
  /** 验证飞行中途位姿位于起终点之间且不提前触发控制器更新。 */
  it('中途位姿在两端之间，且逐帧不调 controls.update', () => {
    const core = mount()
    const start = core.camera.position.clone()
    const update = vi.spyOn(core.controls, 'update')
    const flight = createCameraFlight()

    flight.flyTo(core, DEST, 0)
    flight.advance(CAMERA_FLIGHT_MS / 2)

    const end = new THREE.Vector3(...DEST.position)
    expect(flight.isFlying()).toBe(true)
    expect(core.camera.position.distanceTo(start)).toBeGreaterThan(0.01)
    expect(core.camera.position.distanceTo(end)).toBeGreaterThan(0.01)
    expect(update).not.toHaveBeenCalled()
  })

  /** 验证飞行结束时准确落到目标位姿并触发控制器更新。 */
  it('到时精确落在终点，并像瞬移路径一样补一次 controls.update', () => {
    const core = mount()
    const update = vi.spyOn(core.controls, 'update')
    const flight = createCameraFlight()

    flight.flyTo(core, DEST, 0)
    flight.advance(CAMERA_FLIGHT_MS / 2)
    flight.advance(CAMERA_FLIGHT_MS / 2)

    expect(flight.isFlying()).toBe(false)
    expect(core.camera.position.toArray()).toEqual(DEST.position)
    expect(core.controls.target.toArray()).toEqual(DEST.target)
    expect(update).toHaveBeenCalledTimes(1)
  })

  /** 验证取消飞行后镜头停留在当前位置不再移动。 */
  it('取消就停在原地，之后的推进一步都不再动', () => {
    const core = mount()
    const flight = createCameraFlight()

    flight.flyTo(core, DEST, 0)
    flight.advance(CAMERA_FLIGHT_MS / 2)
    const held = core.camera.position.clone()
    flight.cancel()
    flight.advance(CAMERA_FLIGHT_MS)

    expect(flight.isFlying()).toBe(false)
    expect(core.camera.position.distanceTo(held)).toBe(0)
  })

  /** 验证中途更换目标时从当前位置平滑续飞。 */
  it('半路换目标从当前位置续飞，衔接处不跳变', () => {
    const core = mount()
    const flight = createCameraFlight()

    flight.flyTo(core, DEST, 0)
    flight.advance(CAMERA_FLIGHT_MS / 2)
    const midway = core.camera.position.clone()
    flight.flyTo(core, { position: [8, 2, -4], target: [0, 0, 0], fov: 45 }, 0)

    expect(core.camera.position.distanceTo(midway)).toBe(0)
    flight.advance(1)
    expect(core.camera.position.distanceTo(midway)).toBeLessThan(0.5)
    expect(flight.isFlying()).toBe(true)
  })

  /** 验证开启减少动态偏好时直接落位而不播放过渡。 */
  it('系统偏好减少动态：不飞，直接落位', () => {
    mockReducedMotion(true)
    const core = mount()
    const flight = createCameraFlight()

    flight.flyTo(core, DEST, 0)

    expect(flight.isFlying()).toBe(false)
    expect(core.camera.position.toArray()).toEqual(DEST.position)
  })

  /** 验证空包围盒不会触发镜头移动或进入飞行状态。 */
  it('空盒不动镜头，也不进入飞行', () => {
    const core = mount()
    const start = core.camera.position.clone()
    const flight = createCameraFlight()

    flight.flyToBox(core, new THREE.Box3())

    expect(flight.isFlying()).toBe(false)
    expect(core.camera.position.distanceTo(start)).toBe(0)
  })

  /** 验证飞向包围盒时的终点与取景计算位姿一致。 */
  it('飞向包围盒：终点就是取景几何算出来的那个机位', () => {
    const core = mount()
    const box = new THREE.Box3(
      new THREE.Vector3(-1, -1, -1),
      new THREE.Vector3(1, 1, 1),
    )
    const framed = frameBoxPose(core.camera, box)
    const flight = createCameraFlight()

    flight.flyToBox(core, box)
    flight.advance(CAMERA_FLIGHT_MS)

    expect(framed).not.toBeNull()
    const landed = core.camera.position.toArray()
    const target = core.controls.target.toArray()
    for (const axis of [0, 1, 2] as const) {
      expect(landed[axis]).toBeCloseTo(framed?.pose.position[axis] ?? NaN, 6)
      expect(target[axis]).toBeCloseTo(framed?.pose.target[axis] ?? NaN, 6)
    }
  })
})
