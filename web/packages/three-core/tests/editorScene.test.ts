/**
 * @fileoverview 守编辑视口内核的契约：降级路径不白屏、快速换模型时慢的那次被丢弃且资源释放、
 * 编辑态两条与运行态刻意不同的行为（只认 visible / 自动旋转恒关）、地面网格开关两边同步、
 * 实时值由宿主喂进来且重建覆盖层时会重放、拖动过视口不算点击，
 * 以及卸载后 rAF、Observer、监听与渲染上下文都停掉。
 */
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

const ASSET = 'asset:0192f0aa-0000-7000-8000-000000000001'
const OTHER_ASSET = 'asset:0192f0aa-0000-7000-8000-000000000002'
/** 画布在客户端坐标下的矩形；happy-dom 量不出布局，只能钉死 */
const CANVAS_RECT = new DOMRect(0, 0, 400, 300)
const CENTER_X = 200
const CENTER_Y = 150

type Events = ReturnType<typeof createEvents>

interface Harness {
  container: HTMLDivElement
  renderer: HeadlessRenderer
  canvas: HTMLCanvasElement
  events: Events
  scene: EditorScene
}

interface Deferred {
  promise: Promise<{ scene: THREE.Object3D }>
  settle: (root: THREE.Object3D) => void
}

const mounted: Harness[] = []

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

function deferred(): Deferred {
  let settle: (root: THREE.Object3D) => void = () => undefined
  const promise = new Promise<{ scene: THREE.Object3D }>((resolve) => {
    settle = (root) => resolve({ scene: root })
  })
  return { promise, settle }
}

function twinConfig(overrides: Record<string, unknown> = {}): TwinConfig {
  return normalizeTwinConfig({
    model: { asset: ASSET },
    parts: [{ id: 'part-pump', name: '泵', nodes: ['pump'] }],
    ...overrides,
  })
}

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

/** 某个节点这一刻的材质；外观改的就是它。 */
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

function fixedSource(root: THREE.Object3D): GltfSource {
  return { loadAsync: () => Promise.resolve({ scene: root }) }
}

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

async function ready(
  config: TwinConfig = twinConfig(),
  model: THREE.Object3D = fakeModel(),
): Promise<Harness> {
  const harness = createScene(config, fixedSource(model))
  await flushPromises()
  return harness
}

/** 等渲染循环真的跑过一帧；渲染器记下的那份场景就是断言入口。 */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve())
  })
}

async function renderedScene(harness: Harness): Promise<THREE.Object3D> {
  await nextFrame()
  const last = harness.renderer.renders.at(-1)
  if (last === undefined) throw new Error('渲染循环没有跑过任何一帧')
  return last.scene
}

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

/** CSS2D 覆盖层的对象自带一个 DOM 元素，牌面文本从它上面读。 */
function hasElement(
  object: THREE.Object3D,
): object is THREE.Object3D & { element: HTMLElement } {
  return 'element' in object
}

/** 场景里全部覆盖层卡片的文本，拼成一串。 */
async function cardText(harness: Harness): Promise<string> {
  const scene = await renderedScene(harness)
  const texts: string[] = []
  scene.traverse((object) => {
    if (hasElement(object)) texts.push(object.element.textContent ?? '')
  })
  return texts.join(' ')
}

/** 只喂信息牌那一路，其余各路给空引用。 */
function panelValues(value: number): SceneLayerValues {
  return {
    parts: EMPTY_PART_VALUES,
    anchors: EMPTY_ANCHOR_VALUES,
    arrows: EMPTY_ARROW_VALUES,
    panels: { 'p1::temp': { value } },
    flows: EMPTY_FLOW_VALUES,
  }
}

function press(
  canvas: HTMLCanvasElement,
  type: 'pointerdown' | 'pointerup',
  x: number,
  y: number,
  button = 0,
): void {
  canvas.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, button }))
}

function click(harness: Harness, x: number, y: number): void {
  press(harness.canvas, 'pointerdown', x, y)
  press(harness.canvas, 'pointerup', x, y)
}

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

describe('降级与空态', () => {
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

  it('还没挑模型时是空态，节点名给一份空清单', async () => {
    const source = { loadAsync: vi.fn() }
    const harness = createScene(twinConfig({ model: { asset: '' } }), source)
    await flushPromises()

    expect(harness.events.status).toHaveBeenLastCalledWith('empty', '')
    expect(harness.events.modelNodes).toHaveBeenCalledWith([])
    expect(source.loadAsync).not.toHaveBeenCalled()
  })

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

describe('模型装载', () => {
  it('装载完成后状态转 ready，并把全部命名节点交出去', async () => {
    const harness = await ready()

    expect(harness.events.status).toHaveBeenLastCalledWith('ready', '')
    expect(harness.events.modelNodes).toHaveBeenLastCalledWith(['pump'])
    expect(harness.events.cameraChange).toHaveBeenCalled()
  })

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

  it('装载失败时节点清单也清空，不留上一个模型的节点名', async () => {
    const harness = createScene(twinConfig(), {
      loadAsync: () => Promise.reject(new Error('GLB 解析失败')),
    })
    await flushPromises()

    expect(harness.events.modelNodes).toHaveBeenLastCalledWith([])
  })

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

describe('坐标基准', () => {
  /** 视口里那圈网格与坐标轴所在的位置。 */
  async function helperOrigin(harness: Harness): Promise<number[]> {
    const scene = await renderedScene(harness)
    const helpers = scene.getObjectByName('twin-editor-helpers')
    if (helpers === undefined) throw new Error('参考轴没建出来')
    return helpers.position.toArray()
  }

  it('模型原点那一档：参考轴立在模型原点上，原点也回传给宿主', async () => {
    const harness = await ready(
      twinConfig({ model: { asset: ASSET, position: [4, 1, -2] } }),
    )

    expect(await helperOrigin(harness)).toEqual([4, 1, -2])
    expect(harness.events.frameOrigin).toHaveBeenLastCalledWith([4, 1, -2])
  })

  // ⚠ 高度轴不居中：这正是「前后左右居中、高度跟模型坐标系」的那条口径
  it('模型中心那一档：前后左右挪到包围盒中心，高度仍落在模型原点上', async () => {
    const harness = await ready(
      twinConfig({
        model: { asset: ASSET, coordFrame: 'center', position: [4, 1, -2] },
      }),
      // 边长 2 的盒，本地中心 (10, 5, -6) → 世界中心 (14, 6, -8)
      fakeModel('pump', new THREE.Vector3(10, 5, -6)),
    )

    expect(await helperOrigin(harness)).toEqual([14, 1, -8])
    expect(harness.events.frameOrigin).toHaveBeenLastCalledWith([14, 1, -8])
  })

  // 底座套在一片空地上、光柱不在模型上——这两样都不报错，只能靠这条守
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

  // 模型没了，中心也就没了：不留在上一个模型的中心上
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

describe('地面网格开关', () => {
  /** 视口里那圈网格与坐标轴。 */
  async function helperGroup(harness: Harness): Promise<THREE.Object3D> {
    const scene = await renderedScene(harness)
    const found = scene.getObjectByName('twin-editor-helpers')
    if (found === undefined) throw new Error('参考轴没建出来')
    return found
  }

  it('开着的时候网格与坐标轴都在场上', async () => {
    const harness = await ready(
      twinConfig({ model: { asset: ASSET, showGroundGrid: true } }),
    )

    const group = await helperGroup(harness)

    expect(group.children).toHaveLength(2)
    expect(group.visible).toBe(true)
  })

  // ⚠ 只让大屏那一层认这个开关的话，编辑视口里网格照画，两边画面对不上
  it('关掉之后编辑视口里也不画', async () => {
    const harness = await ready(
      twinConfig({ model: { asset: ASSET, showGroundGrid: false } }),
    )

    expect((await helperGroup(harness)).visible).toBe(false)
  })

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

describe('编辑态刻意与运行态不同的地方', () => {
  it('配了自动旋转也不转，镜头停在原地', async () => {
    const harness = await ready(
      twinConfig({ model: { asset: ASSET, autoRotate: true } }),
    )
    const before = harness.scene.snapshot()

    await nextFrame()
    await nextFrame()

    expect(harness.scene.snapshot().position).toEqual(before.position)
  })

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

  // ⚠ 距离规则不套，但外观必须当场看得见：看不见就等于「调了没反应」，
  //   用户只能存一次、开一次大屏才知道自己配的是什么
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

  // ⚠ 编辑视口不逐帧套距离规则，喂值那一下不重套外观的话，
  //   表现就是「点位的值在变、部件的颜色不动」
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

describe('宿主喂进来的实时值', () => {
  const PANEL = {
    panels: [
      { id: 'p1', name: '泵组', fields: [{ key: 'temp', label: '温度' }] },
    ],
  }

  it('没喂之前读数位置是占位符，不拿旧值冒充', async () => {
    const harness = await ready(twinConfig(PANEL))

    expect(await cardText(harness)).not.toContain('42')
  })

  it('喂一次就把读数刷上牌面', async () => {
    const harness = await ready(twinConfig(PANEL))

    harness.scene.setValues(panelValues(42))

    expect(await cardText(harness)).toContain('42')
  })

  // ⚠ 不重放的话，改一下配置就把读数全刷回占位符，而下一帧数据到来之前一直是那样
  it('换配置重建覆盖层之后，最近一次的读数会重放上去', async () => {
    const harness = await ready(twinConfig(PANEL))
    harness.scene.setValues(panelValues(42))

    harness.scene.setConfig(twinConfig(PANEL))

    expect(await cardText(harness)).toContain('42')
  })
})

describe('视口拾取', () => {
  it('拖过视口不算点击，松手不改选中', async () => {
    const harness = await ready()

    press(harness.canvas, 'pointerdown', CENTER_X, CENTER_Y)
    press(harness.canvas, 'pointerup', CENTER_X + 40, CENTER_Y + 40)

    expect(harness.events.select).not.toHaveBeenCalled()
  })

  it('点空白处给 null', async () => {
    const harness = await ready()

    click(harness, 4, 4)

    expect(harness.events.select).toHaveBeenCalledWith(null)
  })

  it('点中模型上属于某个部件的网格时选中那个部件', async () => {
    const harness = await ready()

    click(harness, CENTER_X, CENTER_Y)

    expect(harness.events.select).toHaveBeenCalledWith({
      kind: 'parts',
      id: 'part-pump',
    })
  })

  it('游戏操作的一次左键只捕获鼠标，不顺手改选中', async () => {
    const harness = await ready()
    harness.scene.setNavigationMode('game')

    click(harness, CENTER_X, CENTER_Y)

    expect(harness.events.select).not.toHaveBeenCalled()
  })

  // ⚠ 松手无条件开回轨道控制的话，游戏档点一下之后滚轮又能推拉镜头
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

  it('左侧选中部件后 Shift 单击把节点交给连续选择，不改当前选中', async () => {
    const harness = await ready()
    harness.scene.setSelection({ kind: 'parts', id: 'part-pump' })

    shiftClick(harness, CENTER_X, CENTER_Y)

    expect(harness.events.marqueeNodes).toHaveBeenCalledWith(['pump'])
    expect(harness.events.select).not.toHaveBeenCalled()
  })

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

  it('左侧选中部件后 Shift 拖动才画框', async () => {
    const harness = await ready()
    harness.scene.setSelection({ kind: 'parts', id: 'part-pump' })

    shiftPress(harness.canvas, 'pointerdown', 40, 40)
    shiftPress(harness.canvas, 'pointermove', 160, 120)

    expect(
      harness.container.querySelector('[data-test="twin-marquee"]'),
    ).not.toBeNull()
  })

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

  it('右键不触发点击', async () => {
    const harness = await ready()

    press(harness.canvas, 'pointerdown', CENTER_X, CENTER_Y, 2)
    press(harness.canvas, 'pointerup', CENTER_X, CENTER_Y, 2)

    expect(harness.events.select).not.toHaveBeenCalled()
  })

  it('节点拾取模式下点模型给出节点名，且不改选中', async () => {
    const harness = await ready()
    harness.scene.setPickMode('node')

    click(harness, CENTER_X, CENTER_Y)

    expect(harness.events.pickNode).toHaveBeenCalledWith('pump')
    expect(harness.events.select).not.toHaveBeenCalled()
  })

  it('位置拾取模式下没命中模型也落到地面上', async () => {
    const harness = await ready(twinConfig({ model: { asset: '' } }))
    harness.scene.setPickMode('position')

    click(harness, CENTER_X, CENTER_Y)

    const point = harness.events.pickPosition.mock.calls[0]?.[0]
    expect(point?.[1]).toBeCloseTo(0, 6)
    expect(harness.events.select).not.toHaveBeenCalled()
  })

  // ⚠ 拾取的那张地面必须与画出来的网格同高，否则「点网格拿到别处的点」
  it('位置拾取的地面跟着基准原点的高度走，不钉在 y=0', async () => {
    const harness = await ready(
      twinConfig({ model: { asset: '', position: [0, 5, 0] } }),
    )
    harness.scene.setPickMode('position')

    click(harness, CENTER_X, CENTER_Y)

    const point = harness.events.pickPosition.mock.calls[0]?.[0]
    expect(point?.[1]).toBeCloseTo(5, 6)
  })

  it('位置拾取模式下点模型表面取表面点', async () => {
    const harness = await ready()
    harness.scene.setPickMode('position')

    click(harness, CENTER_X, CENTER_Y)

    expect(harness.events.pickPosition).toHaveBeenCalledTimes(1)
  })

  it('画布塌成零尺寸时点击不触发任何回调', async () => {
    const harness = await ready()
    vi.spyOn(harness.canvas, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 0, 0),
    )

    click(harness, CENTER_X, CENTER_Y)

    expect(harness.events.select).not.toHaveBeenCalled()
  })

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

  it('拾取模式把光标换成十字，回到浏览态再换回去', async () => {
    const harness = await ready()

    harness.scene.setPickMode('position')
    expect(harness.container.style.cursor).toBe('crosshair')

    harness.scene.setPickMode(null)
    expect(harness.container.style.cursor).toBe('')
  })
})

describe('选中高亮', () => {
  it('选中部件时画出描边框', async () => {
    const harness = await ready()
    harness.scene.setSelection({ kind: 'parts', id: 'part-pump' })
    const scene = await renderedScene(harness)

    expect(scene.getObjectByName('twin-selection-box')?.visible).toBe(true)
  })

  it('选中换成锚点时部件描边框收起', async () => {
    const harness = await ready(
      twinConfig({ anchors: [{ id: 'a1', position: [0, 0, 0] }] }),
    )
    harness.scene.setSelection({ kind: 'parts', id: 'part-pump' })
    harness.scene.setSelection({ kind: 'anchors', id: 'a1' })
    const scene = await renderedScene(harness)

    expect(scene.getObjectByName('twin-selection-box')?.visible).toBe(false)
  })

  it('部件在模型里一个节点都没命中时不画框', async () => {
    const harness = await ready(
      twinConfig({ parts: [{ id: 'part-ghost', nodes: ['nowhere'] }] }),
    )
    harness.scene.setSelection({ kind: 'parts', id: 'part-ghost' })
    const scene = await renderedScene(harness)

    expect(scene.getObjectByName('twin-selection-box')?.visible).toBe(false)
  })
})

describe('取景与机位', () => {
  // 聚焦走飞行异步落位，回传的是终点位姿——落地的插值数学由 cameraFlight 的用例守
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

    // ⚠ 只能约等：`controls.update()` 把机位在球坐标里往返一趟，末位必然有浮点误差
    const pose = harness.scene.snapshot()
    expect(pose.position[0]).toBeCloseTo(1, 6)
    expect(pose.position[1]).toBeCloseTo(2, 6)
    expect(pose.position[2]).toBeCloseTo(3, 6)
    expect(pose.target[0]).toBeCloseTo(4, 6)
    expect(pose.target[1]).toBeCloseTo(5, 6)
    expect(pose.target[2]).toBeCloseTo(6, 6)
    expect(pose.fov).toBe(60)
  })

  it('对焦到不存在的视点时不动镜头', async () => {
    const harness = await ready()
    const before = harness.scene.snapshot()

    harness.scene.focus({ kind: 'cameras', id: 'gone' })

    expect(harness.scene.snapshot()).toEqual(before)
  })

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

describe('卸载收口', () => {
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

  it('卸载后点视口不再触发任何回调', async () => {
    const harness = await ready()

    harness.scene.dispose()
    click(harness, CENTER_X, CENTER_Y)

    expect(harness.events.select).not.toHaveBeenCalled()
  })
})

describe('快照登记', () => {
  it('挂载即以渲染器画布为 host 登记，卸载即注销', async () => {
    const harness = await ready()

    expect(glSnapshotsWithin(harness.container).map((one) => one.host)).toEqual(
      [harness.canvas],
    )

    harness.scene.dispose()
    expect(glSnapshotsWithin(harness.container)).toHaveLength(0)
  })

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

describe('量当前距离', () => {
  /** 相机现在离这个世界坐标多远；断言拿它对，就不必把机位钉死。 */
  function distanceTo(harness: Harness, point: readonly number[]): number {
    const { position } = harness.scene.snapshot()
    return Math.hypot(
      (position[0] ?? 0) - (point[0] ?? 0),
      (position[1] ?? 0) - (point[1] ?? 0),
      (position[2] ?? 0) - (point[2] ?? 0),
    )
  }

  it('轨道那一档量的是相机到轨道中心', async () => {
    const harness = await ready()
    const { target } = harness.scene.snapshot()

    expect(harness.scene.measureDistance('orbit')).toBeCloseTo(
      distanceTo(harness, target),
      6,
    )
  })

  // 部件的 `self` 与 `part-center` 是同一个点，运行态那边也是这么给的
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

  it('选中锚点时本元素那一档量到它的坐标', async () => {
    const harness = await ready(
      twinConfig({ anchors: [{ id: 'a1', position: [0, 4, 0] }] }),
    )
    harness.scene.setSelection({ kind: 'anchors', id: 'a1' })

    expect(harness.scene.measureDistance('self')).toBeCloseTo(
      distanceTo(harness, [0, 4, 0]),
      6,
    )
    // 参考系真的分得开：与轨道那一档不是同一个数
    expect(harness.scene.measureDistance('self')).not.toBeCloseTo(
      harness.scene.measureDistance('orbit') ?? 0,
      3,
    )
  })

  // ⚠ 覆盖层元素不属于任何部件，这一档对它们恒不成立（= 不限制）。
  // 给个数出来会让「配了等于没配」的阈值看起来像配对了
  it('覆盖层元素上的部件中心那一档量不出，给 null', async () => {
    const harness = await ready(
      twinConfig({ anchors: [{ id: 'a1', position: [0, 4, 0] }] }),
    )
    harness.scene.setSelection({ kind: 'anchors', id: 'a1' })

    expect(harness.scene.measureDistance('part-center')).toBeNull()
  })

  // 左栏眼睛关掉的实体在渲染层根本没有条目：问渲染层要基准点会把
  // 「临时藏起来了」误报成「量不出」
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

  it('部件的节点在模型里一个都没命中时量不出，不拿 0 顶替', async () => {
    const harness = await ready(
      twinConfig({ parts: [{ id: 'part-x', nodes: ['模型里没有这个节点'] }] }),
    )
    harness.scene.setSelection({ kind: 'parts', id: 'part-x' })

    expect(harness.scene.measureDistance('self')).toBeNull()
    expect(harness.scene.measureDistance('part-center')).toBeNull()
  })

  it('选的是模型这类单例段时，本元素那一档没有意义，给 null', async () => {
    const harness = await ready()
    harness.scene.setSelection({ kind: 'model' })

    expect(harness.scene.measureDistance('self')).toBeNull()
    expect(harness.scene.measureDistance('orbit')).not.toBeNull()
  })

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
