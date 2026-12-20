/**
 * @fileoverview 验证框选几何的矩形规范化、投影包含判定、可见性过滤与节点名归集契约。
 */
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import {
  isRenderable,
  nodeNamesInRect,
  projectedBoxInRect,
  rectFromPoints,
  type ScreenRect,
} from '../src/marqueeSelect'

const VIEWPORT: ScreenRect = { left: 0, top: 0, width: 800, height: 600 } // 测试视口区域

/** 创建指向坐标原点的测试透视相机。 */
function camera(): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(45, 800 / 600, 0.1, 1000)
  cam.position.set(0, 0, 20)
  cam.lookAt(0, 0, 0)
  cam.updateMatrixWorld(true)
  return cam
}

/**
 * 创建指定名称与位置的立方体网格。
 * @param name 网格节点名称
 * @param x 水平坐标位置
 * @param size 立方体边长
 */
function boxAt(name: string, x = 0, size = 1): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(size, size, size),
    new THREE.MeshBasicMaterial(),
  )
  mesh.name = name
  mesh.position.set(x, 0, 0)
  mesh.updateMatrixWorld(true)
  return mesh
}

const WHOLE: ScreenRect = { left: 0, top: 0, width: 800, height: 600 } // 覆盖全视口的选区矩形

/** 验证起止两点规范化为正尺寸矩形的规则。 */
describe('两点定矩形', () => {
  /** 验证正向拖拽生成对应位置和尺寸的矩形。 */
  it('正着拖', () => {
    expect(rectFromPoints(10, 20, 110, 220)).toEqual({
      left: 10,
      top: 20,
      width: 100,
      height: 200,
    })
  })

  /** 验证反向拖拽同样生成非负宽高的矩形。 */
  it('反着拖也得正矩形', () => {
    expect(rectFromPoints(110, 220, 10, 20)).toEqual({
      left: 10,
      top: 20,
      width: 100,
      height: 200,
    })
  })

  /** 验证起止点重合时生成零尺寸矩形。 */
  it('原地点一下是个零尺寸的框', () => {
    expect(rectFromPoints(5, 5, 5, 5)).toEqual({
      left: 5,
      top: 5,
      width: 0,
      height: 0,
    })
  })
})

/** 验证三维对象投影完全包含判定规则。 */
describe('投影包含', () => {
  /** 验证对象投影完全位于选区内时判定命中。 */
  it('整个落在框里才算框中', () => {
    const mesh = boxAt('a')

    expect(projectedBoxInRect(mesh, WHOLE, camera(), VIEWPORT)).toBe(true)
  })

  /** 验证对象仅部分落入选区时判定未命中。 */
  it('只压住一半不算', () => {
    const mesh = boxAt('a')
    const half: ScreenRect = { left: 0, top: 0, width: 400, height: 600 }

    expect(projectedBoxInRect(mesh, half, camera(), VIEWPORT)).toBe(false)
  })

  /** 验证选区与对象投影无重叠时判定未命中。 */
  it('框在别处时不算', () => {
    const mesh = boxAt('a')
    const away: ScreenRect = { left: 700, top: 500, width: 50, height: 50 }

    expect(projectedBoxInRect(mesh, away, camera(), VIEWPORT)).toBe(false)
  })

  /** 验证无包围盒的空对象判定未命中。 */
  it('空对象没有包围盒，不算框中', () => {
    expect(
      projectedBoxInRect(new THREE.Group(), WHOLE, camera(), VIEWPORT),
    ).toBe(false)
  })

  /** 验证对象超出视锥范围时判定未命中。 */
  it('有角落在视锥外时整体不算', () => {
    const mesh = boxAt('a')
    mesh.position.set(0, 0, 30)
    mesh.updateMatrixWorld(true)

    expect(projectedBoxInRect(mesh, WHOLE, camera(), VIEWPORT)).toBe(false)
  })
})

/** 验证节点渲染可见性判定规则。 */
describe('可见性', () => {
  /** 验证自身隐藏的节点不可渲染。 */
  it('自己隐藏就不可渲染', () => {
    const mesh = boxAt('a')
    mesh.visible = false

    expect(isRenderable(mesh)).toBe(false)
  })

  /** 验证祖先节点隐藏时子节点同样不可渲染。 */
  it('祖先隐藏也不可渲染', () => {
    const group = new THREE.Group()
    const mesh = boxAt('a')
    group.add(mesh)
    group.visible = false

    expect(isRenderable(mesh)).toBe(false)
  })
})

/** 验证选区命中节点名称的收集、归属、去重与过滤规则。 */
describe('框中的节点名', () => {
  /** 验证收集选区内的具名网格名称。 */
  it('收集框里的具名网格', () => {
    const root = new THREE.Group()
    root.add(boxAt('泵'), boxAt('阀'))
    root.updateMatrixWorld(true)

    expect(nodeNamesInRect(root, WHOLE, camera(), VIEWPORT)).toEqual([
      '泵',
      '阀',
    ])
  })

  /** 验证返回结果去重并按字典序排序。 */
  it('结果去重且按字典序，选顺序不影响结果', () => {
    const root = new THREE.Group()
    root.add(boxAt('b'), boxAt('a'), boxAt('a'))
    root.updateMatrixWorld(true)

    expect(nodeNamesInRect(root, WHOLE, camera(), VIEWPORT)).toEqual(['a', 'b'])
  })

  /** 验证无名网格归属至最近的具名祖先节点。 */
  it('无名网格归到最近的具名祖先', () => {
    const root = new THREE.Group()
    const group = new THREE.Group()
    group.name = '机组'
    group.add(boxAt(''), boxAt(''))
    root.add(group)
    root.updateMatrixWorld(true)

    expect(nodeNamesInRect(root, WHOLE, camera(), VIEWPORT)).toEqual(['机组'])
  })

  /** 验证祖先链上均无名称的网格被忽略。 */
  it('一路到根都没名字的就不收', () => {
    const root = new THREE.Group()
    root.add(boxAt(''))
    root.updateMatrixWorld(true)

    expect(nodeNamesInRect(root, WHOLE, camera(), VIEWPORT)).toEqual([])
  })

  /** 验证隐藏网格不会被选区收集。 */
  it('隐藏的网格不被框中', () => {
    const root = new THREE.Group()
    const hidden = boxAt('藏起来的')
    hidden.visible = false
    root.add(boxAt('看得见的'), hidden)
    root.updateMatrixWorld(true)

    expect(nodeNamesInRect(root, WHOLE, camera(), VIEWPORT)).toEqual([
      '看得见的',
    ])
  })

  /** 验证选区未命中任何对象时返回空数组。 */
  it('框在别处时一个都不收', () => {
    const root = new THREE.Group()
    root.add(boxAt('泵'))
    root.updateMatrixWorld(true)
    const away: ScreenRect = { left: 700, top: 500, width: 50, height: 50 }

    expect(nodeNamesInRect(root, away, camera(), VIEWPORT)).toEqual([])
  })
})
