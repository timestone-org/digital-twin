/** @fileoverview 无 GPU 测试环境下的场景渲染器替身实现。 */
import * as THREE from 'three'

import type { SceneRenderer } from '../sceneCore'

/** 无头渲染器记录的单次渲染调用参数。 */
export interface HeadlessRenderCall {
  scene: THREE.Object3D
  camera: THREE.Camera
}

/** 带有调用记录与计数能力的无头渲染器接口。 */
export interface HeadlessRenderer extends SceneRenderer {
  readonly renders: HeadlessRenderCall[]
  readonly sizes: Array<{ width: number; height: number }>
  readonly pixelRatios: number[]
  disposeCount: number
  forceContextLossCount: number
}

/** 创建仅记录调用状态、不依赖 WebGL 的测试渲染器。 */
export function createHeadlessRenderer(): HeadlessRenderer {
  const canvas = document.createElement('canvas')
  return {
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1,
    outputColorSpace: THREE.SRGBColorSpace,
    domElement: canvas,
    autoClear: true,
    clippingPlanes: [],
    renders: [],
    sizes: [],
    pixelRatios: [],
    disposeCount: 0,
    forceContextLossCount: 0,
    /**
     * 记录一次渲染调用。
     * @param scene 待渲染场景对象
     * @param camera 渲染使用的相机
     */
    render(scene: THREE.Object3D, camera: THREE.Camera): void {
      this.renders.push({ scene, camera })
    },
    /**
     * 记录画布尺寸设置调用。
     * @param width 目标宽度
     * @param height 目标高度
     */
    setSize(width: number, height: number): void {
      this.sizes.push({ width, height })
    },
    /**
     * 记录像素比设置调用。
     * @param value 目标像素比
     */
    setPixelRatio(value: number): void {
      this.pixelRatios.push(value)
    },
    /** 清屏色设置占位实现。 */
    setClearColor(): void {},
    /** 累计销毁调用次数。 */
    dispose(): void {
      this.disposeCount += 1
    },
    /** 累计上下文丢失调用次数。 */
    forceContextLoss(): void {
      this.forceContextLossCount += 1
    },
  }
}
