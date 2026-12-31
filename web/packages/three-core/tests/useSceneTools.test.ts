/**
 * @fileoverview 验证场景工具的搜索、定位、剖切、两点测量、图例与截图行为契约。
 */
import { normalizeTwinConfig, type TwinConfig } from '@dt/twin-config'
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { CAMERA_FLIGHT_MS, createCameraFlight } from '../src/cameraFlight'
import { buildNodeIndex, EMPTY_NODE_INDEX } from '../src/nodeIndex'
import { createSceneCore, type SceneCore } from '../src/sceneCore'
import { createHeadlessRenderer } from '../src/testing/createHeadlessRenderer'
import { useSceneTools } from '../src/useSceneTools'
import { configureTwinModelHost, resetTwinModelHost } from '../src/host'

/**
 * 构造包含指定命名网格的测试模型根对象。
 * @param names 待创建的网格名称列表
 */
function modelOf(...names: string[]): THREE.Object3D {
  const root = new THREE.Group()
  for (const name of names) {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial(),
    )
    mesh.name = name
    root.add(mesh)
  }
  return root
}

/** 构造包含示例部件与能量流的归一化孪生配置。 */
function config(): TwinConfig {
  return normalizeTwinConfig({
    parts: [{ id: 'p1', name: '泵', nodes: ['pump'] }],
    flows: [{ id: 'f1', kind: 'water' }],
  })
}

/**
 * 创建测试用场景核心、相机飞行器与场景工具实例。
 * @param model 可选的测试模型根节点
 */
function setup(model: THREE.Object3D | null = modelOf('pump', 'hall')) {
  const container = document.createElement('div')
  document.body.append(container)
  const core: SceneCore = createSceneCore({
    container,
    renderer: createHeadlessRenderer(),
  })
  if (model !== null) core.modelRoot.add(model)
  const index = model === null ? EMPTY_NODE_INDEX : buildNodeIndex(model)
  const flight = createCameraFlight()
  const tools = useSceneTools({
    core: () => core,
    element: () => container,
    config: () => config(),
    nodeIndex: () => index,
    title: () => '一号车间',
    focusBox: flight.flyToBox,
  })
  return { tools, core, container, flight }
}

/** 验证场景搜索覆盖部件与模型节点且空词返回空结果。 */
describe('搜索', () => {
  /** 验证搜索结果同时覆盖配置部件与模型节点名。 */
  it('两类取材都在：部件、模型节点名', () => {
    const { tools } = setup()

    tools.query.value = '泵'
    expect(tools.hits.value.map((hit) => hit.kind)).toContain('part')

    tools.query.value = 'pump'
    expect(tools.hits.value.map((hit) => hit.kind)).toContain('node')
  })

  /** 验证搜索词为空时不返回命中结果。 */
  it('空搜索词时不出结果', () => {
    const { tools } = setup()

    expect(tools.hits.value).toHaveLength(0)
    expect(tools.total.value).toBe(0)
  })
})

/** 验证目标定位对有效与缺失几何体的相机行为。 */
describe('定位', () => {
  /** 验证定位命中实体时将镜头飞向目标几何。 */
  it('把镜头飞到命中的几何上', () => {
    const { tools, core, flight } = setup()
    const before = core.camera.position.clone()

    tools.locate({
      kind: 'part',
      id: 'p1',
      label: '泵',
      nodes: ['pump'],
      rank: 0,
    })
    flight.advance(CAMERA_FLIGHT_MS)

    expect(core.camera.position.equals(before)).toBe(false)
  })

  /** 验证命中实体在模型中不存在几何时保持相机不动。 */
  it('命中的实体在模型里没有几何时不动镜头', () => {
    const { tools, core } = setup()
    const before = core.camera.position.clone()

    tools.locate({
      kind: 'part',
      id: 'ghost',
      label: '幽灵',
      nodes: ['not-here'],
      rank: 0,
    })

    expect(core.camera.position.equals(before)).toBe(true)
  })
})

/** 验证剖切轴、位置更新、关闭及重新应用行为。 */
describe('剖切', () => {
  /** 验证默认状态下不启用剖切平面。 */
  it('默认不剖切，渲染器上没有平面', () => {
    const { core } = setup()

    expect(core.renderer.clippingPlanes).toEqual([])
  })

  /** 验证切换剖切轴后会立即更新剖切平面。 */
  it('换了轴当场重算，不用宿主再调一次', async () => {
    const { tools, core } = setup()

    tools.clipAxis.value = 'x'
    await nextTick()

    expect(core.renderer.clippingPlanes).toHaveLength(1)
  })

  /** 验证调整剖切比例会更新剖切平面偏移量。 */
  it('改位置也重算', async () => {
    const { tools, core } = setup()
    tools.clipAxis.value = 'y'
    await nextTick()
    const before = core.renderer.clippingPlanes[0]?.constant

    tools.clipRatio.value = 0.9
    await nextTick()

    expect(core.renderer.clippingPlanes[0]?.constant).not.toBe(before)
  })

  /** 验证关闭剖切后清除渲染器上的剖切平面。 */
  it('切回不剖切时把平面清掉', async () => {
    const { tools, core } = setup()
    tools.clipAxis.value = 'z'
    await nextTick()

    tools.clipAxis.value = 'none'
    await nextTick()

    expect(core.renderer.clippingPlanes).toEqual([])
  })

  /** 验证模型加载后 reapplyClipping 会按当前参数建立剖切平面。 */
  it('reapplyClipping 按模型当下的范围沿用当前轴与位置', async () => {
    const { tools, core } = setup(null)
    tools.clipAxis.value = 'x'
    await nextTick()

    core.modelRoot.add(modelOf('pump'))
    tools.reapplyClipping()

    expect(core.renderer.clippingPlanes).toHaveLength(1)
  })

  /** 验证未启用剖切时调用 reapplyClipping 不改变渲染器状态。 */
  it('没开剖切时 reapplyClipping 不动渲染器', () => {
    const { tools, core } = setup()
    const before = core.renderer.clippingPlanes

    tools.reapplyClipping()

    expect(core.renderer.clippingPlanes).toBe(before)
  })

  /** 验证模型尚未加载时开启剖切不会抛错也不会产生平面。 */
  it('模型还没加载时不炸，也不留下平面', async () => {
    const { tools, core } = setup(null)

    tools.clipAxis.value = 'x'
    await nextTick()

    expect(core.renderer.clippingPlanes).toEqual([])
  })
})

/** 验证两点测量的点击截获、端点连线更新与退出清理契约。 */
describe('两点测量', () => {
  /** 构造用于测试点击截获的指针抬起事件。 */
  function clickAt(): PointerEvent {
    return new PointerEvent('pointerup', {
      clientX: 0,
      clientY: 0,
      bubbles: true,
    })
  }

  /** 验证未开启测量时不截获指针点击事件。 */
  it('没开测量时不截获点击', () => {
    const { tools } = setup()

    expect(tools.interceptClick(clickAt())).toBe(false)
  })

  /** 验证开启测量后无论是否命中模型均截获点击事件。 */
  it('开着测量时一律截获，哪怕没打中模型', () => {
    const { tools } = setup()
    tools.toggleMeasure()

    expect(tools.interceptClick(clickAt())).toBe(true)
  })

  /** 验证不足两个测量点时测得距离为 NaN。 */
  it('还没测满两点时距离是 NaN', () => {
    const { tools } = setup()
    tools.toggleMeasure()

    expect(tools.measured.value).toBeNaN()
  })

  /** 验证测量端点与连线的创建、新一轮重测及退出时的资源释放。 */
  it('保留实测端点与连线，第三次命中开始新一段，退出释放几何', async () => {
    const { tools, core, container } = setup()
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 100, 100),
    )
    core.camera.position.set(0, 0, 3)
    core.camera.lookAt(0, 0, 0)
    core.camera.updateMatrixWorld()
    core.modelRoot.updateMatrixWorld(true)
    tools.toggleMeasure()
    /**
     * 在指定横坐标位置模拟一次测量点击并等待响应式更新。
     * @param x 点击位置的视口横坐标
     */
    const click = async (x: number) => {
      tools.interceptClick(
        new PointerEvent('pointerup', { clientX: x, clientY: 50 }),
      )
      await nextTick()
    }
    await click(50)
    expect(tools.pointCount.value).toBe(1)
    const first = core.scene.getObjectByName('twin-measure-points')
    expect(first).toBeInstanceOf(THREE.Points)
    await click(55)
    expect(tools.measured.value).toBeGreaterThan(0)
    const line = core.scene.getObjectByName('twin-measure-line')
    if (!(line instanceof THREE.Line)) throw new Error('未创建测量线')
    const release = vi.spyOn(line.geometry, 'dispose')
    await click(50)
    expect(release).toHaveBeenCalledOnce()
    expect(tools.pointCount.value).toBe(1)
    expect(core.scene.getObjectByName('twin-measure-line')).toBeUndefined()
    tools.toggleMeasure()
    await nextTick()
    expect(core.scene.getObjectByName('twin-measure-points')).toBeUndefined()
  })

  /** 验证关闭测量模式时清空已记录的测点与距离。 */
  it('关掉测量把测点清干净', () => {
    const { tools } = setup()
    tools.toggleMeasure()
    tools.interceptClick(clickAt())

    tools.toggleMeasure()

    expect(tools.measuring.value).toBe(false)
    expect(tools.measured.value).toBeNaN()
  })
})

/** 验证能量流图例项生成与默认折叠状态。 */
describe('图例', () => {
  /** 验证图例标签根据配置中的能量流类型生成。 */
  it('按配置里的能量流种类出图例', () => {
    const { tools } = setup()

    expect(tools.legend.value.map((item) => item.label)).toEqual(['水'])
  })

  /** 验证图例面板默认处于收起状态。 */
  it('默认收着，点开才显示', () => {
    const { tools } = setup()

    expect(tools.legendOpen.value).toBe(false)
  })
})

/** 验证独立宿主与应用合成器两种截图路径。 */
describe('截图', () => {
  /** 验证独立宿主截图前会渲染一帧并在画布不可读时抛出异常。 */
  it('独立宿主先画一帧再取图，画布不可读时如实给出失败', async () => {
    const { tools, core } = setup()
    const render = vi.spyOn(core.renderer, 'render')
    vi.spyOn(core.renderer.domElement, 'toDataURL').mockImplementation(() => {
      throw new Error('无法读取画布')
    })
    await expect(tools.screenshot()).rejects.toThrow()

    expect(render).toHaveBeenCalled()
  })

  /** 验证应用截图将各图层按预期顺序交给宿主合成器。 */
  it('应用截图把模型、信息牌背板、空间信息牌与标签交给合成器', async () => {
    const { tools, core, container } = setup()
    const exportScene = vi.fn().mockRejectedValue(new Error('合成失败'))
    configureTwinModelHost({ resolveModelUrl: () => '', exportScene })
    try {
      await expect(tools.screenshot()).rejects.toThrow('合成失败')
      expect(exportScene).toHaveBeenCalledWith(container, [
        core.panelCompositor.element,
        core.spatialRenderer.domElement,
        core.renderer.domElement,
        core.labelRenderer.domElement,
      ])
    } finally {
      resetTwinModelHost()
    }
  })
})
