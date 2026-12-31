/**
 * @fileoverview 验证节点索引构建、名称检索、部件显隐控制及悬空节点名检测契约。
 */
import {
  DEFAULT_PART_CLICK,
  DEFAULT_PART_DETAIL,
  DEFAULT_PART_LOOK,
  type TwinPart,
} from '@dt/twin-config'
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import {
  EMPTY_NODE_INDEX,
  applyPartVisibility,
  buildNodeIndex,
  meshesOfNames,
  objectsOfNames,
  unmatchedNodeNames,
} from '../src/nodeIndex'

/**
 * 创建测试用部件配置对象。
 * @param id 部件标识
 * @param nodes 绑定的节点名称列表
 * @param visible 初始可见性
 */
function part(id: string, nodes: string[], visible = true): TwinPart {
  return {
    id,
    name: id,
    parentId: '',
    nodes,
    visibility: { visible, hideBelow: null, hideAbove: null, fade: null },
    look: DEFAULT_PART_LOOK,
    tint: null,
    clickDistance: { min: null, max: null, farThreshold: null },
    click: DEFAULT_PART_CLICK,
    detail: DEFAULT_PART_DETAIL,
  }
}

/** 构建包含分组、同名网格与未命名节点的测试模型层级。 */
function buildModel(): THREE.Object3D {
  const root = new THREE.Group()
  root.name = 'root'
  const pump = new THREE.Group()
  pump.name = 'pump'
  const shellA = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1))
  shellA.name = 'shell'
  const shellB = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1))
  shellB.name = 'shell'
  pump.add(shellA, shellB)
  const valve = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1))
  valve.name = 'valve'
  const unnamed = new THREE.Group()
  root.add(pump, valve, unnamed)
  return root
}

/** 验证节点索引构建规则与空索引行为。 */
describe('建索引', () => {
  /** 验证命名节点去重并按字典序排列且忽略无名节点。 */
  it('命名节点去重后按字典序，无名节点不入索引', () => {
    const index = buildNodeIndex(buildModel())

    expect(index.namedNodes).toEqual(['pump', 'root', 'shell', 'valve'])
  })

  /** 验证同名节点全部收录到同一名称分组下。 */
  it('同名节点全部收进同一个桶', () => {
    const index = buildNodeIndex(buildModel())

    expect(index.byName.get('shell')).toHaveLength(2)
  })

  /** 验证空索引执行查询时安全返回空结果。 */
  it('空索引查什么都是空，不抛错', () => {
    expect(objectsOfNames(EMPTY_NODE_INDEX, ['pump'])).toEqual([])
    expect(meshesOfNames(EMPTY_NODE_INDEX, ['pump'])).toEqual([])
  })
})

/** 验证按节点名称检索对象与网格的语义。 */
describe('按名字取对象', () => {
  /** 验证忽略不存在的节点名称且不抛出异常。 */
  it('取不到的名字被跳过，不占位也不抛错', () => {
    const index = buildNodeIndex(buildModel())

    expect(objectsOfNames(index, ['valve', 'ghost'])).toHaveLength(1)
  })

  /** 验证检索网格时包含子树网格并对结果去重。 */
  it('取网格时连子树一起收，并按对象去重', () => {
    const index = buildNodeIndex(buildModel())

    expect(meshesOfNames(index, ['pump'])).toHaveLength(2)
    expect(meshesOfNames(index, ['pump', 'shell'])).toHaveLength(2)
  })

  /** 验证分组子树不包含任何网格时返回空数组。 */
  it('只挂了组、组下没有网格时取到空数组', () => {
    const root = new THREE.Group()
    const empty = new THREE.Group()
    empty.name = 'empty'
    root.add(empty)

    expect(meshesOfNames(buildNodeIndex(root), ['empty'])).toEqual([])
  })
})

/** 验证按部件配置批量设置节点显隐的行为。 */
describe('部件显隐', () => {
  /** 验证部件基线显隐状态应用到所有命中节点。 */
  it('按部件的基线显隐设置命中的每个对象', () => {
    const model = buildModel()
    const index = buildNodeIndex(model)

    applyPartVisibility(index, [
      part('p1', ['shell'], false),
      part('p2', ['valve']),
    ])

    expect(index.byName.get('shell')?.every((node) => !node.visible)).toBe(true)
    expect(index.byName.get('valve')?.[0]?.visible).toBe(true)
  })

  /** 验证引用不存在节点的部件配置不会影响已有节点。 */
  it('引用不到的部件不影响任何对象', () => {
    const index = buildNodeIndex(buildModel())

    applyPartVisibility(index, [part('p1', ['ghost'], false)])

    expect(index.byName.get('valve')?.[0]?.visible).toBe(true)
  })
})

/** 验证未匹配到模型节点的悬空名称报告行为。 */
describe('悬空节点名', () => {
  /** 验证不存在的节点名称去重并按字典序返回。 */
  it('模型里没有的名字去重后按字典序报出来', () => {
    const index = buildNodeIndex(buildModel())

    expect(
      unmatchedNodeNames(index, [
        part('p1', ['zed', 'shell']),
        part('p2', ['zed', 'alpha']),
      ]),
    ).toEqual(['alpha', 'zed'])
  })

  /** 验证所有部件节点均可匹配时返回空数组。 */
  it('全都对得上时是空数组', () => {
    const index = buildNodeIndex(buildModel())

    expect(unmatchedNodeNames(index, [part('p1', ['shell', 'valve'])])).toEqual(
      [],
    )
  })
})
