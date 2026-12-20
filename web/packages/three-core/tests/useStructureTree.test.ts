/**
 * @fileoverview 验证场景结构树的构建、显隐切换、状态恢复与节点定位契约。
 */
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { CAMERA_FLIGHT_MS, createCameraFlight } from '../src/cameraFlight'
import { buildSceneTree, objectAtUid } from '../src/sceneTree'
import { createSceneCore, type SceneCore } from '../src/sceneCore'
import { createHeadlessRenderer } from '../src/testing/createHeadlessRenderer'
import { useStructureTree } from '../src/useStructureTree'

/**
 * 构造指定名称的单位立方体网格。
 * @param name 网格名称
 */
function meshNamed(name: string): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial(),
  )
  mesh.name = name
  return mesh
}

/** 构造包含分组与同级网格的两层测试模型。 */
function model(): THREE.Object3D {
  const root = new THREE.Group()
  const group = new THREE.Group()
  group.name = '机组'
  group.add(meshNamed('泵体'), meshNamed('电机'))
  root.add(group, meshNamed('底座'))
  return root
}

/**
 * 创建挂载了测试模型的场景核心与结构树控制器。
 * @param enabled 是否启用结构树构建
 */
function setup(enabled = true) {
  const container = document.createElement('div')
  document.body.append(container)
  const core: SceneCore = createSceneCore({
    container,
    renderer: createHeadlessRenderer(),
  })
  core.modelRoot.add(model())
  const flight = createCameraFlight()
  const tree = useStructureTree({
    core: () => core,
    enabled: () => enabled,
    focusBox: flight.flyToBox,
  })
  return { tree, core, flight }
}

/** 验证结构树构建条件、层级映射、面数汇总与路径标识规则。 */
describe('建树', () => {
  /** 验证禁用结构树时不构建节点列表。 */
  it('关着时不建：这是一趟完整的场景遍历', () => {
    const { tree } = setup(false)

    expect(tree.nodes.value).toEqual([])
  })

  /** 验证模型根节点本身不入树，其直接子节点作为第一层节点。 */
  it('模型根自己不入树，它的直接子节点是第一层', () => {
    const { tree } = setup()

    expect(tree.nodes.value).toHaveLength(1)
    expect(tree.nodes.value[0]?.children.map((node) => node.name)).toEqual([
      '机组',
      '底座',
    ])
  })

  /** 验证网格节点与分组节点的类型标记区分正确。 */
  it('网格与分组分得开', () => {
    const nodes = buildSceneTree(model())

    expect(nodes[0]?.isMesh).toBe(false)
    expect(nodes[1]?.isMesh).toBe(true)
  })

  /** 验证分组节点的三角面数等于其子树面数之和。 */
  it('三角面数往上累加，看得出这一支的体量', () => {
    const nodes = buildSceneTree(model())

    expect(nodes[0]?.triangles).toBeGreaterThan(0)
    expect(nodes[0]?.triangles).toBe(
      (nodes[0]?.children ?? []).reduce((sum, n) => sum + n.triangles, 0),
    )
  })

  /** 验证同名节点生成不同的路径式 uid。 */
  it('uid 是路径式的，同名节点也各不相同', () => {
    const root = new THREE.Group()
    root.add(meshNamed('阀'), meshNamed('阀'))

    const uids = buildSceneTree(root).map((node) => node.uid)

    expect(new Set(uids).size).toBe(2)
  })

  /** 验证可通过路径式 uid 精确找回对应对象。 */
  it('uid 找得回对象', () => {
    const root = model()

    expect(objectAtUid(root, '0/1')?.name).toBe('电机')
  })

  /** 验证无效或越界 uid 返回 null 且不抛错。 */
  it('uid 对不上时给 null，不抛也不乱指', () => {
    const root = model()

    expect(objectAtUid(root, '9/9')).toBeNull()
    expect(objectAtUid(root, 'a/b')).toBeNull()
  })
})

/** 验证节点显隐切换及重建时的可见性与展开态清理。 */
describe('勾选显隐', () => {
  /** 验证隐藏节点后对应场景对象不可见且记录至隐藏集合。 */
  it('勾掉之后对象真的隐藏了', () => {
    const { tree, core } = setup()
    const uid = tree.nodes.value[0]?.children[0]?.uid ?? ''

    tree.toggleVisible(uid)

    expect(objectAtUid(core.modelRoot, uid)?.visible).toBe(false)
    expect(tree.hidden.value.has(uid)).toBe(true)
  })

  /** 验证再次切换同一节点后恢复其可见性并移出隐藏集合。 */
  it('再勾一次又显示出来', () => {
    const { tree, core } = setup()
    const uid = tree.nodes.value[0]?.children[0]?.uid ?? ''
    tree.toggleVisible(uid)

    tree.toggleVisible(uid)

    expect(objectAtUid(core.modelRoot, uid)?.visible).toBe(true)
    expect(tree.hidden.value.has(uid)).toBe(false)
  })

  /** 验证重建结构树前会恢复先前隐藏对象的可见性并清空记录。 */
  it('换模型时先把隐藏的恢复再清记录', () => {
    const { tree, core } = setup()
    const uid = tree.nodes.value[0]?.children[0]?.uid ?? ''
    tree.toggleVisible(uid)
    const object = objectAtUid(core.modelRoot, uid)

    tree.rebuild()

    expect(object?.visible).toBe(true)
    expect(tree.hidden.value.size).toBe(0)
  })

  /** 验证重建结构树时清空所有展开状态记录。 */
  it('换模型也把展开状态清掉', () => {
    const { tree } = setup()
    tree.toggleExpand('0')

    tree.rebuild()

    expect(tree.expanded.value.size).toBe(0)
  })
})

/** 验证节点展开状态切换与相机定位契约。 */
describe('展开与定位', () => {
  /** 验证节点展开状态按开关语义切换。 */
  it('展开是开关式的', () => {
    const { tree } = setup()

    tree.toggleExpand('0')
    expect(tree.expanded.value.has('0')).toBe(true)

    tree.toggleExpand('0')
    expect(tree.expanded.value.has('0')).toBe(false)
  })

  /** 验证定位有效节点会将镜头飞向对应对象。 */
  it('点一支把镜头飞过去', () => {
    const { tree, core, flight } = setup()
    const before = core.camera.position.clone()

    tree.locate(tree.nodes.value[0]?.children[0]?.uid ?? '')
    flight.advance(CAMERA_FLIGHT_MS)

    expect(core.camera.position.equals(before)).toBe(false)
  })

  /** 验证定位不存在的 uid 时保持相机位置不变。 */
  it('uid 对不上时不动镜头', () => {
    const { tree, core } = setup()
    const before = core.camera.position.clone()

    tree.locate('9/9/9')

    expect(core.camera.position.equals(before)).toBe(true)
  })
})
