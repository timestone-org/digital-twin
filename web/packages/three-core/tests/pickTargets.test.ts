/** @fileoverview 拾取目标的落点解析、坐标换算、可见性命中判定与标记生命周期测试。 */
import { normalizeTwinConfig, type TwinConfig } from '@dt/twin-config'
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { flowMidpointOf } from '../src/distanceBasis'
import {
  PickTargets,
  entityPickPoints,
  isVisibleInTree,
  ndcFromClient,
  nearestNamedName,
  partIdOfObject,
  worldUnitsPerPixel,
} from '../src/pickTargets'

/**
 * 构造归一化后的测试孪生配置。
 * @param overrides 需要覆盖的配置字段
 */
function config(overrides: Record<string, unknown> = {}): TwinConfig {
  return normalizeTwinConfig({ model: { asset: '' }, ...overrides })
}

/**
 * 创建位于指定距离处且朝向原点的透视相机。
 * @param distance 相机距原点的距离
 */
function camera(distance: number): THREE.PerspectiveCamera {
  const perspective = new THREE.PerspectiveCamera(45, 1, 0.1, 100)
  perspective.position.set(0, 0, distance)
  perspective.updateMatrixWorld()
  perspective.updateProjectionMatrix()
  return perspective
}

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证各类型实体的拾取落点解析规则。 */
describe('实体落点', () => {
  /** 验证锚点与箭头直接使用各自配置的坐标。 */
  it('锚点与箭头用自己的坐标', () => {
    const points = entityPickPoints(
      config({
        anchors: [{ id: 'a1', position: [1, 2, 3] }],
        arrows: [{ id: 'w1', position: [4, 5, 6] }],
      }),
    )

    expect(points).toEqual([
      { kind: 'anchors', id: 'a1', position: [1, 2, 3] },
      { kind: 'arrows', id: 'w1', position: [4, 5, 6] },
    ])
  })

  /** 验证绑定锚点的信息牌按锚点坐标叠加偏移计算落点。 */
  it('信息牌锚在锚点上时用锚点坐标加偏移', () => {
    const points = entityPickPoints(
      config({
        anchors: [{ id: 'a1', position: [1, 1, 1] }],
        panels: [
          { id: 'p1', anchorId: 'a1', position: [9, 9, 9], offset: [0, 2, 0] },
        ],
      }),
    )

    expect(points[1]).toEqual({
      kind: 'panels',
      id: 'p1',
      position: [1, 3, 1],
    })
  })

  /** 验证信息牌引用的锚点缺失时回退到自带坐标叠加偏移。 */
  it('信息牌引用的锚点不存在时退回自带坐标', () => {
    const points = entityPickPoints(
      config({
        panels: [
          {
            id: 'p1',
            anchorId: 'missing',
            position: [5, 0, 0],
            offset: [1, 0, 0],
          },
        ],
      }),
    )

    expect(points[0]?.position).toEqual([6, 0, 0])
  })

  /** 验证直连能量流的拾取落点位于路径锚点中点。 */
  it('能量流落在路径锚点的中点上', () => {
    const points = entityPickPoints(
      config({
        anchors: [
          { id: 'a1', position: [0, 0, 0] },
          { id: 'a2', position: [4, 0, 2] },
        ],
        flows: [{ id: 'f1', pathAnchors: ['a1', 'a2'] }],
      }),
    )

    const last = points.at(-1)
    expect(last?.kind).toBe('flows')
    expect(last?.id).toBe('f1')
    const [x, y, z] = last?.position ?? [NaN, NaN, NaN]
    expect(x).toBeCloseTo(2)
    expect(y).toBeCloseTo(0)
    expect(z).toBeCloseTo(1)
  })

  /** 验证转折能量流的拾取落点位于实际路径曲线的中点。 */
  it('拐弯的能量流落在画出来的那条曲线的中点上', () => {
    const anchors = [
      { id: 'a', position: [0, 0, 0] },
      { id: 'b', position: [10, 0, 0] },
      { id: 'c', position: [10, 0, 10] },
    ]
    const twin = config({
      anchors,
      flows: [{ id: 'f1', pathAnchors: ['a', 'b', 'c'] }],
    })
    const flow = twin.flows[0]
    if (flow === undefined) throw new Error('没有能量流')

    const position = entityPickPoints(twin).at(-1)?.position
    const expected = flowMidpointOf(flow, twin.anchors)

    expect(expected).not.toBeNull()
    expect(
      new THREE.Vector3(...(position ?? [NaN, NaN, NaN])).distanceTo(
        expected ?? new THREE.Vector3(),
      ),
    ).toBeLessThan(1e-9)
  })

  /** 验证无法解析出至少两个有效点的能量流不生成标记。 */
  it('能量流路径解析不出两个点时不给标记', () => {
    const points = entityPickPoints(
      config({
        anchors: [{ id: 'a1', position: [0, 0, 0] }],
        flows: [{ id: 'f1', pathAnchors: ['a1', 'gone'] }],
      }),
    )

    expect(points.filter((point) => point.kind === 'flows')).toEqual([])
  })

  /** 验证不可见实体不会生成拾取标记。 */
  it('置为不可见的实体一律不给标记', () => {
    const points = entityPickPoints(
      config({
        anchors: [{ id: 'a1', position: [0, 0, 0], visible: false }],
        arrows: [{ id: 'w1', position: [0, 0, 0], visible: false }],
        panels: [{ id: 'p1', position: [0, 0, 0], visible: false }],
      }),
    )

    expect(points).toEqual([])
  })
})

/** 验证屏幕坐标与世界尺度换算的边界行为。 */
describe('坐标换算', () => {
  /** 验证画布中心与右下角映射到标准设备坐标。 */
  it('画布中心是原点，右下角是 (1, -1)', () => {
    const rect = { left: 100, top: 50, width: 400, height: 200 }

    expect(ndcFromClient(rect, 300, 150)).toEqual({ x: 0, y: 0 })
    expect(ndcFromClient(rect, 500, 250)).toEqual({ x: 1, y: -1 })
  })

  /** 验证画布宽高为零时坐标换算返回空值。 */
  it('画布塌成零宽高时返回 null 而不是 NaN', () => {
    expect(
      ndcFromClient({ left: 0, top: 0, width: 0, height: 0 }, 5, 5),
    ).toBeNull()
  })

  /** 验证单像素对应的世界单位长度随距离线性缩放。 */
  it('距离翻倍时一个像素折合的世界单位也翻倍', () => {
    const near = worldUnitsPerPixel(camera(5), new THREE.Vector3(), 800)
    const far = worldUnitsPerPixel(camera(10), new THREE.Vector3(), 800)

    expect(far).toBeCloseTo(near * 2, 8)
  })

  /** 验证视口高度为零时单像素世界单位仍为正有限值。 */
  it('视口高度为 0 时按 1 兜底，结果仍是有限值', () => {
    const unit = worldUnitsPerPixel(camera(5), new THREE.Vector3(), 0)

    expect(Number.isFinite(unit)).toBe(true)
    expect(unit).toBeGreaterThan(0)
  })

  /** 验证相机与目标重合时单像素世界单位保持有限。 */
  it('相机与标记重合时不出 Infinity', () => {
    const unit = worldUnitsPerPixel(camera(0), new THREE.Vector3(), 800)

    expect(Number.isFinite(unit)).toBe(true)
  })
})

/** 验证节点可见性、命名回溯与部件归属判定。 */
describe('命中判定', () => {
  /** 验证祖先节点隐藏时子对象判定为不可见。 */
  it('父级被隐藏时子对象判为不可见', () => {
    const parent = new THREE.Group()
    const child = new THREE.Mesh()
    parent.add(child)
    parent.visible = false

    expect(child.visible).toBe(true)
    expect(isVisibleInTree(child)).toBe(false)
  })

  /** 验证祖先链全部可见时子对象判定为可见。 */
  it('整条祖先链都可见才判为可见', () => {
    const parent = new THREE.Group()
    const child = new THREE.Mesh()
    parent.add(child)

    expect(isVisibleInTree(child)).toBe(true)
  })

  /** 验证匿名子网格向上返回最近具名祖先的名称。 */
  it('命中匿名网格时上溯到最近的有名字的祖先', () => {
    const named = new THREE.Group()
    named.name = 'pump'
    const anonymous = new THREE.Mesh()
    named.add(anonymous)

    expect(nearestNamedName(anonymous)).toBe('pump')
  })

  /** 验证无具名祖先或空对象时返回空字符串。 */
  it('整条祖先链都没有名字时给空串', () => {
    expect(nearestNamedName(new THREE.Mesh())).toBe('')
    expect(nearestNamedName(null)).toBe('')
  })

  /** 验证祖先节点被部件引用时子网格归属该部件。 */
  it('部件引用的是祖先节点名时子网格也归到这个部件', () => {
    const named = new THREE.Group()
    named.name = 'pump'
    const mesh = new THREE.Mesh()
    named.add(mesh)
    const parts = normalizeTwinConfig({
      parts: [{ id: 'part-pump', nodes: ['pump'] }],
    }).parts

    expect(partIdOfObject(mesh, parts)).toBe('part-pump')
  })

  /** 验证链路未被任何部件引用时返回空字符串。 */
  it('没有任何部件引用这条链上的名字时给空串', () => {
    const named = new THREE.Group()
    named.name = 'valve'

    expect(partIdOfObject(named, [])).toBe('')
  })
})

/** 验证拾取标记的射线命中、选中视觉反馈与资源释放。 */
describe('拾取标记', () => {
  /** 验证射线命中标记时返回对应的实体选中信息。 */
  it('射线命中标记时给出对应的实体选中', () => {
    const targets = new PickTargets(null)
    targets.build(config({ anchors: [{ id: 'a1', position: [0, 0, 0] }] }))
    const view = camera(5)
    targets.updateForCamera(view, 800)
    const raycaster = new THREE.Raycaster()
    raycaster.setFromCamera(new THREE.Vector2(0, 0), view)

    expect(targets.raycast(raycaster)).toEqual({ kind: 'anchors', id: 'a1' })
    targets.dispose()
  })

  /** 验证射线未命中标记时返回空值。 */
  it('射线没命中任何标记时给 null', () => {
    const targets = new PickTargets(null)
    targets.build(config({ anchors: [{ id: 'a1', position: [0, 0, 0] }] }))
    const view = camera(5)
    targets.updateForCamera(view, 800)
    const raycaster = new THREE.Raycaster()
    raycaster.setFromCamera(new THREE.Vector2(0.9, 0.9), view)

    expect(targets.raycast(raycaster)).toBeNull()
    targets.dispose()
  })

  /** 验证选中标记在尺寸和渲染优先级上高于未选中标记。 */
  it('选中的那枚标记比其余的更大更亮', () => {
    const targets = new PickTargets(null)
    targets.build(
      config({
        anchors: [
          { id: 'a1', position: [0, 0, 0] },
          { id: 'a2', position: [0, 0, 0] },
        ],
      }),
    )
    targets.setSelected({ kind: 'anchors', id: 'a1' })
    targets.updateForCamera(camera(5), 800)
    const [selected, other] = targets.group.children

    expect(selected?.scale.x).toBeGreaterThan(other?.scale.x ?? 0)
    expect((selected as THREE.Mesh).renderOrder).toBeGreaterThan(
      (other as THREE.Mesh).renderOrder,
    )
    targets.dispose()
  })

  /** 验证重建拾取标记时会释放旧几何与材质且不堆积节点。 */
  it('重建时旧的几何与材质都释放到，标记不越堆越多', () => {
    const targets = new PickTargets(null)
    targets.build(config({ anchors: [{ id: 'a1', position: [0, 0, 0] }] }))
    const mesh = targets.group.children[0] as THREE.Mesh
    const geometryDispose = vi.spyOn(mesh.geometry, 'dispose')
    const materialDispose = vi.spyOn(mesh.material as THREE.Material, 'dispose')

    targets.build(config({ anchors: [{ id: 'a2', position: [1, 1, 1] }] }))

    expect(geometryDispose).toHaveBeenCalledTimes(1)
    expect(materialDispose).toHaveBeenCalledTimes(1)
    expect(targets.group.children).toHaveLength(1)
    targets.dispose()
  })

  /** 验证无可点选实体时不创建任何拾取标记。 */
  it('没有可点选实体时一个标记都不建', () => {
    const targets = new PickTargets(null)

    targets.build(config())

    expect(targets.group.children).toHaveLength(0)
    targets.dispose()
  })

  /** 验证释放拾取目标后组内不残留任何标记节点。 */
  it('释放后组里不再留着任何标记', () => {
    const targets = new PickTargets(null)
    targets.build(config({ anchors: [{ id: 'a1', position: [0, 0, 0] }] }))

    targets.dispose()

    expect(targets.group.children).toHaveLength(0)
  })
})
