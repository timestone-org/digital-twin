/**
 * @fileoverview 验证地面网格层的显示开关、资源释放、尺寸缩放、基准原点定位与材质属性。
 */
import type { Vec3 } from '@dt/twin-config'
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { GroundGridLayer, gridScaleFor } from '../src/groundGrid'

const GRID_NAME = 'twin-ground-grid' // 地面网格节点名称
const ORIGIN: Vec3 = [0, 0, 0] // 默认测试基准原点

/** 创建空场景与地面网格层实例。 */
function layerOf(): { scene: THREE.Scene; layer: GroundGridLayer } {
  const scene = new THREE.Scene()
  return { scene, layer: new GroundGridLayer(scene, null) }
}

/**
 * 从场景中查找地面网格辅助对象。
 * @param scene 目标场景
 */
function gridIn(scene: THREE.Scene): THREE.GridHelper | null {
  const found = scene.getObjectByName(GRID_NAME)
  return found instanceof THREE.GridHelper ? found : null
}

/** 验证地面网格的创建、显示与移除语义。 */
describe('开关', () => {
  /** 验证关闭状态下不在场景中创建网格。 */
  it('打开才建，关着不往场景里放东西', () => {
    const { scene, layer } = layerOf()

    layer.sync(false, 10, ORIGIN)

    expect(gridIn(scene)).toBeNull()
    expect(layer.isShown).toBe(false)
  })

  /** 验证开启状态下在场景中添加网格对象。 */
  it('打开后场景里有一张网格', () => {
    const { scene, layer } = layerOf()

    layer.sync(true, 10, ORIGIN)

    expect(gridIn(scene)).not.toBeNull()
    expect(layer.isShown).toBe(true)
  })

  /** 验证关闭状态会将网格节点从场景移除。 */
  it('关掉是摘下来，不是留在场景里改可见性', () => {
    const { scene, layer } = layerOf()
    layer.sync(true, 10, ORIGIN)

    layer.sync(false, 10, ORIGIN)

    expect(gridIn(scene)).toBeNull()
    expect(scene.children).toHaveLength(0)
  })

  /** 验证多次重复同步开启状态仅维护单一网格实例。 */
  it('反复打开只建一张，不叠罗汉', () => {
    const { scene, layer } = layerOf()

    layer.sync(true, 10, ORIGIN)
    layer.sync(true, 20, ORIGIN)
    layer.sync(true, 30, ORIGIN)

    expect(scene.children).toHaveLength(1)
  })
})

/** 验证地面网格关闭与销毁时的资源释放行为。 */
describe('释放', () => {
  /** 验证关闭网格时同步释放其几何与材质资源。 */
  it('关掉时几何与材质都 dispose 掉', () => {
    const { scene, layer } = layerOf()
    layer.sync(true, 10, ORIGIN)
    const grid = gridIn(scene)
    if (grid === null) throw new Error('网格没建出来')
    const geometry = vi.spyOn(grid.geometry, 'dispose')
    const material = vi.spyOn(grid.material as THREE.Material, 'dispose')

    layer.sync(false, 10, ORIGIN)

    expect(geometry).toHaveBeenCalledTimes(1)
    expect(material).toHaveBeenCalledTimes(1)
  })

  /** 验证销毁网格层时释放资源并移除节点。 */
  it('卸载时同样释放', () => {
    const { scene, layer } = layerOf()
    layer.sync(true, 10, ORIGIN)
    const grid = gridIn(scene)
    if (grid === null) throw new Error('网格没建出来')
    const geometry = vi.spyOn(grid.geometry, 'dispose')

    layer.dispose()

    expect(geometry).toHaveBeenCalledTimes(1)
    expect(gridIn(scene)).toBeNull()
  })

  /** 验证未创建网格时销毁不抛出异常。 */
  it('没建过就 dispose 不炸', () => {
    const { layer } = layerOf()

    expect(() => layer.dispose()).not.toThrow()
  })
})

/** 验证网格缩放比例随模型体量变化的规则。 */
describe('尺寸随模型体量', () => {
  /** 验证无效或非正体量使用默认缩放倍率。 */
  it('体量取不到时按 1 倍', () => {
    expect(gridScaleFor(0)).toBe(1)
    expect(gridScaleFor(Number.NaN)).toBe(1)
    expect(gridScaleFor(-5)).toBe(1)
  })

  /** 验证不同体量等比缩放且受上下限约束。 */
  it('大模型放大、小模型缩小，但都夹在上下限内', () => {
    expect(gridScaleFor(400)).toBeGreaterThan(1)
    expect(gridScaleFor(4)).toBeLessThan(1)
    expect(gridScaleFor(1e9)).toBeLessThanOrEqual(8)
    expect(gridScaleFor(1e-9)).toBeGreaterThanOrEqual(0.2)
  })

  /** 验证模型体量变化时原地更新网格缩放而不重建实例。 */
  it('体量变了缩放跟着变，不用重建', () => {
    const { scene, layer } = layerOf()
    layer.sync(true, 40, ORIGIN)
    const before = gridIn(scene)?.scale.x

    layer.sync(true, 400, ORIGIN)

    expect(gridIn(scene)?.scale.x).not.toBe(before)
    expect(scene.children).toHaveLength(1)
  })

  /** 验证无模型体量时仍按默认比例创建地面网格。 */
  it('没有模型（体量 0）时照样画', () => {
    const { scene, layer } = layerOf()

    layer.sync(true, 0, ORIGIN)

    expect(gridIn(scene)).not.toBeNull()
    expect(gridIn(scene)?.scale.x).toBe(1)
  })
})

/** 验证地面网格与基准原点的对齐行为。 */
describe('基准原点', () => {
  /** 验证网格位置对齐至指定基准原点。 */
  it('网格挪到基准原点上', () => {
    const { scene, layer } = layerOf()

    layer.sync(true, 10, [12, 3, -8])

    expect(gridIn(scene)?.position.toArray()).toEqual([12, 3, -8])
  })

  /** 验证更新基准原点仅平移位置而不重建几何。 */
  it('换基准只挪位置，不重建几何', () => {
    const { scene, layer } = layerOf()
    layer.sync(true, 10, ORIGIN)
    const geometry = gridIn(scene)?.geometry

    layer.sync(true, 10, [0, 0, -30])

    expect(gridIn(scene)?.geometry).toBe(geometry)
    expect(gridIn(scene)?.position.toArray()).toEqual([0, 0, -30])
  })
})

/** 验证地面网格材质的渲染属性。 */
describe('材质', () => {
  /** 验证网格材质为半透明且不写入深度。 */
  it('半透明且不写深度', () => {
    const { scene, layer } = layerOf()

    layer.sync(true, 10, ORIGIN)

    const material = gridIn(scene)?.material as THREE.Material
    expect(material.transparent).toBe(true)
    expect(material.depthWrite).toBe(false)
    expect(material.opacity).toBeLessThan(1)
  })
})
