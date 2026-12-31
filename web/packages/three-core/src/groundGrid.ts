/** @fileoverview 运行态地面参考网格层，支持按开关创建、缩放定位与资源释放。 */
import type { Vec3 } from '@dt/twin-config'
import * as THREE from 'three'

import { resolveColorSpec } from './themeColor'

const GRID_SIZE = 40 // 地面网格基准边长
const GRID_DIVISIONS = 40 // 地面网格分格数
const GRID_OPACITY = 0.35 // 地面网格不透明度
const MIN_SCALE = 0.2 // 网格最小缩放倍数
const MAX_SCALE = 8 // 网格最大缩放倍数
const CENTER_LINE_TOKEN = '--border-strong' // 中心线主题色变量名
const LINE_TOKEN = '--border-subtle' // 普通格线主题色变量名
const CENTER_FALLBACK = 0x2c5a8a // 中心线兜底颜色值
const LINE_FALLBACK = 0x123040 // 普通格线兜底颜色值

/**
 * 解析主题色变量并在缺失时使用兜底色。
 * @param token 主题色变量名
 * @param fallback 兜底色数值
 * @param host 宿主容器元素
 */
function colorOf(
  token: string,
  fallback: number,
  host: HTMLElement | null,
): THREE.Color {
  return resolveColorSpec(token, host) ?? new THREE.Color(fallback)
}

/**
 * 按模型体量计算地面网格的缩放倍数。
 * @param span 模型包围盒对角线长度
 */
export function gridScaleFor(span: number): number {
  if (!Number.isFinite(span) || span <= 0) return 1
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, span / GRID_SIZE))
}

/** 运行态地面参考网格层。 */
export class GroundGridLayer {
  private readonly scene: THREE.Scene
  private readonly host: HTMLElement | null
  private grid: THREE.GridHelper | null = null

  /**
   * 初始化地面网格层。
   * @param scene 网格挂载场景
   * @param host 宿主容器元素
   */
  constructor(scene: THREE.Scene, host: HTMLElement | null) {
    this.scene = scene
    this.host = host
  }

  /** 当前地面网格是否处于显示挂载状态。 */
  get isShown(): boolean {
    return this.grid !== null
  }

  /**
   * 按显示开关、模型体量与基准原点同步地面网格状态。
   * @param show 是否显示地面网格
   * @param span 模型包围盒对角线长度
   * @param origin 坐标基准世界原点
   */
  sync(show: boolean, span: number, origin: Vec3): void {
    if (!show) return this.clear()
    if (this.grid === null) this.create()
    const scale = gridScaleFor(span)
    this.grid?.scale.setScalar(scale)
    this.grid?.position.set(...origin)
  }

  /** 创建地面网格对象并添加到场景中。 */
  private create(): void {
    const grid = new THREE.GridHelper(
      GRID_SIZE,
      GRID_DIVISIONS,
      colorOf(CENTER_LINE_TOKEN, CENTER_FALLBACK, this.host),
      colorOf(LINE_TOKEN, LINE_FALLBACK, this.host),
    )
    grid.name = 'twin-ground-grid'
    const material = grid.material as THREE.Material
    material.transparent = true
    material.opacity = GRID_OPACITY
    material.depthWrite = false
    this.scene.add(grid)
    this.grid = grid
  }

  /** 从场景移除地面网格并释放几何与材质。 */
  private clear(): void {
    const grid = this.grid
    if (grid === null) return
    this.scene.remove(grid)
    grid.geometry.dispose()
    ;(grid.material as THREE.Material).dispose()
    this.grid = null
  }

  /** 销毁地面网格层并释放关联资源。 */
  dispose(): void {
    this.clear()
  }
}
