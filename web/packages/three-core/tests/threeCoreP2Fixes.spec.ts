/**
 * @fileoverview 插件运行时参数绑定、特效宿主定义清理、隐藏部件显隐复原、
 * 动画循环恢复及部件详情弹窗预览失效重建的契约测试。
 */
import { normalizeModelEffect, normalizeTwinConfig } from '@dt/twin-config'
import { flushPromises, mount } from '@vue/test-utils'
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { configureTwinModelHost, resetTwinModelHost } from '../src/host'
import { ModelAnimations } from '../src/modelAnimations'
import { loadDeclarativeTemplatePlugin } from '../src/modelEffects/builtinPluginRuntime'
import { ModelEffectHost } from '../src/modelEffects/effectHost'
import {
  ResourceTracker,
  SAFE_THREE_API,
  type EffectPluginContext,
} from '../src/modelEffects/pluginTypes'
import { loadShaderPlugin } from '../src/modelEffects/shaderPluginRuntime'
import { applyPartVisibility, buildNodeIndex } from '../src/nodeIndex'
import { PartsLayer } from '../src/partsLayer'
import { createHeadlessRenderer } from '../src/testing/createHeadlessRenderer'
import TwinPartModal from '../src/TwinPartModal.vue'
import { usePartDetail } from '../src/usePartDetail'

/**
 * 构造用于测试特效插件运行时的上下文对象。
 * @param assets 模拟静态资源文件内容映射
 * @param config 插件运行配置
 * @param vars 模拟实时变量取值映射
 */
function makePluginCtx(
  assets: Readonly<Record<string, string>>,
  config: Readonly<Record<string, unknown>>,
  vars: Readonly<Record<string, number>> = {},
): EffectPluginContext {
  const root = new THREE.Group()
  const modelRoot = new THREE.Group()
  const tracker = new ResourceTracker()
  return {
    THREE: SAFE_THREE_API,
    root,
    modelRoot,
    config,
    worldScale: 1,
    readVar: (key) => vars[key] ?? 0,
    findNode: () => null,
    findMaterials: () => [],
    track: (res) => tracker.track(res),
    loadAssetText: (rel) => {
      const hit = assets[rel]
      if (hit === undefined) return Promise.reject(new Error(`missing ${rel}`))
      return Promise.resolve(hit)
    },
    loadAssetBlobUrl: () => Promise.resolve(''),
  }
}

/**
 * 构造最小有效的内联特效包定义。
 * @param name 特效包名称
 */
function makeInlineEffectPackage(name: string): Record<string, unknown> {
  return {
    schemaVersion: 1,
    name,
    variables: [{ key: 'load', label: '负荷', defaultValue: 50 }],
    layers: [
      {
        id: 'floor',
        kind: 'holoFloor',
        label: '全息底座',
        radius: 2,
      },
    ],
  }
}

afterEach(() => {
  resetTwinModelHost()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/** 验证着色器与声明式模板插件的参数绑定及几何变换契约。 */
describe('shader 与 declarative 插件运行时契约', () => {
  /** 验证着色器插件支持动态变量、值域归一化、几何分段与顶层变换。 */
  it('shader 插件支持 $var.$config.*、min/max/normalize、顶层 transform 与 radialSegments', async () => {
    const shaderSpec = {
      geometry: {
        kind: 'cylinder',
        radiusTop: '$config.radius',
        radiusBottom: '$config.radius',
        height: 3,
        radialSegments: 48,
      },
      transform: {
        position: '$config.center',
        rotation: [0, 90, 0],
        scale: [2, 3, 4],
      },
      material: {
        vertexShader: 'main.vert',
        fragmentShader: 'main.frag',
      },
      uniforms: {
        uLevel: {
          type: 'float',
          source: '$var.$config.levelVar',
          min: 0,
          max: 100,
          normalize: true,
        },
        uClamped: {
          type: 'float',
          source: '$var.rawMetric',
          min: 10,
          max: 50,
        },
      },
    }
    const ctx = makePluginCtx(
      {
        'shader.json': JSON.stringify(shaderSpec),
        'main.vert': 'void main() { gl_Position = vec4(0.0); }',
        'main.frag': 'void main() { gl_FragColor = vec4(1.0); }',
      },
      {
        radius: 0.8,
        center: [1, 2, 3],
        levelVar: 'tankLevel',
      },
      {
        tankLevel: 75,
        rawMetric: 90,
      },
    )

    const instance = await loadShaderPlugin(ctx, 'shader.json')
    await instance.mount(ctx)

    const mesh = ctx.root.children[0]
    expect(mesh).toBeInstanceOf(THREE.Mesh)
    if (!(mesh instanceof THREE.Mesh)) return

    expect(mesh.position.toArray()).toEqual([1, 2, 3])
    expect(mesh.rotation.y).toBeCloseTo(Math.PI / 2, 5)
    expect(mesh.scale.toArray()).toEqual([2, 3, 4])
    expect(mesh.geometry).toBeInstanceOf(THREE.CylinderGeometry)
    if (mesh.geometry instanceof THREE.CylinderGeometry) {
      expect(mesh.geometry.parameters.radialSegments).toBe(48)
    }
    expect(mesh.material).toBeInstanceOf(THREE.ShaderMaterial)
    if (mesh.material instanceof THREE.ShaderMaterial) {
      expect(mesh.material.uniforms.uLevel?.value).toBeCloseTo(0.75, 5)
      expect(mesh.material.uniforms.uClamped?.value).toBe(50)
    }

    instance.dispose?.(ctx)
  })

  /** 验证声明式模板插件将配置绑定映射到目标内置参数。 */
  it('declarative 模板解析 bindings 并把 $config.* 映射到目标内置参数', async () => {
    const templateSpec = {
      targetKind: 'holoFloor',
      defaults: { radius: 1.5, color: '#112233' },
      bindings: {
        radius: '$config.outerRadius',
        color: '$config.accentHex',
      },
    }
    const ctx = makePluginCtx(
      { 'template.json': JSON.stringify(templateSpec) },
      { outerRadius: 4.2, accentHex: '#00ffaa' },
    )

    const instance = await loadDeclarativeTemplatePlugin(ctx, 'template.json')
    await instance.mount(ctx)
    expect(ctx.root.children.length).toBeGreaterThan(0)

    const box = new THREE.Box3().setFromObject(ctx.root)
    const size = box.getSize(new THREE.Vector3())
    expect(size.x).toBeGreaterThan(7)

    instance.dispose?.(ctx)
  })
})

/** 验证特效宿主加载内联定义时的状态更新与资源清理。 */
describe('ModelEffectHost.loadFromDefinition 生命周期清理', () => {
  /** 验证切换模型根或定义解析失败时释放旧实例并清空当前状态。 */
  it('切换模型或内联定义解析失败时释放旧运行时并清空状态', async () => {
    const onPkg = vi.fn()
    const onError = vi.fn()
    const host = new ModelEffectHost(onPkg, undefined, { onError })
    const rootA = new THREE.Group()
    const rootB = new THREE.Group()
    const cfg = normalizeModelEffect({ enabled: true, effectId: 'inline' })

    await host.loadFromDefinition(rootA, makeInlineEffectPackage('v1'), cfg)
    expect(host.currentPackage()?.name).toBe('v1')
    expect(rootA.children.length).toBeGreaterThan(0)

    await host.loadFromDefinition(rootB, { schemaVersion: 999 }, cfg)
    expect(rootA.children).toHaveLength(0)
    expect(host.currentPackage()).toBeNull()
    expect(onPkg).toHaveBeenLastCalledWith(null)
    expect(onError).toHaveBeenCalled()

    await host.loadFromDefinition(rootB, makeInlineEffectPackage('v2'), cfg)
    expect(host.currentPackage()?.name).toBe('v2')
    expect(rootB.children.length).toBeGreaterThan(0)

    await host.loadFromDefinition(rootB, null, cfg)
    expect(rootB.children).toHaveLength(0)
    expect(host.currentPackage()).toBeNull()

    host.dispose()
  })
})

/** 验证隐藏部件移除后节点恢复原始显隐且保留强制隐藏约束。 */
describe('隐藏部件删除或移出节点后的显隐复原', () => {
  /** 验证删除隐藏部件配置后恢复模型节点原始显隐状态。 */
  it('applyPartVisibility 在隐藏部件被删后恢复模型原始显隐基线', () => {
    const root = new THREE.Group()
    const shell = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1))
    shell.name = 'shell'
    const hiddenByDefault = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1))
    hiddenByDefault.name = 'hidden_native'
    hiddenByDefault.visible = false
    root.add(shell, hiddenByDefault)
    const index = buildNodeIndex(root)

    const hiddenCfg = normalizeTwinConfig({
      parts: [{ id: 'p1', nodes: ['shell'], visibility: { visible: false } }],
    })
    applyPartVisibility(index, hiddenCfg.parts)
    expect(shell.visible).toBe(false)
    expect(hiddenByDefault.visible).toBe(false)

    applyPartVisibility(index, [])
    expect(shell.visible).toBe(true)
    expect(hiddenByDefault.visible).toBe(false)
  })

  /** 验证部件层重建移除隐藏部件后恢复可见并保留强制隐藏。 */
  it('PartsLayer 重建移出隐藏部件时恢复对象可见并尊重结构树强制隐藏', () => {
    const root = new THREE.Group()
    const pump = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1))
    pump.name = 'pump'
    const fan = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1))
    fan.name = 'fan'
    root.add(pump, fan)
    const index = buildNodeIndex(root)
    const layer = new PartsLayer()
    const cfg = normalizeTwinConfig({
      parts: [
        { id: 'p1', nodes: ['pump'], visibility: { visible: false } },
        { id: 'p2', nodes: ['fan'], visibility: { visible: false } },
      ],
    })

    layer.build(index, cfg.parts)
    layer.setForcedHidden(new Set([fan]))
    layer.apply({
      cameraPosition: new THREE.Vector3(5, 0, 0),
      orbitTarget: new THREE.Vector3(0, 0, 0),
    })
    expect(pump.visible).toBe(false)
    expect(fan.visible).toBe(false)

    layer.build(index, [])
    expect(pump.visible).toBe(true)
    expect(fan.visible).toBe(false)
    layer.dispose()
  })
})

/** 验证单次动画控制移除或切回循环播放后的恢复行为。 */
describe('ModelAnimations once 控制移除与切回 repeat 恢复播放', () => {
  /** 创建包含单一旋转动画片段的测试动画层。 */
  function makeLayer(): ModelAnimations {
    const root = new THREE.Object3D()
    const track = new THREE.NumberKeyframeTrack('.scale[x]', [0, 1], [1, 2])
    const clip = new THREE.AnimationClip('spin', 1, [track])
    return new ModelAnimations(root, [clip])
  }

  /** 验证移除已播放完毕的单次控制后动画恢复循环播放。 */
  it('移除已播完的 once 控制后恢复 LoopRepeat 并继续播放', () => {
    const layer = makeLayer()
    const onceCfg = normalizeTwinConfig({
      model: {
        animations: {
          enabled: true,
          controls: [
            {
              clip: 'spin',
              mode: 'always',
              loop: 'once',
              speed: 1,
            },
          ],
        },
      },
    }).model.animations

    layer.apply(onceCfg)
    layer.update(1.5)
    expect(layer.playingNames).toEqual([])

    const plainCfg = normalizeTwinConfig({
      model: { animations: { enabled: true } },
    }).model.animations
    layer.apply(plainCfg)
    expect(layer.playingNames).toEqual(['spin'])
    layer.update(1.5)
    expect(layer.playingNames).toEqual(['spin'])
    layer.dispose()
  })

  /** 验证已播完的单次控制切回循环模式后立即恢复播放。 */
  it('已播完的 once 控制切回 repeat 且条件仍满足时立即恢复循环播放', () => {
    const layer = makeLayer()
    const onceCfg = normalizeTwinConfig({
      model: {
        animations: {
          enabled: true,
          controls: [
            {
              clip: 'spin',
              mode: 'always',
              loop: 'once',
              speed: 1,
            },
          ],
        },
      },
    }).model.animations
    const repeatCfg = normalizeTwinConfig({
      model: {
        animations: {
          enabled: true,
          controls: [
            {
              clip: 'spin',
              mode: 'always',
              loop: 'repeat',
              speed: 1,
            },
          ],
        },
      },
    }).model.animations

    layer.apply(onceCfg)
    layer.update(1.5)
    expect(layer.playingNames).toEqual([])

    layer.apply(repeatCfg)
    expect(layer.playingNames).toEqual(['spin'])
    layer.update(1.5)
    expect(layer.playingNames).toEqual(['spin'])
    layer.dispose()
  })
})

/** 验证部件详情弹窗在修订号递增时重建独立预览。 */
describe('TwinPartModal revision 失效重建独立预览', () => {
  /** 验证修订号变化时重新构建独立预览并在对象清空时显示空态。 */
  it('部件引用不变但 revision 递增时重新克隆最新对象而非保留作废材质', async () => {
    configureTwinModelHost({ resolveModelUrl: () => '' })
    const detail = usePartDetail()
    const cfg = normalizeTwinConfig({
      parts: [
        {
          id: 'p1',
          name: '主泵',
          nodes: ['pump'],
          detail: { showModel: true },
        },
      ],
    })
    const part = cfg.parts[0]
    expect(part).toBeDefined()
    if (part === undefined) return
    detail.open(part)

    let activeObjects: readonly THREE.Object3D[] = [
      new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({ color: '#112233' }),
      ),
    ]
    const objectsOf = vi.fn(() => activeObjects)
    const rendererFactory = vi.fn(() => createHeadlessRenderer())

    const wrapper = mount(TwinPartModal, {
      props: {
        part: detail.part.value,
        parts: cfg.parts,
        currentId: detail.currentId.value,
        values: {},
        partValues: {},
        objectsOf,
        rendererFactory,
        revision: detail.revision.value,
      },
      attachTo: document.body,
    })

    await flushPromises()
    expect(rendererFactory).toHaveBeenCalledTimes(1)

    activeObjects = [
      new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({ color: '#445566' }),
      ),
    ]
    detail.invalidate()
    await wrapper.setProps({ revision: detail.revision.value })
    await flushPromises()
    expect(rendererFactory).toHaveBeenCalledTimes(2)

    activeObjects = []
    detail.invalidate()
    await wrapper.setProps({ revision: detail.revision.value })
    await flushPromises()
    expect(
      document.querySelector('[data-test="part-modal-stage-empty"]'),
    ).not.toBeNull()

    wrapper.unmount()
  })
})
