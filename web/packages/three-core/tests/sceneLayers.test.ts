/** @fileoverview 场景各覆盖层的统一挂载、距离规则、坐标基准、数据更新与资源释放测试。 */
import { normalizeTwinConfig, type TwinConfig } from '@dt/twin-config'
import * as THREE from 'three'
import { afterEach, describe, expect, it } from 'vitest'

import type { DistanceContext } from '../src/distanceContext'
import { buildNodeIndex } from '../src/nodeIndex'
import { SceneLayers, type SceneLayerValues } from '../src/sceneLayers'

// 空实时值集合常量
const EMPTY_VALUES: SceneLayerValues = {
  parts: {},
  anchors: {},
  arrows: {},
  panels: {},
  flows: {},
}

let built: SceneLayers[] = []
let hosts: HTMLElement[] = []

afterEach(() => {
  for (const layer of built) layer.dispose()
  for (const element of hosts) element.remove()
  built = []
  hosts = []
})

/** 创建带默认主题色的测试宿主容器。 */
function host(): HTMLElement {
  const element = document.createElement('div')
  element.style.setProperty('--accent-primary', '#00cefc')
  document.body.append(element)
  hosts.push(element)
  return element
}

/** 构造远高于隐藏阈值的测试取景上下文。 */
function farAway(): DistanceContext {
  return {
    cameraPosition: new THREE.Vector3(500, 0, 0),
    orbitTarget: new THREE.Vector3(0, 0, 0),
  }
}

/** 构造位于显示阈值内的测试取景上下文。 */
function nearby(): DistanceContext {
  return {
    cameraPosition: new THREE.Vector3(1, 0, 0),
    orbitTarget: new THREE.Vector3(0, 0, 0),
  }
}

/** 构造包含全部五类元素且均配置远距隐藏规则的测试配置。 */
function everything(): TwinConfig {
  const hideAbove = { visibility: { hideAbove: { ref: 'orbit', value: 5 } } }
  return normalizeTwinConfig({
    parts: [{ id: 'pt1', nodes: ['pump'], ...hideAbove }],
    anchors: [
      { id: 'a1', position: [0, 0, 0], ...hideAbove },
      { id: 'a2', position: [1, 0, 0], ...hideAbove },
    ],
    panels: [{ id: 'pn1', anchorId: 'a1', ...hideAbove }],
    arrows: [{ id: 'ar1', ...hideAbove }],
    flows: [{ id: 'f1', pathAnchors: ['a1', 'a2'], ...hideAbove }],
  })
}

/** 创建含单个命名泵节点的测试模型根。 */
function model(): THREE.Object3D {
  const root = new THREE.Group()
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial(),
  )
  mesh.name = 'pump'
  root.add(mesh)
  root.updateMatrixWorld(true)
  return root
}

/**
 * 根据配置装配并构建场景覆盖层集合。
 * @param config 孪生场景配置
 */
function layersOf(config: TwinConfig): {
  layers: SceneLayers
  root: THREE.Object3D
} {
  const element = host()
  const layers = new SceneLayers(element)
  built.push(layers)
  const root = model()
  layers.addTo(new THREE.Scene())
  layers.build(config, EMPTY_VALUES, buildNodeIndex(root))
  return { layers, root }
}

/**
 * 判断覆盖层组内是否包含子对象且全部处于隐藏状态。
 * @param group 待检查的覆盖层对象组
 */
function allHidden(group: THREE.Object3D): boolean {
  return group.children.length > 0 && group.children.every((c) => !c.visible)
}

/** 验证各覆盖层组统一挂载到覆盖层根节点。 */
describe('覆盖层根', () => {
  /** 验证全部覆盖层组均挂载于已加入场景的覆盖层根下。 */
  it('五个组都挂在覆盖层根上，根挂进场景', () => {
    const scene = new THREE.Scene()
    const layers = new SceneLayers(host())
    built.push(layers)

    layers.addTo(scene)

    expect(scene.children).toContain(layers.root)
    for (const group of [
      layers.anchors.group,
      layers.arrows.group,
      layers.panels.group,
      layers.flows.group,
      layers.effects.group,
    ]) {
      expect(group.parent).toBe(layers.root)
    }
  })
})

/** 验证取景状态未变化时的距离规则跳过与失效重算机制。 */
describe('镜头没动就整帧跳过', () => {
  /**
   * 判断模型中的测试泵节点当前是否可见。
   * @param root 测试模型根节点
   */
  function visible(root: THREE.Object3D): boolean {
    return root.getObjectByName('pump')?.visible === true
  }

  /** 验证相同取景上下文连续调用时不会重复改写显隐。 */
  it('同一个取景状态连着来两次，第二次不再动显隐', () => {
    const { layers, root } = layersOf(everything())
    layers.applyDistanceRules(farAway())
    const pump = root.getObjectByName('pump')
    if (pump !== undefined) pump.visible = true

    layers.applyDistanceRules(farAway())

    expect(visible(root)).toBe(true)
  })

  /** 验证相机位置变化后重新应用距离规则。 */
  it('镜头动了就重新算', () => {
    const { layers, root } = layersOf(everything())
    layers.applyDistanceRules(nearby())

    layers.applyDistanceRules(farAway())

    expect(visible(root)).toBe(false)
  })

  /** 验证轨道目标点变化后重新应用距离规则。 */
  it('轨道中心动了也重新算', () => {
    const { layers, root } = layersOf(everything())
    layers.applyDistanceRules(nearby())

    layers.applyDistanceRules({
      cameraPosition: new THREE.Vector3(1, 0, 0),
      orbitTarget: new THREE.Vector3(500, 0, 0),
    })

    expect(visible(root)).toBe(false)
  })

  /** 验证更新实时值后即使相机静止也会重新评估距离规则。 */
  it('喂了新值之后，镜头没动也要重新算', () => {
    const { layers, root } = layersOf(everything())
    layers.applyDistanceRules(farAway())
    const pump = root.getObjectByName('pump')
    if (pump !== undefined) pump.visible = true

    layers.setValues(EMPTY_VALUES)
    layers.applyDistanceRules(farAway())

    expect(visible(root)).toBe(false)
  })

  /** 验证重建覆盖层后即使相机静止也会重新评估距离规则。 */
  it('重建之后，镜头没动也要重新算', () => {
    const { layers, root } = layersOf(everything())
    layers.applyDistanceRules(farAway())
    const pump = root.getObjectByName('pump')
    if (pump !== undefined) pump.visible = true

    layers.build(everything(), EMPTY_VALUES, buildNodeIndex(root))
    layers.applyDistanceRules(farAway())

    expect(visible(root)).toBe(false)
  })
})

/** 验证距离显隐规则对全部五类覆盖层元素均生效。 */
describe('距离规则一处都不许漏', () => {
  /** 验证超出隐藏阈值时五类元素均被隐藏。 */
  it('远到阈值之外时，五类元素全部隐藏', () => {
    const { layers, root } = layersOf(everything())

    layers.applyDistanceRules(farAway())

    expect(allHidden(layers.anchors.group)).toBe(true)
    expect(allHidden(layers.arrows.group)).toBe(true)
    expect(allHidden(layers.panels.group)).toBe(true)
    expect(allHidden(layers.flows.group)).toBe(true)
    expect(root.getObjectByName('pump')?.visible).toBe(false)
  })

  /** 验证回到阈值范围内时五类元素恢复显示。 */
  it('回到阈值内时五类又都显示出来', () => {
    const { layers, root } = layersOf(everything())

    layers.applyDistanceRules(farAway())
    layers.applyDistanceRules(nearby())

    expect(layers.anchors.group.children.every((c) => c.visible)).toBe(true)
    expect(layers.arrows.group.children.every((c) => c.visible)).toBe(true)
    expect(layers.panels.group.children.every((c) => c.visible)).toBe(true)
    expect(layers.flows.group.children.every((c) => c.visible)).toBe(true)
    expect(root.getObjectByName('pump')?.visible).toBe(true)
  })

  /** 验证未配置距离规则时远距视角仍保持元素可见。 */
  it('没配规则时距离再远也不隐藏', () => {
    const { layers, root } = layersOf(
      normalizeTwinConfig({
        parts: [{ id: 'pt1', nodes: ['pump'] }],
        anchors: [{ id: 'a1' }],
        arrows: [{ id: 'ar1' }],
      }),
    )

    layers.applyDistanceRules(farAway())

    expect(layers.anchors.group.children.every((c) => c.visible)).toBe(true)
    expect(layers.arrows.group.children.every((c) => c.visible)).toBe(true)
    expect(root.getObjectByName('pump')?.visible).toBe(true)
  })

  /** 验证空配置下应用距离规则不抛出异常。 */
  it('一个元素都没有时不出错', () => {
    const { layers } = layersOf(normalizeTwinConfig({}))

    expect(() => layers.applyDistanceRules(farAway())).not.toThrow()
  })
})

/** 验证坐标基准原点仅作用于场景特效层。 */
describe('坐标基准的原点', () => {
  /** 验证设置基准原点仅平移场景特效层而保持其余覆盖层在原点。 */
  it('只挪场景特效，另外四层原地不动', () => {
    const { layers } = layersOf(everything())

    layers.setFrameOrigin([12, 3, -8])

    expect(layers.effects.group.position.toArray()).toEqual([12, 3, -8])
    for (const group of [
      layers.anchors.group,
      layers.arrows.group,
      layers.panels.group,
      layers.flows.group,
    ]) {
      expect(group.position.toArray()).toEqual([0, 0, 0])
    }
  })
})

/** 验证覆盖层实时值更新、动画推进与资源释放。 */
describe('喂值与释放仍各只有一处', () => {
  /** 验证静止状态下部件闪烁动画仍按帧推进且首帧即生效。 */
  it('镜头与读数静止时仍推进部件闪烁，首帧时长为零也套效果', () => {
    const { layers, root } = layersOf(
      normalizeTwinConfig({
        parts: [
          {
            id: 'pt1',
            nodes: ['pump'],
            effect: {
              pattern: 'blink',
              color: '#00ff00',
              blend: 1,
              periodMs: 1000,
            },
          },
        ],
      }),
    )
    const pump = root.getObjectByName('pump')
    if (!(pump instanceof THREE.Mesh)) throw new Error('找不到泵')
    const material = pump.material
    if (!(material instanceof THREE.MeshBasicMaterial)) {
      throw new Error('缺少基础材质')
    }
    layers.setValues({ ...EMPTY_VALUES, effectParts: { pt1: { value: 1 } } })

    layers.update(0, new THREE.PerspectiveCamera())
    expect(material.color.getHexString()).toBe('00ff00')
    layers.applyDistanceRules(nearby())
    layers.update(0.5, new THREE.PerspectiveCamera())
    layers.applyDistanceRules(nearby())
    expect(material.color.getHexString()).toBe('ffffff')
    layers.update(0.5, new THREE.PerspectiveCamera())
    layers.applyDistanceRules(nearby())
    expect(material.color.getHexString()).toBe('00ff00')
  })

  /** 验证更新实时值不会覆盖距离规则计算得到的显隐状态。 */
  it('setValues 不会把距离规则算出来的显隐冲掉', () => {
    const { layers } = layersOf(everything())
    layers.applyDistanceRules(farAway())

    layers.setValues(EMPTY_VALUES)

    expect(allHidden(layers.flows.group)).toBe(true)
  })

  /** 验证释放覆盖层集合后各子层不再保留节点。 */
  it('dispose 之后各层都空了', () => {
    const { layers } = layersOf(everything())

    layers.dispose()

    expect(layers.anchors.group.children).toHaveLength(0)
    expect(layers.arrows.group.children).toHaveLength(0)
    expect(layers.panels.group.children).toHaveLength(0)
    expect(layers.flows.group.children).toHaveLength(0)
  })
})
