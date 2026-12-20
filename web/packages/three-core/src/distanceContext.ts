/** @fileoverview 构建基于相机与参考系的距离解析上下文和查询函数。 */
import type { Vec3 } from '@dt/twin-config'
import * as THREE from 'three'

import type { DistanceResolver } from './distanceRules'

/** 当前帧的相机与轨道中心取景状态。 */
export interface DistanceContext {
  cameraPosition: THREE.Vector3
  /** 轨道目标中心点。 */
  orbitTarget: THREE.Vector3
}

const SCRATCH = new THREE.Vector3() // 坐标转换复用的临时向量

/**
 * 从场景核心对象读取当前帧的距离上下文。
 * @param core 包含相机与控制器的场景核心
 */
export function distanceContextOf(core: {
  camera: THREE.Camera
  controls: { target: THREE.Vector3 }
}): DistanceContext {
  return {
    cameraPosition: core.camera.position,
    orbitTarget: core.controls.target,
  }
}

/**
 * 创建按指定参考系查询相机距离的函数。
 * @param context 当前帧取景状态
 * @param selfPosition 元素自身世界坐标
 * @param partCenter 所属部件中心世界坐标
 */
export function distanceResolver(
  context: DistanceContext,
  selfPosition: Vec3 | THREE.Vector3 | null,
  partCenter: THREE.Vector3 | null,
): DistanceResolver {
  return (ref) => {
    if (ref === 'orbit') {
      return context.cameraPosition.distanceTo(context.orbitTarget)
    }
    if (ref === 'part-center') {
      return partCenter === null
        ? null
        : context.cameraPosition.distanceTo(partCenter)
    }
    if (selfPosition === null) return null
    const point =
      selfPosition instanceof THREE.Vector3
        ? selfPosition
        : SCRATCH.set(...selfPosition)
    return context.cameraPosition.distanceTo(point)
  }
}
