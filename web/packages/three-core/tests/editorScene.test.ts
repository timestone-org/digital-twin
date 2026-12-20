/** @fileoverview 编辑视口内核的降级空态、模型装载竞态丢弃、编辑态差异语义、实时值重放、拾取取景、距离测量与资源清理契约。 */
import type { GltfSource } from '../src/modelLoader'
import { __resetGlSnapshots, glSnapshotsWithin } from '../src/glCapture'
import { configureTwinModelHost, resetTwinModelHost } from '../src/host'
import { WEBGL_UNAVAILABLE_MESSAGE } from '../src/sceneCore'
import {
  createHeadlessRenderer,
  type HeadlessRenderer,
} from '../src/testing/createHeadlessRenderer'
import {
  EMPTY_ANCHOR_VALUES,
  EMPTY_ARROW_VALUES,
  EMPTY_FLOW_VALUES,
  EMPTY_PART_VALUES,
  normalizeTwinConfig,
  type TwinConfig,
} from '@dt/twin-config'

import type { SceneLayerValues } from '../src/sceneLayers'
import { flushPromises } from '@vue/test-utils'
import * as THREE from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  EditorScene,
  type EditorSceneCallbacks,
  type TwinCameraPose,
} from '../src/editorScene'

const ASSET = 'asset:0192f0aa-0000-7000-8000-000000000001' // 测试主模型资源标识
const OTHER_ASSET = 'asset:0192f0aa-0000-7000-8000-000000000002' // 测试替换模型资源标识
const CANVAS_RECT = new DOMRect(0, 0, 400, 300) // 测试画布固定视口矩形
const CENTER_X = 200 // 测试画布中心横坐标
const CENTER_Y = 150 // 测试画布中心纵坐标

/** 编辑器场景回调集合类型。 */
type Events = ReturnType<typeof createEvents>

/** 编辑器场景测试夹具。 */
interface Harness {
  container: HTMLDivElement
  renderer: HeadlessRenderer
  canvas: HTMLCanvasElement
  events: Events
  scene: EditorScene
}

/** 可手动完成的延迟加载承诺对象。 */
interface Deferred {
  promise: Promise<{ scene: THREE.Object3D }>
  settle: (root: THREE.Object3D) => void
}

const mounted: Harness[] = []

/** 创建编辑器场景回调替身集合。 */
function createEvents() {
  return {
    select: vi.fn<EditorSceneCallbacks['select']>(),
    pickNode: vi.fn<EditorSceneCallbacks['pickNode']>(),
    pickPosition: vi.fn<EditorSceneCallbacks['pickPosition']>(),
    modelNodes: vi.fn<EditorSceneCallbacks['modelNodes']>(),
    cameraChange: vi.fn<EditorSceneCallbacks['cameraChange']>(),
    frameOrigin: vi.fn<EditorSceneCallbacks['frameOrigin']>(),
    status: vi.fn<EditorSceneCallbacks['status']>(),
    roamPreview: vi.fn<EditorSceneCallbacks['roamPreview']>(),
    entityTransform: vi.fn<EditorSceneCallbacks['entityTransform']>(),
    entityTransformEnd: vi.fn<EditorSceneCallbacks['entityTransformEnd']>(),
    marqueeNodes: vi.fn<EditorSceneCallbacks['marqueeNodes']>(),
  } satisfies EditorSceneCallbacks
}

/** 创建可手动控制解决时机的延迟加载对象。 */
function deferred(): Deferred {
  /** 延迟加载的默认空解决回调。 */
  let settle: (root: THREE.Object3D) => void = () => undefined
  const promise = new Promise<{ scene: THREE.Object3D }>((resolve) => {
    settle = (root) => resolve({ scene: root })
  })
  return { promise, settle }
}

/**
 * 构造含默认模型与部件的归一化孪生配置。
 * @param overrides 需要覆盖的配置字段
 */
function twinConfig(overrides: Record<string, unknown> = {}): TwinConfig {
  return normalizeTwinConfig({
    model: { asset: ASSET },
    parts: [{ id: 'part-pump', name: '泵', nodes: ['pump'] }],
    ...overrides,
  })
}

/**
 * 构造含单个命名网格的测试模型。
 * @param nodeName 网格节点名称
 * @param position 网格局部坐标
 */
function fakeModel(
  nodeName = 'pump',
  position: THREE.Vector3Like = new THREE.Vector3(),
): THREE.Object3D {
  const root = new THREE.Group()
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(2, 2, 2),
    new THREE.MeshStandardMaterial(),
  )
  mesh.name = nodeName
  mesh.position.set(position.x, position.y, position.z)
  root.add(mesh)
  return root
}

/**
 * 获取模型中指定名称节点上的标准材质。
 * @param model 模型根节点
 * @param name 目标节点名称
 */
function materialOf(
  model: THREE.Object3D,
  name: string,
): THREE.MeshStandardMaterial {
  const found = model.getObjectByName(name)
  const material = found instanceof THREE.Mesh ? found.material : null
  if (!(material instanceof THREE.MeshStandardMaterial)) {
    throw new Error(`${name} 上没有可改的材质`)
  }
  return material
}

/**
 * 构造始终返回指定模型的加载数据源。
 * @param root 固定返回的模型根节点
 */
function fixedSource(root: THREE.Object3D): GltfSource {
  return { loadAsync: () => Promise.resolve({ scene: root }) }
}

/**
 * 创建并登记待清理的编辑场景测试夹具。
 * @param config 初始场景配置
 * @param source 模型加载数据源
 */
function createScene(config: TwinConfig, source: GltfSource): Harness {
  const container = document.createElement('div')
  document.body.append(container)
  const renderer = createHeadlessRenderer()
  const events = createEvents()
  vi.spyOn(renderer.domElement, 'getBoundingClientRect').mockReturnValue(
    CANVAS_RECT,
  )
  const scene = new EditorScene({
    container,
    config,
    on: events,
    createRenderer: () => renderer,
    gltfSource: source,
  })
  const harness: Harness = {
    container,
    renderer,
    canvas: renderer.domElement,
    events,
    scene,
  }
  mounted.push(harness)
  return harness
}

/**
 * 创建编辑场景夹具并等待初始异步装载完成。
 * @param config 初始场景配置
 * @param model 初始测试模型
 */
async function ready(
  config: TwinConfig = twinConfig(),
  model: THREE.Object3D = fakeModel(),
): Promise<Harness> {
  const harness = createScene(config, fixedSource(model))
  await flushPromises()
  return harness
}

/** 等待下一渲染帧完成。 */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve())
  })
}

/**
 * 等待下一帧并返回最新渲染的场景根对象。
 * @param harness 测试夹具
 */
async function renderedScene(harness: Harness): Promise<THREE.Object3D> {
  await nextFrame()
  const last = harness.renderer.renders.at(-1)
  if (last === undefined) throw new Error('渲染循环没有跑过任何一帧')
  return last.scene
}

/** 验证开启标准展台后自动取景与全览视角均完整容纳刻度环。 */
it('开启标准展台后自动取景与全览都容纳整圈刻度', async () => {
  const config = twinConfig()
  const model = new THREE.Mesh(new THREE.BoxGeometry(60, 5, 8))
  const harness = await ready(config, model)
  harness.scene.setConfig(
    twinConfig({
      model: {
        ...config.model,
        sceneEffects: { pedestal: { enabled: true, radius: 1.6 } },
      },
    }),
  )
  const ring = (await renderedScene(harness)).getObjectByName(
    'twin-pedestal-ring',
  )
  if (!ring) throw new Error('场景缺少刻度环')
  /**
   * 校验指定相机位姿下展台刻度环整圈均位于视锥内。
   * @param pose 待校验的相机位姿
   */
  const assertRingFits = (pose: TwinCameraPose): void => {
    const camera = new THREE.PerspectiveCamera(pose.fov, 1, 0.01, 10000)
    camera.position.set(...pose.position)
    camera.lookAt(...pose.target)
    camera.updateMatrixWorld()
    for (let step = 0; step < 36; step++) {
      const angle = (step * Math.PI) / 18
      const point = ring
        .localToWorld(new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0))
        .project(camera)
      expect(Math.max(Math.abs(point.x), Math.abs(point.y))).toBeLessThan(0.93)
    }
  }
  assertRingFits(harness.scene.snapshot())
  harness.scene.focus({ kind: 'model' })
  const pose: TwinCameraPose | undefined =
    harness.events.cameraChange.mock.lastCall?.[0]
  if (!pose) throw new Error('缺少全览机位')
  assertRingFits(pose)
})

/** 验证页签失活时暂停渲染、恢复时保留机位且不提前释放资源。 */
it('页签停用时停止渲染，重新激活沿用相机并在关闭时释放上下文', async () => {
  const harness = await ready()
  await nextFrame()
  const pose = harness.scene.snapshot()
  harness.scene.setActive(false)
  const count = harness.renderer.renders.length
  await nextFrame()
  expect(harness.renderer.renders).toHaveLength(count)
  expect(harness.renderer.disposeCount).toBe(0)
  harness.scene.setActive(true)
  await nextFrame()
  expect(harness.renderer.renders.length).toBeGreaterThan(count)
  expect(harness.scene.snapshot()).toEqual(pose)
})

/**
 * 判断三维对象是否携带覆盖层 DOM 元素。
 * @param object 待判断的三维对象
 */
function hasElement(
  object: THREE.Object3D,
): object is THREE.Object3D & { element: HTMLElement } {
  return 'element' in object
}

/**
 * 收集并拼接场景中全部覆盖层卡片的文本内容。
 * @param harness 测试夹具
 */
async function cardText(harness: Harness): Promise<string> {
  const scene = await renderedScene(harness)
  const texts: string[] = []
  scene.traverse((object) => {
    if (hasElement(object)) texts.push(object.element.textContent ?? '')
  })
  return texts.join(' ')
}

/**
 * 构造仅更新信息牌字段的实时值批次。
 * @param value 温度字段测试值
 */
function panelValues(value: number): SceneLayerValues {
  return {
    parts: EMPTY_PART_VALUES,
    anchors: EMPTY_ANCHOR_VALUES,
    arrows: EMPTY_ARROW_VALUES,
    panels: { 'p1::temp': { value } },
    flows: EMPTY_FLOW_VALUES,
  }
}

/**
 * 向画布派发指针按下或抬起事件。
 * @param canvas 目标画布
 * @param type 事件类型
 * @param x 客户端横坐标
 * @param y 客户端纵坐标
 * @param button 鼠标按键编号
 */
function press(
  canvas: HTMLCanvasElement,
  type: 'pointerdown' | 'pointerup',
  x: number,
  y: number,
  button = 0,
): void {
  canvas.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, button }))
}

/**
 * 在测试画布指定坐标执行一次左键点击。
 * @param harness 测试夹具
 * @param x 客户端横坐标
 * @param y 客户端纵坐标
 */
function click(harness: Harness, x: number, y: number): void {
  press(harness.canvas, 'pointerdown', x, y)
  press(harness.canvas, 'pointerup', x, y)
}

/**
 * 向画布派发按住 Shift 的指针事件。
 * @param canvas 目标画布
 * @param type 事件类型
 * @param x 客户端横坐标
 * @param y 客户端纵坐标
 */
function shiftPress(
  canvas: HTMLCanvasElement,
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  x: number,
  y: number,
): void {
  canvas.dispatchEvent(
    new MouseEvent(type, {
      clientX: x,
      clientY: y,
      button: 0,
      shiftKey: true,
    }),
  )
}

/**
 * 在测试画布指定坐标执行一次按住 Shift 的点击。
 * @param harness 测试夹具
 * @param x 客户端横坐标
 * @param y 客户端纵坐标
 */
function shiftClick(harness: Harness, x: number, y: number): void {
  shiftPress(harness.canvas, 'pointerdown', x, y)
  shiftPress(harness.canvas, 'pointerup', x, y)
}

beforeEach(() => {
  configureTwinModelHost({ resolveModelUrl: (ref) => `/assets/${ref}.glb` })
})

afterEach(() => {
  for (const harness of mounted.splice(0)) {
    harness.scene.dispose()
    harness.container.remove()
  }
  resetTwinModelHost()
  vi.restoreAllMocks()
  __resetGlSnapshots()
})

/** 验证编辑视口的渲染降级、空模型与地址/装载错误状态。 */
describe('降级与空态', () => {
  /** 验证 WebGL 不可用时上报错误且不发起模型加载。 */
  it('WebGL 不可用时给出提示，且不去装载模型', () => {
    const events = createEvents()
    const source = { loadAsync: vi.fn() }
    const container = document.createElement('div')

    const scene = new EditorScene({
      container,
      config: twinConfig(),
      on: events,
      createRenderer: () => null,
      gltfSource: source,
    })

    expect(events.status).toHaveBeenCalledWith(
      'error',
      WEBGL_UNAVAILABLE_MESSAGE,
    )
    expect(source.loadAsync).not.toHaveBeenCalled()
    scene.dispose()
  })

  /** 验证未选择模型时处于空态且输出空节点清单。 */
  it('还没挑模型时是空态，节点名给一份空清单', async () => {
    const source = { loadAsync: vi.fn() }
    const harness = createScene(twinConfig({ model: { asset: '' } }), source)
    await flushPromises()

    expect(harness.events.status).toHaveBeenLastCalledWith('empty', '')
    expect(harness.events.modelNodes).toHaveBeenCalledWith([])
    expect(source.loadAsync).not.toHaveBeenCalled()
  })

  /** 验证模型地址解析失败时上报错误且不发起加载。 */
  it('宿主解析不出地址时说解析失败，不发请求', async () => {
    configureTwinModelHost({ resolveModelUrl: () => '' })
    const source = { loadAsync: vi.fn() }
    const harness = createScene(twinConfig(), source)
    await flushPromises()

    expect(harness.events.status).toHaveBeenLastCalledWith(
      'error',
      expect.stringContaining('模型地址解析失败'),
    )
    expect(source.loadAsync).not.toHaveBeenCalled()
  })

  /** 验证模型装载抛错时转入错误状态并保留原因。 */
  it('装载抛错时状态转 error 并带上原因', async () => {
    const harness = createScene(twinConfig(), {
      loadAsync: () => Promise.reject(new Error('GLB 解析失败')),
    })
    await flushPromises()

    expect(harness.events.status).toHaveBeenLastCalledWith(
      'error',
      'GLB 解析失败',
    )
  })
})

/** 验证编辑视口模型装载、变体切换、竞态丢弃与卸载保护。 */
describe('模型装载', () => {
  /** 验证装载成功后状态就绪并上报模型命名节点列表。 */
  it('装载完成后状态转 ready，并把全部命名节点交出去', async () => {
    const harness = await ready()

    expect(harness.events.status).toHaveBeenLastCalledWith('ready', '')
    expect(harness.events.modelNodes).toHaveBeenLastCalledWith(['pump'])
    expect(harness.events.cameraChange).toHaveBeenCalled()
  })

  /** 验证装载模型时使用配置选定的压缩档位解析地址。 */
  it('装载用配置里选的压缩档解析地址，不恒取原件', async () => {
    configureTwinModelHost({
      resolveModelUrl: (ref, variant) => `/assets/${ref}/${variant}.glb`,
    })
    const source = {
      loadAsync: vi.fn(() => Promise.resolve({ scene: fakeModel() })),
    }
    createScene(
      twinConfig({ model: { asset: ASSET, variant: 'medium' } }),
      source,
    )
    await flushPromises()

    expect(source.loadAsync).toHaveBeenCalledWith(
      `/assets/${ASSET}/medium.glb`,
      expect.any(Function),
      expect.any(AbortSignal),
    )
  })

  /** 验证切换压缩档位会按新档位地址重新装载模型。 */
  it('只换压缩档也会重新装载，用的是新档位的地址', async () => {
    configureTwinModelHost({
      resolveModelUrl: (ref, variant) => `/assets/${ref}/${variant}.glb`,
    })
    const source = {
      loadAsync: vi.fn(() => Promise.resolve({ scene: fakeModel() })),
    }
    const harness = createScene(
      twinConfig({ model: { asset: ASSET, variant: 'original' } }),
      source,
    )
    await flushPromises()

    harness.scene.setConfig(
      twinConfig({ model: { asset: ASSET, variant: 'low' } }),
    )
    await flushPromises()

    expect(source.loadAsync).toHaveBeenCalledTimes(2)
    expect(source.loadAsync).toHaveBeenLastCalledWith(
      `/assets/${ASSET}/low.glb`,
      expect.any(Function),
      expect.any(AbortSignal),
    )
  })

  /** 验证过期的慢速装载结果被丢弃且释放其 GPU 资源。 */
  it('慢的那次装载后返回时结果被丢弃，它的 GPU 资源一并释放', async () => {
    const slow = deferred()
    const fast = deferred()
    let call = 0
    const harness = createScene(twinConfig(), {
      loadAsync: () => (call++ === 0 ? slow.promise : fast.promise),
    })
    const slowModel = fakeModel('slow')
    const slowMesh = slowModel.children[0] as THREE.Mesh
    const geometryDispose = vi.spyOn(slowMesh.geometry, 'dispose')

    harness.scene.setConfig(twinConfig({ model: { asset: OTHER_ASSET } }))
    fast.settle(fakeModel('fast'))
    await flushPromises()
    slow.settle(slowModel)
    await flushPromises()

    expect(geometryDispose).toHaveBeenCalledTimes(1)
    expect(harness.events.modelNodes).toHaveBeenLastCalledWith(['fast'])
  })

  /** 验证切换模型配置后覆盖层配置立即更新而无需等待新模型完成。 */
  it('换模型那一下配置立刻生效，不必等装载有结果', async () => {
    const pending = deferred()
    let call = 0
    const harness = createScene(twinConfig(), {
      loadAsync: () =>
        call++ === 0
          ? Promise.resolve({ scene: fakeModel() })
          : pending.promise,
    })
    await flushPromises()

    harness.scene.setConfig(
      twinConfig({
        model: { asset: OTHER_ASSET },
        anchors: [{ id: 'a1' }, { id: 'a2' }],
      }),
    )
    const scene = await renderedScene(harness)

    expect(scene.getObjectByName('twin-pick-targets')?.children).toHaveLength(2)
  })

  /** 验证装载失败后清空节点清单而不残留旧模型节点。 */
  it('装载失败时节点清单也清空，不留上一个模型的节点名', async () => {
    const harness = createScene(twinConfig(), {
      loadAsync: () => Promise.reject(new Error('GLB 解析失败')),
    })
    await flushPromises()

    expect(harness.events.modelNodes).toHaveBeenLastCalledWith([])
  })

  /** 验证销毁后迟到的装载结果直接释放资源而不再挂载。 */
  it('卸载后才回来的装载不再往已释放的场景里挂模型', async () => {
    const pending = deferred()
    const harness = createScene(twinConfig(), {
      loadAsync: () => pending.promise,
    })
    const model = fakeModel('late')
    const mesh = model.children[0] as THREE.Mesh
    const geometryDispose = vi.spyOn(mesh.geometry, 'dispose')

    harness.scene.dispose()
    pending.settle(model)
    await flushPromises()

    expect(geometryDispose).toHaveBeenCalledTimes(1)
    expect(harness.events.modelNodes).not.toHaveBeenCalled()
  })
})

/** 验证不同坐标基准模式下参考轴、特效中心与原点的计算。 */
describe('坐标基准', () => {
  /**
   * 获取场景中编辑辅助参考轴组的世界位置。
   * @param harness 测试夹具
   */
  async function helperOrigin(harness: Harness): Promise<number[]> {
    const scene = await renderedScene(harness)
    const helpers = scene.getObjectByName('twin-editor-helpers')
    if (helpers === undefined) throw new Error('参考轴没建出来')
    return helpers.position.toArray()
  }

  /** 验证模型原点模式下参考轴和上报原点均位于模型原点。 */
  it('模型原点那一档：参考轴立在模型原点上，原点也回传给宿主', async () => {
    const harness = await ready(
      twinConfig({ model: { asset: ASSET, position: [4, 1, -2] } }),
    )

    expect(await helperOrigin(harness)).toEqual([4, 1, -2])
    expect(harness.events.frameOrigin).toHaveBeenLastCalledWith([4, 1, -2])
  })

  /** 验证模型中心模式下水平坐标对齐包围盒中心且高度保留模型原点。 */
  it('模型中心那一档：前后左右挪到包围盒中心，高度仍落在模型原点上', async () => {
    const harness = await ready(
      twinConfig({
        model: { asset: ASSET, coordFrame: 'center', position: [4, 1, -2] },
      }),
      fakeModel('pump', new THREE.Vector3(10, 5, -6)),
    )

    expect(await helperOrigin(harness)).toEqual([14, 1, -8])
    expect(harness.events.frameOrigin).toHaveBeenLastCalledWith([14, 1, -8])
  })

  /** 验证场景特效中心随坐标基准同步偏移。 */
  it('场景特效的中心跟着基准走，不钉在世界原点', async () => {
    const harness = await ready(
      twinConfig({
        model: {
          asset: ASSET,
          coordFrame: 'center',
          sceneEffects: { pedestal: { enabled: true } },
        },
      }),
      fakeModel('pump', new THREE.Vector3(10, 5, -6)),
    )
    const scene = await renderedScene(harness)
    const effects = scene.getObjectByName('twin-scene-effects')

    expect(effects?.position.toArray()).toEqual([10, 0, -6])
  })

  /** 验证切换坐标基准时就地重算而无需重载模型。 */
  it('换基准就地重算，不用重新装载模型', async () => {
    const harness = await ready(
      twinConfig({ model: { asset: ASSET } }),
      fakeModel('pump', new THREE.Vector3(10, 0, -6)),
    )

    harness.scene.setConfig(
      twinConfig({ model: { asset: ASSET, coordFrame: 'center' } }),
    )

    expect(await helperOrigin(harness)).toEqual([10, 0, -6])
  })

  /** 验证模型装载失败时原点回退到模型原点位置。 */
  it('模型装载失败时原点退回模型原点', async () => {
    const harness = createScene(
      twinConfig({ model: { asset: ASSET, coordFrame: 'center' } }),
      { loadAsync: () => Promise.reject(new Error('取不到')) },
    )
    await flushPromises()

    expect(harness.events.frameOrigin).not.toHaveBeenCalled()
    expect(await helperOrigin(harness)).toEqual([0, 0, 0])
  })
})

/** 验证编辑视口地面网格开关与配置的实时同步。 */
describe('地面网格开关', () => {
  /**
   * 获取场景中的网格与坐标轴辅助对象组。
   * @param harness 测试夹具
   */
  async function helperGroup(harness: Harness): Promise<THREE.Object3D> {
    const scene = await renderedScene(harness)
    const found = scene.getObjectByName('twin-editor-helpers')
    if (found === undefined) throw new Error('参考轴没建出来')
    return found
  }

  /** 验证开启开关时网格与坐标轴均处于可见状态。 */
  it('开着的时候网格与坐标轴都在场上', async () => {
    const harness = await ready(
      twinConfig({ model: { asset: ASSET, showGroundGrid: true } }),
    )

    const group = await helperGroup(harness)

    expect(group.children).toHaveLength(2)
    expect(group.visible).toBe(true)
  })

  /** 验证关闭开关时编辑视口同步隐藏网格与坐标轴。 */
  it('关掉之后编辑视口里也不画', async () => {
    const harness = await ready(
      twinConfig({ model: { asset: ASSET, showGroundGrid: false } }),
    )

    expect((await helperGroup(harness)).visible).toBe(false)
  })

  /** 验证运行中修改开关时视口即时同步显隐。 */
  it('右栏改一下当场跟着变', async () => {
    const harness = await ready(
      twinConfig({ model: { asset: ASSET, showGroundGrid: true } }),
    )

    harness.scene.setConfig(
      twinConfig({ model: { asset: ASSET, showGroundGrid: false } }),
    )

    expect((await helperGroup(harness)).visible).toBe(false)
  })
})

/** 验证编辑态与运行态在自动旋转、显隐与材质预览方面的差异契约。 */
describe('编辑态刻意与运行态不同的地方', () => {
  /** 验证编辑态忽略自动旋转配置保持镜头静止。 */
  it('配了自动旋转也不转，镜头停在原地', async () => {
    const harness = await ready(
      twinConfig({ model: { asset: ASSET, autoRotate: true } }),
    )
    const before = harness.scene.snapshot()

    await nextFrame()
    await nextFrame()

    expect(harness.scene.snapshot().position).toEqual(before.position)
  })

  /** 验证编辑态部件显隐仅遵循 visible 开关而忽略距离规则。 */
  it('部件只认 visible：置假的隐藏，配了距离规则的仍然可见', async () => {
    const model = fakeModel()
    await ready(
      twinConfig({
        parts: [
          {
            id: 'part-pump',
            nodes: ['pump'],
            visibility: {
              visible: true,
              hideAbove: { ref: 'orbit', value: 0.001 },
            },
          },
        ],
      }),
      model,
    )

    expect(model.getObjectByName('pump')?.visible).toBe(true)
  })

  /** 验证部件显式置为不可见时在编辑视口中隐藏。 */
  it('置为不可见的部件在视口里也是隐藏的', async () => {
    const model = fakeModel()
    await ready(
      twinConfig({
        parts: [{ id: 'part-pump', nodes: ['pump'], visible: false }],
      }),
      model,
    )

    expect(model.getObjectByName('pump')?.visible).toBe(false)
  })

  /** 验证编辑态下部件透明度修改即时生效。 */
  it('透明度当场生效，不必等到运行态', async () => {
    const model = fakeModel()
    await ready(
      twinConfig({
        parts: [{ id: 'part-pump', nodes: ['pump'], look: { opacity: 0.3 } }],
      }),
      model,
    )

    expect(materialOf(model, 'pump').opacity).toBeCloseTo(0.3)
  })

  /** 验证换模时先还原部件层并释放原始几何与材质。 */
  it('换模型时部件层先还原，释放的是原几何与原材质', async () => {
    const model = fakeModel()
    const mesh = model.getObjectByName('pump') as THREE.Mesh
    const geometryDispose = vi.spyOn(mesh.geometry, 'dispose')
    const materialDispose = vi.spyOn(materialOf(model, 'pump'), 'dispose')
    const parts = [{ id: 'part-pump', nodes: ['pump'], look: { opacity: 0.3 } }]
    const next = deferred()
    let call = 0
    const harness = createScene(twinConfig({ parts }), {
      loadAsync: () =>
        call++ === 0 ? Promise.resolve({ scene: model }) : next.promise,
    })
    await flushPromises()

    harness.scene.setConfig(
      twinConfig({ parts, model: { asset: OTHER_ASSET } }),
    )
    next.settle(fakeModel('other'))
    await flushPromises()

    expect(geometryDispose).toHaveBeenCalledTimes(1)
    expect(materialDispose).toHaveBeenCalledTimes(1)
  })

  /** 验证编辑态部件常态色即时渲染且隔离共享材质。 */
  it('常态色当场染上，且不动共用材质的别处', async () => {
    const model = fakeModel()
    await ready(
      twinConfig({
        parts: [
          {
            id: 'part-pump',
            nodes: ['pump'],
            look: { color: '#00ff00', blend: 1 },
          },
        ],
      }),
      model,
    )

    expect(materialOf(model, 'pump').color.getHexString()).toBe('00ff00')
  })

  /** 验证注入实时读数后部件染色规则即时生效。 */
  it('喂进来的读数当场改染色', async () => {
    const model = fakeModel()
    const harness = await ready(
      twinConfig({
        parts: [
          {
            id: 'part-pump',
            nodes: ['pump'],
            look: { blend: 1 },
            tint: {
              stops: [
                { id: 'hot', match: 'range', from: 60, color: '#ff0000' },
              ],
            },
          },
        ],
      }),
      model,
    )

    harness.scene.setValues({
      ...panelValues(0),
      parts: { 'part-pump': { value: 80 } },
    })

    expect(materialOf(model, 'pump').color.getHexString()).toBe('ff0000')
  })
})

/** 验证宿主实时读数注入及配置重建后的读数重放。 */
describe('宿主喂进来的实时值', () => {
  const PANEL = {
    panels: [
      { id: 'p1', name: '泵组', fields: [{ key: 'temp', label: '温度' }] },
    ],
  }

  /** 验证未注入读数前信息牌保持占位符状态。 */
  it('没喂之前读数位置是占位符，不拿旧值冒充', async () => {
    const harness = await ready(twinConfig(PANEL))

    expect(await cardText(harness)).not.toContain('42')
  })

  /** 验证注入读数后信息牌内容即时更新。 */
  it('喂一次就把读数刷上牌面', async () => {
    const harness = await ready(twinConfig(PANEL))

    harness.scene.setValues(panelValues(42))

    expect(await cardText(harness)).toContain('42')
  })

  /** 验证更新配置重建覆盖层后会重放最近一次实时值。 */
  it('换配置重建覆盖层之后，最近一次的读数会重放上去', async () => {
    const harness = await ready(twinConfig(PANEL))
    harness.scene.setValues(panelValues(42))

    harness.scene.setConfig(twinConfig(PANEL))

    expect(await cardText(harness)).toContain('42')
  })
})

/** 验证编辑视口的点击拾取、框选、导航模式与光标状态。 */
describe('视口拾取', () => {
  /** 验证拖拽视口松手后不触发选中变更。 */
  it('拖过视口不算点击，松手不改选中', async () => {
    const harness = await ready()

    press(harness.canvas, 'pointerdown', CENTER_X, CENTER_Y)
    press(harness.canvas, 'pointerup', CENTER_X + 40, CENTER_Y + 40)

    expect(harness.events.select).not.toHaveBeenCalled()
  })

  /** 验证点击空白区域时上报空选中。 */
  it('点空白处给 null', async () => {
    const harness = await ready()

    click(harness, 4, 4)

    expect(harness.events.select).toHaveBeenCalledWith(null)
  })

  /** 验证点击归属部件的网格时选中对应部件。 */
  it('点中模型上属于某个部件的网格时选中那个部件', async () => {
    const harness = await ready()

    click(harness, CENTER_X, CENTER_Y)

    expect(harness.events.select).toHaveBeenCalledWith({
      kind: 'parts',
      id: 'part-pump',
    })
  })

  /** 验证游戏导航模式下左键点击不修改选中状态。 */
  it('游戏操作的一次左键只捕获鼠标，不顺手改选中', async () => {
    const harness = await ready()
    harness.scene.setNavigationMode('game')

    click(harness, CENTER_X, CENTER_Y)

    expect(harness.events.select).not.toHaveBeenCalled()
  })

  /** 验证游戏导航模式下点击后轨道控制仍保持禁用。 */
  it('游戏操作下点一下之后轨道控制仍关着', async () => {
    const harness = await ready()
    harness.scene.setNavigationMode('game')
    const before = harness.scene.snapshot()

    click(harness, CENTER_X, CENTER_Y)
    harness.canvas.dispatchEvent(
      new WheelEvent('wheel', { deltaY: -500, cancelable: true }),
    )

    expect(harness.scene.snapshot()).toEqual(before)
  })

  /** 验证已选中部件时 Shift 单击上报连续选择节点而不改选中项。 */
  it('左侧选中部件后 Shift 单击把节点交给连续选择，不改当前选中', async () => {
    const harness = await ready()
    harness.scene.setSelection({ kind: 'parts', id: 'part-pump' })

    shiftClick(harness, CENTER_X, CENTER_Y)

    expect(harness.events.marqueeNodes).toHaveBeenCalledWith(['pump'])
    expect(harness.events.select).not.toHaveBeenCalled()
  })

  /** 验证未选中部件时 Shift 操作不画框且单击按普通点选处理。 */
  it('左侧没有选中部件时 Shift 不画框，单击仍按普通点选处理', async () => {
    const harness = await ready()

    shiftPress(harness.canvas, 'pointerdown', CENTER_X, CENTER_Y)
    shiftPress(harness.canvas, 'pointermove', CENTER_X + 60, CENTER_Y + 60)

    expect(
      harness.container.querySelector('[data-test="twin-marquee"]'),
    ).toBeNull()

    shiftPress(harness.canvas, 'pointerup', CENTER_X, CENTER_Y)
    shiftClick(harness, CENTER_X, CENTER_Y)

    expect(harness.events.marqueeNodes).not.toHaveBeenCalled()
    expect(harness.events.select).toHaveBeenCalledWith({
      kind: 'parts',
      id: 'part-pump',
    })
  })

  /** 验证已选中部件时 Shift 拖动会显示框选区域。 */
  it('左侧选中部件后 Shift 拖动才画框', async () => {
    const harness = await ready()
    harness.scene.setSelection({ kind: 'parts', id: 'part-pump' })

    shiftPress(harness.canvas, 'pointerdown', 40, 40)
    shiftPress(harness.canvas, 'pointermove', 160, 120)

    expect(
      harness.container.querySelector('[data-test="twin-marquee"]'),
    ).not.toBeNull()
  })

  /** 验证点击锚点标记时优先选中锚点。 */
  it('点中锚点标记时选中那个锚点，模型挡不住它', async () => {
    const harness = await ready(
      twinConfig({ anchors: [{ id: 'a1', position: [0, 0, 0] }] }),
    )

    click(harness, CENTER_X, CENTER_Y)

    expect(harness.events.select).toHaveBeenCalledWith({
      kind: 'anchors',
      id: 'a1',
    })
  })

  /** 验证右键操作不触发选中拾取。 */
  it('右键不触发点击', async () => {
    const harness = await ready()

    press(harness.canvas, 'pointerdown', CENTER_X, CENTER_Y, 2)
    press(harness.canvas, 'pointerup', CENTER_X, CENTER_Y, 2)

    expect(harness.events.select).not.toHaveBeenCalled()
  })

  /** 验证节点拾取模式下返回节点名称且不更改当前选中。 */
  it('节点拾取模式下点模型给出节点名，且不改选中', async () => {
    const harness = await ready()
    harness.scene.setPickMode('node')

    click(harness, CENTER_X, CENTER_Y)

    expect(harness.events.pickNode).toHaveBeenCalledWith('pump')
    expect(harness.events.select).not.toHaveBeenCalled()
  })

  /** 验证位置拾取模式未命中模型时回落到地面平面。 */
  it('位置拾取模式下没命中模型也落到地面上', async () => {
    const harness = await ready(twinConfig({ model: { asset: '' } }))
    harness.scene.setPickMode('position')

    click(harness, CENTER_X, CENTER_Y)

    const point = harness.events.pickPosition.mock.calls[0]?.[0]
    expect(point?.[1]).toBeCloseTo(0, 6)
    expect(harness.events.select).not.toHaveBeenCalled()
  })

  /** 验证位置拾取的参考地面与基准原点高度一致。 */
  it('位置拾取的地面跟着基准原点的高度走，不钉在 y=0', async () => {
    const harness = await ready(
      twinConfig({ model: { asset: '', position: [0, 5, 0] } }),
    )
    harness.scene.setPickMode('position')

    click(harness, CENTER_X, CENTER_Y)

    const point = harness.events.pickPosition.mock.calls[0]?.[0]
    expect(point?.[1]).toBeCloseTo(5, 6)
  })

  /** 验证位置拾取模式点击模型表面时回调命中坐标。 */
  it('位置拾取模式下点模型表面取表面点', async () => {
    const harness = await ready()
    harness.scene.setPickMode('position')

    click(harness, CENTER_X, CENTER_Y)

    expect(harness.events.pickPosition).toHaveBeenCalledTimes(1)
  })

  /** 验证零尺寸画布点击不触发任何拾取回调。 */
  it('画布塌成零尺寸时点击不触发任何回调', async () => {
    const harness = await ready()
    vi.spyOn(harness.canvas, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 0, 0),
    )

    click(harness, CENTER_X, CENTER_Y)

    expect(harness.events.select).not.toHaveBeenCalled()
  })

  /** 验证容器折叠时不计算异常放大标记尺寸。 */
  it('宿主被折叠时不换算标记尺寸，标记不会大到把相机包进去', async () => {
    const harness = await ready(
      twinConfig({ anchors: [{ id: 'a1', position: [0, 0, 0] }] }),
    )
    const scene = await renderedScene(harness)
    const marker = scene.getObjectByName('twin-pick-targets')?.children[0]
    const collapsed = marker?.scale.x ?? 0

    vi.spyOn(harness.container, 'clientHeight', 'get').mockReturnValue(600)
    await nextFrame()

    expect(collapsed).toBeLessThan(1)
    expect(marker?.scale.x).not.toBe(collapsed)
  })

  /** 验证进入和退出拾取模式时同步切换容器光标样式。 */
  it('拾取模式把光标换成十字，回到浏览态再换回去', async () => {
    const harness = await ready()

    harness.scene.setPickMode('position')
    expect(harness.container.style.cursor).toBe('crosshair')

    harness.scene.setPickMode(null)
    expect(harness.container.style.cursor).toBe('')
  })
})

/** 验证选中部件或覆盖层实体时的描边框显隐。 */
describe('选中高亮', () => {
  /** 验证选中有效部件时显示描边框。 */
  it('选中部件时画出描边框', async () => {
    const harness = await ready()
    harness.scene.setSelection({ kind: 'parts', id: 'part-pump' })
    const scene = await renderedScene(harness)

    expect(scene.getObjectByName('twin-selection-box')?.visible).toBe(true)
  })

  /** 验证切换选中到锚点时隐藏部件描边框。 */
  it('选中换成锚点时部件描边框收起', async () => {
    const harness = await ready(
      twinConfig({ anchors: [{ id: 'a1', position: [0, 0, 0] }] }),
    )
    harness.scene.setSelection({ kind: 'parts', id: 'part-pump' })
    harness.scene.setSelection({ kind: 'anchors', id: 'a1' })
    const scene = await renderedScene(harness)

    expect(scene.getObjectByName('twin-selection-box')?.visible).toBe(false)
  })

  /** 验证部件未命中任何模型节点时不显示描边框。 */
  it('部件在模型里一个节点都没命中时不画框', async () => {
    const harness = await ready(
      twinConfig({ parts: [{ id: 'part-ghost', nodes: ['nowhere'] }] }),
    )
    harness.scene.setSelection({ kind: 'parts', id: 'part-ghost' })
    const scene = await renderedScene(harness)

    expect(scene.getObjectByName('twin-selection-box')?.visible).toBe(false)
  })
})

/** 验证编辑视口对焦各类对象及机位快照契约。 */
describe('取景与机位', () => {
  /** 验证对焦部件时上报面向该部件的终点机位。 */
  it('对焦到部件时回传看向那个部件的终点机位', async () => {
    const harness = await ready(
      twinConfig(),
      fakeModel('pump', new THREE.Vector3(10, 0, 0)),
    )
    harness.events.cameraChange.mockClear()

    harness.scene.focus({ kind: 'parts', id: 'part-pump' })

    expect(harness.events.cameraChange).toHaveBeenCalledTimes(1)
    const pose: TwinCameraPose | undefined =
      harness.events.cameraChange.mock.calls[0]?.[0]
    expect(pose?.target[0]).toBeCloseTo(10, 6)
  })

  /** 验证对焦覆盖层实体时上报面向实体落点的终点机位。 */
  it('对焦到实体时回传看向它落点的终点机位', async () => {
    const harness = await ready(
      twinConfig({ anchors: [{ id: 'a1', position: [0, 4, 0] }] }),
    )
    harness.events.cameraChange.mockClear()

    harness.scene.focus({ kind: 'anchors', id: 'a1' })

    const pose: TwinCameraPose | undefined =
      harness.events.cameraChange.mock.calls[0]?.[0]
    expect(pose?.target[1]).toBeCloseTo(4, 6)
  })

  /** 验证对焦到已保存视点时应用对应机位参数。 */
  it('对焦到视点时套用它存下的机位', async () => {
    const harness = await ready(
      twinConfig({
        cameras: [
          {
            id: 'cam-1',
            position: [1, 2, 3],
            target: [4, 5, 6],
            fov: 60,
          },
        ],
      }),
    )

    harness.scene.focus({ kind: 'cameras', id: 'cam-1' })

    const pose = harness.scene.snapshot()
    expect(pose.position[0]).toBeCloseTo(1, 6)
    expect(pose.position[1]).toBeCloseTo(2, 6)
    expect(pose.position[2]).toBeCloseTo(3, 6)
    expect(pose.target[0]).toBeCloseTo(4, 6)
    expect(pose.target[1]).toBeCloseTo(5, 6)
    expect(pose.target[2]).toBeCloseTo(6, 6)
    expect(pose.fov).toBe(60)
  })

  /** 验证对焦不存在的视点时保持当前机位不变。 */
  it('对焦到不存在的视点时不动镜头', async () => {
    const harness = await ready()
    const before = harness.scene.snapshot()

    harness.scene.focus({ kind: 'cameras', id: 'gone' })

    expect(harness.scene.snapshot()).toEqual(before)
  })

  /** 验证场景未初始化时快照返回默认中性机位。 */
  it('场景没装配起来时机位快照给一份中性缺省值', () => {
    const scene = new EditorScene({
      container: document.createElement('div'),
      config: twinConfig(),
      on: createEvents(),
      createRenderer: () => null,
      gltfSource: { loadAsync: vi.fn() },
    })

    expect(scene.snapshot()).toEqual({
      position: [0, 0, 0],
      target: [0, 0, 0],
      fov: 45,
    })
    scene.dispose()
  })
})

/** 验证编辑场景销毁时的资源回收与事件解绑。 */
describe('卸载收口', () => {
  /** 验证销毁时释放渲染上下文、断开监听器并移除画布节点。 */
  it('渲染上下文丢掉、Observer 断开、两层画布都从宿主摘走', async () => {
    const harness = await ready()
    const disconnect = vi.spyOn(ResizeObserver.prototype, 'disconnect')
    const cancel = vi.spyOn(globalThis, 'cancelAnimationFrame')

    harness.scene.dispose()

    expect(harness.renderer.disposeCount).toBe(1)
    expect(harness.renderer.forceContextLossCount).toBe(1)
    expect(disconnect).toHaveBeenCalledTimes(1)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(harness.container.children).toHaveLength(0)
  })

  /** 验证销毁后点击画布不再触发任何回调。 */
  it('卸载后点视口不再触发任何回调', async () => {
    const harness = await ready()

    harness.scene.dispose()
    click(harness, CENTER_X, CENTER_Y)

    expect(harness.events.select).not.toHaveBeenCalled()
  })
})

/** 验证编辑视口渲染快照源的登记与注销。 */
describe('快照登记', () => {
  /** 验证挂载时登记画布快照源并在卸载时注销。 */
  it('挂载即以渲染器画布为 host 登记，卸载即注销', async () => {
    const harness = await ready()

    expect(glSnapshotsWithin(harness.container).map((one) => one.host)).toEqual(
      [harness.canvas],
    )

    harness.scene.dispose()
    expect(glSnapshotsWithin(harness.container)).toHaveLength(0)
  })

  /** 验证 WebGL 不可用时不登记快照源。 */
  it('WebGL 不可用时不登记：快照源必须真能出图', () => {
    const container = document.createElement('div')
    const scene = new EditorScene({
      container,
      config: twinConfig(),
      on: createEvents(),
      createRenderer: () => null,
      gltfSource: { loadAsync: vi.fn() },
    })

    expect(glSnapshotsWithin(container)).toHaveLength(0)
    scene.dispose()
  })
})

/** 验证编辑视口测量当前相机到各参考系距离的行为。 */
describe('量当前距离', () => {
  /**
   * 计算当前相机位置到目标世界坐标的直线距离。
   * @param harness 测试夹具
   * @param point 目标世界坐标
   */
  function distanceTo(harness: Harness, point: readonly number[]): number {
    const { position } = harness.scene.snapshot()
    return Math.hypot(
      (position[0] ?? 0) - (point[0] ?? 0),
      (position[1] ?? 0) - (point[1] ?? 0),
      (position[2] ?? 0) - (point[2] ?? 0),
    )
  }

  /** 验证轨道参考系测量相机到轨道中心的距离。 */
  it('轨道那一档量的是相机到轨道中心', async () => {
    const harness = await ready()
    const { target } = harness.scene.snapshot()

    expect(harness.scene.measureDistance('orbit')).toBeCloseTo(
      distanceTo(harness, target),
      6,
    )
  })

  /** 验证选中部件时两个局部参考系均测量到部件包围盒中心。 */
  it('选中部件时两档都量到它的包围盒中心', async () => {
    const harness = await ready(
      twinConfig(),
      fakeModel('pump', new THREE.Vector3(10, 0, 0)),
    )
    harness.scene.setSelection({ kind: 'parts', id: 'part-pump' })

    const expected = distanceTo(harness, [10, 0, 0])
    expect(harness.scene.measureDistance('part-center')).toBeCloseTo(
      expected,
      4,
    )
    expect(harness.scene.measureDistance('self')).toBeCloseTo(expected, 4)
  })

  /** 验证选中锚点时自身参考系测量到锚点坐标且与轨道距离区分。 */
  it('选中锚点时本元素那一档量到它的坐标', async () => {
    const harness = await ready(
      twinConfig({ anchors: [{ id: 'a1', position: [0, 4, 0] }] }),
    )
    harness.scene.setSelection({ kind: 'anchors', id: 'a1' })

    expect(harness.scene.measureDistance('self')).toBeCloseTo(
      distanceTo(harness, [0, 4, 0]),
      6,
    )
    expect(harness.scene.measureDistance('self')).not.toBeCloseTo(
      harness.scene.measureDistance('orbit') ?? 0,
      3,
    )
  })

  /** 验证覆盖层元素不存在部件中心参考系并返回 null。 */
  it('覆盖层元素上的部件中心那一档量不出，给 null', async () => {
    const harness = await ready(
      twinConfig({ anchors: [{ id: 'a1', position: [0, 4, 0] }] }),
    )
    harness.scene.setSelection({ kind: 'anchors', id: 'a1' })

    expect(harness.scene.measureDistance('part-center')).toBeNull()
  })

  /** 验证被隐藏的覆盖层实体仍可正常测量距离。 */
  it('实体被置成不可见时照样量得出来', async () => {
    const harness = await ready(
      twinConfig({
        anchors: [
          { id: 'a1', position: [0, 4, 0], visibility: { visible: false } },
        ],
      }),
    )
    harness.scene.setSelection({ kind: 'anchors', id: 'a1' })

    expect(harness.scene.measureDistance('self')).toBeCloseTo(
      distanceTo(harness, [0, 4, 0]),
      6,
    )
  })

  /** 验证部件未命中任何模型节点时各局部距离测量返回 null。 */
  it('部件的节点在模型里一个都没命中时量不出，不拿 0 顶替', async () => {
    const harness = await ready(
      twinConfig({ parts: [{ id: 'part-x', nodes: ['模型里没有这个节点'] }] }),
    )
    harness.scene.setSelection({ kind: 'parts', id: 'part-x' })

    expect(harness.scene.measureDistance('self')).toBeNull()
    expect(harness.scene.measureDistance('part-center')).toBeNull()
  })

  /** 验证选中模型单例时自身参考系返回 null 而轨道参考系有效。 */
  it('选的是模型这类单例段时，本元素那一档没有意义，给 null', async () => {
    const harness = await ready()
    harness.scene.setSelection({ kind: 'model' })

    expect(harness.scene.measureDistance('self')).toBeNull()
    expect(harness.scene.measureDistance('orbit')).not.toBeNull()
  })

  /** 验证 WebGL 不可用时距离测量返回 null。 */
  it('WebGL 不可用时一律量不出：没有相机就没有距离', () => {
    const container = document.createElement('div')
    const scene = new EditorScene({
      container,
      config: twinConfig(),
      on: createEvents(),
      createRenderer: () => null,
      gltfSource: { loadAsync: vi.fn() },
    })

    expect(scene.measureDistance('orbit')).toBeNull()
    scene.dispose()
  })
})
/** 验证临时隔离仅显示目标部件并在退出后恢复未登记节点可见性。 */
it('临时隔离仅显示选中部件，退出后恢复未登记的模型节点', async () => {
  const model = fakeModel('pump')
  const wall = new THREE.Mesh(
    new THREE.BoxGeometry(),
    new THREE.MeshStandardMaterial(),
  )
  wall.name = 'wall'
  model.add(wall)
  const { scene } = createScene(twinConfig(), fixedSource(model))
  await flushPromises()
  scene.isolatePart('part-pump')
  expect(wall.visible).toBe(false)
  expect(model.getObjectByName('pump')?.visible).toBe(true)
  scene.isolatePart(null)
  expect(wall.visible).toBe(true)
})
