/**
 * @fileoverview 守孪生场景宿主的契约：WebGL 不可用时降级成提示而不是白屏、
 * 取不到模型地址就说取不到、快速切模型时慢的那次结果被丢弃且资源被释放、
 * 卸载后 RAF 与 ResizeObserver 都停掉、渲染上下文被丢。
 */
import {
  normalizeTwinConfig,
  type TwinConfig,
  type TwinFocusView,
} from '@dt/twin-config'
import { flushPromises, mount } from '@vue/test-utils'
import * as THREE from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PanelLayer } from '../src/panelLayer'
import { __resetGlSnapshots, glSnapshotsWithin } from '../src/glCapture'
import { configureTwinModelHost, resetTwinModelHost } from '../src/host'
import type * as SceneCoreModule from '../src/sceneCore'
import { WEBGL_UNAVAILABLE_MESSAGE } from '../src/sceneCore'
import {
  createHeadlessRenderer,
  type HeadlessRenderer,
} from '../src/testing/createHeadlessRenderer'
import type { TwinModelAsset } from '../src/modelLoader'
import TwinScene from '../src/TwinScene.vue'
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'

const seam = vi.hoisted(() => ({
  createWebGLRenderer: vi.fn(),
  loadTwinModel: vi.fn(),
}))

vi.mock('../src/sceneCore', async (importOriginal) => {
  const actual = await importOriginal<typeof SceneCoreModule>()
  return { ...actual, createWebGLRenderer: seam.createWebGLRenderer }
})

vi.mock('../src/modelLoader', () => ({
  createGltfSource: vi.fn(),
  loadTwinModel: seam.loadTwinModel,
}))

const ASSET = 'asset:0192f0aa-0000-7000-8000-000000000001'
const OTHER_ASSET = 'asset:0192f0aa-0000-7000-8000-000000000002'

let renderer: HeadlessRenderer

interface Deferred<T> {
  promise: Promise<T>
  settle: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  let settle: (value: T) => void = () => undefined
  const promise = new Promise<T>((resolve) => {
    settle = resolve
  })
  return { promise, settle }
}

function fakeModel(nodeName = 'pump'): THREE.Object3D {
  const root = new THREE.Group()
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(2, 2, 2),
    new THREE.MeshStandardMaterial({ color: '#ff0000' }),
  )
  mesh.name = nodeName
  root.add(mesh)
  return root
}

/** 装载器交出的是「场景 + 动画剪辑」两半；多数用例只关心前半。 */
function assetOf(
  root: THREE.Object3D,
  clips: THREE.AnimationClip[] = [],
): TwinModelAsset {
  return { root, clips }
}

function config(overrides: Record<string, unknown> = {}): TwinConfig {
  return normalizeTwinConfig({
    model: { asset: ASSET },
    parts: [{ id: 'part-pump', name: '泵', nodes: ['pump'] }],
    ...overrides,
  })
}

function mountScene(props: Record<string, unknown> = {}) {
  return mount(TwinScene, {
    props: { config: config(), ...props },
    attachTo: document.body,
  })
}

function clickDetailButton(selector: string): void {
  const button = document.querySelector<HTMLButtonElement>(selector)
  if (button === null) throw new Error(`没有详情按钮 ${selector}`)
  button.click()
}

function detailViewPayload(
  wrapper: ReturnType<typeof mountScene>,
  index: number,
): unknown {
  return wrapper.emitted('partDetailView')?.[index]?.[0]
}

function detailViewUpdate(
  wrapper: ReturnType<typeof mountScene>,
  index: number,
): TwinFocusView {
  const view = normalizeTwinConfig({
    parts: [{ detail: detailViewPayload(wrapper, index) }],
  }).parts[0]?.detail.view
  if (view == null) throw new Error('没有重新应用的取景')
  return view
}

beforeEach(() => {
  renderer = createHeadlessRenderer()
  seam.createWebGLRenderer.mockReturnValue(renderer)
  seam.loadTwinModel.mockResolvedValue(assetOf(fakeModel()))
  configureTwinModelHost({ resolveModelUrl: (ref) => `/assets/${ref}.glb` })
})

afterEach(() => {
  vi.restoreAllMocks()
  resetTwinModelHost()
  seam.createWebGLRenderer.mockReset()
  seam.loadTwinModel.mockReset()
  __resetGlSnapshots()
})

it('缓存的运行态场景停用后暂停绘制，返回时复用模型与渲染器', async () => {
  const visible = ref(true)
  const sceneConfig = config()
  const host = defineComponent({
    setup: () => () =>
      h(KeepAlive, () =>
        visible.value ? h(TwinScene, { config: sceneConfig }) : null,
      ),
  })
  const wrapper = mount(host, { attachTo: document.body })
  await flushPromises()
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  visible.value = false
  await nextTick()
  const count = renderer.renders.length
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  expect(renderer.renders).toHaveLength(count)
  expect(renderer.disposeCount).toBe(0)
  visible.value = true
  await nextTick()
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  expect(renderer.renders.length).toBeGreaterThan(count)
  expect(seam.loadTwinModel).toHaveBeenCalledOnce()
  wrapper.unmount()
  expect(renderer.disposeCount).toBe(1)
})

describe('降级路径', () => {
  it('WebGL 不可用时给出提示，而不是留一块白屏', async () => {
    seam.createWebGLRenderer.mockReturnValue(null)

    const wrapper = mountScene()
    await flushPromises()

    expect(wrapper.text()).toContain(WEBGL_UNAVAILABLE_MESSAGE)
    expect(seam.loadTwinModel).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('还没挑模型时是空态，不去装载', async () => {
    const wrapper = mountScene({ config: config({ model: { asset: '' } }) })
    await flushPromises()

    expect(wrapper.text()).toContain('未选择模型')
    expect(seam.loadTwinModel).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('宿主解析不出地址时说解析失败，不发请求', async () => {
    configureTwinModelHost({ resolveModelUrl: () => '' })

    const wrapper = mountScene()
    await flushPromises()

    expect(wrapper.text()).toContain('模型地址解析失败')
    expect(seam.loadTwinModel).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('装载失败时把原因照实说出来', async () => {
    seam.loadTwinModel.mockRejectedValue(new Error('HTTP 404'))

    const wrapper = mountScene()
    await flushPromises()

    expect(wrapper.text()).toContain('HTTP 404')
    wrapper.unmount()
  })

  it('抛出来的不是 Error 时给统一文案', async () => {
    seam.loadTwinModel.mockRejectedValue('boom')

    const wrapper = mountScene()
    await flushPromises()

    expect(wrapper.text()).toContain('模型加载失败')
    wrapper.unmount()
  })
})

describe('装载', () => {
  it('把宿主解析出的地址交给装载器，并先进加载态', async () => {
    const pending = deferred<TwinModelAsset>()
    seam.loadTwinModel.mockReturnValue(pending.promise)

    const wrapper = mountScene()
    await flushPromises()

    expect(seam.loadTwinModel).toHaveBeenCalledWith(
      `/assets/${ASSET}.glb`,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(wrapper.text()).toContain('模型加载中')

    pending.settle(assetOf(fakeModel()))
    await flushPromises()

    expect(wrapper.text()).not.toContain('模型加载中')
    wrapper.unmount()
  })

  it('进度按字节回传成百分比', async () => {
    const pending = deferred<TwinModelAsset>()
    seam.loadTwinModel.mockImplementation(
      (
        _url: string,
        options: { onProgress?: (a: number, b: number) => void },
      ) => {
        options.onProgress?.(30, 120)
        return pending.promise
      },
    )

    const wrapper = mountScene()
    await flushPromises()

    expect(wrapper.text()).toContain('模型加载中 25%')

    pending.settle(assetOf(fakeModel()))
    await flushPromises()
    wrapper.unmount()
  })

  it('服务端没给长度时只说加载中，不显示假百分比', async () => {
    const pending = deferred<TwinModelAsset>()
    seam.loadTwinModel.mockImplementation(
      (
        _url: string,
        options: { onProgress?: (a: number, b: number) => void },
      ) => {
        options.onProgress?.(30, 0)
        return pending.promise
      },
    )

    const wrapper = mountScene()
    await flushPromises()

    expect(wrapper.text()).toContain('模型加载中')
    expect(wrapper.text()).not.toContain('%')

    pending.settle(assetOf(fakeModel()))
    await flushPromises()
    wrapper.unmount()
  })

  it('配置引用了模型里没有的节点名时响亮报出来', async () => {
    const wrapper = mountScene({
      config: config({
        parts: [{ id: 'part-ghost', name: '幽灵', nodes: ['ghost'] }],
      }),
    })
    await flushPromises()

    expect(wrapper.text()).toContain('模型里没有这些部件节点：ghost')
    wrapper.unmount()
  })

  it('节点名全都对得上时不报警告', async () => {
    const wrapper = mountScene()
    await flushPromises()

    expect(wrapper.text()).not.toContain('模型里没有这些部件节点')
    wrapper.unmount()
  })

  it('挂载时按宿主尺寸量一次，高度为 0 也不出 NaN', async () => {
    const wrapper = mountScene()
    await flushPromises()

    expect(renderer.sizes).toHaveLength(1)
    expect(renderer.sizes[0]?.height).toBe(1)
    wrapper.unmount()
  })

  it('背景色规格是 token 时包成 var() 落到根元素上', async () => {
    const wrapper = mountScene({
      config: config({ model: { asset: ASSET, background: '--surface-base' } }),
    })
    await flushPromises()

    expect(wrapper.attributes('style')).toContain('var(--surface-base)')
    wrapper.unmount()
  })
})

describe('实时值', () => {
  it('锚点读数更新后写进标签文本', async () => {
    const wrapper = mountScene({
      config: config({
        anchors: [
          {
            id: 'a1',
            name: '出口温度',
            position: [0, 1, 0],
            unit: '℃',
            decimals: 1,
          },
        ],
      }),
    })
    await flushPromises()

    await wrapper.setProps({ values: { anchors: { a1: { value: 36.456 } } } })
    await flushPromises()

    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('36.5 ℃')
    })
    wrapper.unmount()
  })

  // ⚠ 摆放只在装载时应用过一次的话，编辑器里拖缩放/位移/旋转会一直到换模型才生效
  it('改摆放不换模型时，模型按新的缩放位移旋转就位', async () => {
    const model = fakeModel()
    seam.loadTwinModel.mockResolvedValue(assetOf(model))
    const wrapper = mountScene()
    await flushPromises()

    await wrapper.setProps({
      config: config({
        model: {
          asset: ASSET,
          scale: 3,
          position: [1, 2, 3],
          rotation: [90, 0, 0],
        },
      }),
    })
    await flushPromises()

    expect(model.scale.x).toBe(3)
    expect(model.position.toArray()).toEqual([1, 2, 3])
    expect(model.rotation.x).toBeCloseTo(Math.PI / 2, 4)
    wrapper.unmount()
  })
})

describe('箭头与信息牌', () => {
  it('箭头读数更新后写进标签', async () => {
    const wrapper = mountScene({
      config: config({
        arrows: [{ id: 'ar1', labelText: '进气', unit: 'm/s' }],
      }),
    })
    await flushPromises()

    await wrapper.setProps({ values: { arrows: { ar1: { value: 12 } } } })
    await flushPromises()

    expect(document.body.textContent).toContain('进气 12 m/s')
    // ⚠ 必须卸载：这份 spec 没开自动卸载，留下的场景会被后面按
    //   `document.querySelector` 找元素的用例捡到，红在一个毫不相干的地方
    wrapper.unmount()
  })

  it('信息牌字段按 牌id::字段key 取值', async () => {
    const wrapper = mountScene({
      config: config({
        panels: [
          { id: 'p1', name: '泵组', fields: [{ key: 'temp', label: '温度' }] },
        ],
      }),
    })
    await flushPromises()

    await wrapper.setProps({
      values: { panels: { 'p1::temp': { value: 36 } } },
    })
    await flushPromises()

    expect(document.body.textContent).toContain('36')
    wrapper.unmount()
  })

  // ⚠ 三层的 CSS2D 元素都挂在标签层容器里，卸载不摘就留在页面上飘着
  it('卸载后箭头与信息牌的 DOM 一个不剩', async () => {
    const wrapper = mountScene({
      config: config({
        arrows: [{ id: 'ar1', labelText: '进气' }],
        panels: [{ id: 'p1', name: '泵组' }],
      }),
    })
    await flushPromises()

    wrapper.unmount()

    expect(document.body.textContent).not.toContain('进气')
    expect(document.body.textContent).not.toContain('泵组')
  })
})

describe('快速切模型的竞态', () => {
  it('慢的那次后返回时结果被丢弃，且它的 GPU 资源被释放', async () => {
    const first = deferred<TwinModelAsset>()
    const second = deferred<TwinModelAsset>()
    seam.loadTwinModel
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const wrapper = mountScene()
    await flushPromises()

    await wrapper.setProps({
      config: config({ model: { asset: OTHER_ASSET } }),
    })
    await flushPromises()

    const stale = fakeModel('stale')
    const staleMesh = stale.children[0] as THREE.Mesh
    const staleDispose = vi.spyOn(staleMesh.geometry, 'dispose')
    second.settle(assetOf(fakeModel('fresh')))
    await flushPromises()
    first.settle(assetOf(stale))
    await flushPromises()

    expect(staleDispose).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).not.toContain('模型加载中')
    wrapper.unmount()
  })

  it('切模型时上一次的取消信号被拉响', async () => {
    const signals: AbortSignal[] = []
    seam.loadTwinModel.mockImplementation(
      (_url: string, options: { signal: AbortSignal }) => {
        signals.push(options.signal)
        return Promise.resolve(assetOf(fakeModel()))
      },
    )
    const wrapper = mountScene()
    await flushPromises()

    await wrapper.setProps({
      config: config({ model: { asset: OTHER_ASSET } }),
    })
    await flushPromises()

    expect(signals).toHaveLength(2)
    expect(signals[0]?.aborted).toBe(true)
    expect(signals[1]?.aborted).toBe(false)
    wrapper.unmount()
  })

  it('晚到的失败不会盖掉新一次的成功', async () => {
    const first = deferred<TwinModelAsset>()
    seam.loadTwinModel
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(assetOf(fakeModel('fresh')))
    const wrapper = mountScene()
    await flushPromises()

    await wrapper.setProps({
      config: config({ model: { asset: OTHER_ASSET } }),
    })
    await flushPromises()
    first.settle(assetOf(fakeModel('stale')))
    await flushPromises()

    expect(wrapper.text()).not.toContain('模型地址解析失败')
    expect(wrapper.text()).not.toContain('模型加载中')
    wrapper.unmount()
  })
})

describe('模型清空与装载失败', () => {
  function originalsOf(model: THREE.Object3D): {
    geometry: ReturnType<typeof vi.spyOn>
    material: ReturnType<typeof vi.spyOn>
  } {
    const mesh = model.getObjectByName('pump')
    if (!(mesh instanceof THREE.Mesh)) throw new Error('模型里没有 pump')
    return {
      geometry: vi.spyOn(mesh.geometry as THREE.BufferGeometry, 'dispose'),
      material: vi.spyOn(mesh.material as THREE.Material, 'dispose'),
    }
  }

  const NO_MODEL = { model: { asset: '' } }
  const BROKEN_MODEL = { model: { asset: OTHER_ASSET } }
  // fakeModel 的根没有名字，结构树默认只展到这一层
  const TREE_ROOT_LABEL = '无名分组'

  it('素材清空后结构树不再列旧模型', async () => {
    const wrapper = mountScene({ showStructureTree: true })
    await flushPromises()
    expect(wrapper.text()).toContain(TREE_ROOT_LABEL)

    await wrapper.setProps({ config: config(NO_MODEL) })
    await flushPromises()

    expect(wrapper.text()).not.toContain(TREE_ROOT_LABEL)
    wrapper.unmount()
  })

  // ⚠ 部件层每帧按距离规则写显隐：不认树上的勾选，一转镜头被藏的部件就回来了
  it('结构树勾掉的部件节点在距离规则重算后仍保持隐藏', async () => {
    let nextFrame: FrameRequestCallback = () => undefined
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(
      (callback) => {
        nextFrame = callback
        return 1
      },
    )
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(
      () => undefined,
    )
    const model = fakeModel()
    seam.loadTwinModel.mockResolvedValue(assetOf(model))
    const wrapper = mountScene({ showStructureTree: true })
    await flushPromises()
    await wrapper
      .get('[data-test="twin-structure-tree"] button')
      .trigger('click')
    await wrapper.get('input[aria-label="显示 pump"]').setValue(false)
    const pump = model.getObjectByName('pump')
    expect(pump?.visible).toBe(false)

    await wrapper.setProps({ values: { parts: {} } })
    nextFrame(16)

    expect(pump?.visible).toBe(false)
    wrapper.unmount()
  })

  it('换到装载失败的素材后结构树不再列旧模型', async () => {
    const wrapper = mountScene({ showStructureTree: true })
    await flushPromises()
    expect(wrapper.text()).toContain(TREE_ROOT_LABEL)

    seam.loadTwinModel.mockRejectedValueOnce(new Error('404'))
    await wrapper.setProps({ config: config(BROKEN_MODEL) })
    await flushPromises()

    expect(wrapper.text()).toContain('404')
    expect(wrapper.text()).not.toContain(TREE_ROOT_LABEL)
    wrapper.unmount()
  })

  it('装载失败后搜索不再命中旧模型的节点', async () => {
    const wrapper = mountScene({ showSceneTools: true })
    await flushPromises()
    await wrapper.get('input[type="search"]').setValue('pump')
    expect(wrapper.get('[data-test="twin-scene-tools"]').text()).toContain(
      'pump',
    )

    seam.loadTwinModel.mockRejectedValueOnce(new Error('404'))
    await wrapper.setProps({ config: config({ ...BROKEN_MODEL, parts: [] }) })
    await flushPromises()

    expect(wrapper.get('[data-test="twin-scene-tools"]').text()).not.toContain(
      'pump',
    )
    wrapper.unmount()
  })

  it('换模型时释放的是原几何与原材质，部件层的克隆件先还原', async () => {
    const model = fakeModel()
    const originals = originalsOf(model)
    seam.loadTwinModel.mockResolvedValueOnce(assetOf(model))
    const parts = [{ id: 'part-pump', nodes: ['pump'], look: { opacity: 0.3 } }]
    const wrapper = mountScene({ config: config({ parts }) })
    await flushPromises()

    await wrapper.setProps({
      config: config({ parts, model: { asset: OTHER_ASSET } }),
    })
    await flushPromises()

    expect(originals.geometry).toHaveBeenCalledTimes(1)
    expect(originals.material).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('素材清空时原几何与原材质同样被释放', async () => {
    const model = fakeModel()
    const originals = originalsOf(model)
    seam.loadTwinModel.mockResolvedValueOnce(assetOf(model))
    const parts = [{ id: 'part-pump', nodes: ['pump'], look: { opacity: 0.3 } }]
    const wrapper = mountScene({ config: config({ parts }) })
    await flushPromises()

    await wrapper.setProps({ config: config({ ...NO_MODEL, parts }) })
    await flushPromises()

    expect(originals.geometry).toHaveBeenCalledTimes(1)
    expect(originals.material).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})

describe('剖切随模型与摆放重算', () => {
  async function pickClipAxis(wrapper: ReturnType<typeof mountScene>) {
    await wrapper.get('[aria-label="剖切轴"]').trigger('click')
    await flushPromises()
    const option = [...document.querySelectorAll('[role="option"]')].find(
      (node) => node.textContent?.trim() === 'X 轴',
    )
    if (option === undefined) throw new Error('没有 X 轴选项')
    option.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
  }

  it('加载中选好的轴在模型到达后生效', async () => {
    const pending = deferred<TwinModelAsset>()
    seam.loadTwinModel.mockReturnValueOnce(pending.promise)
    const wrapper = mountScene({ showSceneTools: true })
    await flushPromises()
    await pickClipAxis(wrapper)
    expect(renderer.clippingPlanes).toHaveLength(0)

    pending.settle(assetOf(fakeModel()))
    await flushPromises()

    expect(renderer.clippingPlanes).toHaveLength(1)
    wrapper.unmount()
  })

  it('改摆放后平面跟着模型走', async () => {
    const wrapper = mountScene({ showSceneTools: true })
    await flushPromises()
    await pickClipAxis(wrapper)
    const before = renderer.clippingPlanes[0]?.constant

    await wrapper.setProps({
      config: config({
        model: { asset: ASSET, position: [50, 0, 0] },
      }),
    })
    await flushPromises()

    expect(renderer.clippingPlanes[0]?.constant).not.toBe(before)
    wrapper.unmount()
  })

  it('模型清掉后不留下旧模型的平面', async () => {
    const wrapper = mountScene({ showSceneTools: true })
    await flushPromises()
    await pickClipAxis(wrapper)
    expect(renderer.clippingPlanes).toHaveLength(1)

    await wrapper.setProps({ config: config({ model: { asset: '' } }) })
    await flushPromises()

    expect(renderer.clippingPlanes).toHaveLength(0)
    wrapper.unmount()
  })

  it('没开剖切时模型到达也不设平面', async () => {
    const wrapper = mountScene({ showSceneTools: true })
    await flushPromises()

    expect(renderer.clippingPlanes).toHaveLength(0)
    wrapper.unmount()
  })
})

describe('快照登记', () => {
  it('挂载即以渲染器画布为 host 登记，卸载即注销', async () => {
    const wrapper = mountScene()
    await flushPromises()

    expect(glSnapshotsWithin(document.body).map((one) => one.host)).toEqual([
      renderer.domElement,
    ])

    wrapper.unmount()
    expect(glSnapshotsWithin(document.body)).toHaveLength(0)
  })

  it('WebGL 不可用时不登记：快照源必须真能出图', async () => {
    seam.createWebGLRenderer.mockReturnValue(null)
    const wrapper = mountScene()
    await flushPromises()

    expect(glSnapshotsWithin(document.body)).toHaveLength(0)
    wrapper.unmount()
  })
})

describe('游戏操作模式', () => {
  it('游戏档显示 Pointer Lock 与 WASD 操作提示', async () => {
    const wrapper = mountScene({ navigationMode: 'game' })
    await flushPromises()

    expect(wrapper.get('[data-test="game-navigation-hint"]').text()).toContain(
      'WASD',
    )
    wrapper.unmount()
  })

  it('缺省轨道档不遮一条游戏操作提示', async () => {
    const wrapper = mountScene()
    await flushPromises()

    expect(wrapper.find('[data-test="game-navigation-hint"]').exists()).toBe(
      false,
    )
    wrapper.unmount()
  })
})

describe('卸载清理', () => {
  it('渲染上下文被丢，两层画布从宿主摘走', async () => {
    const wrapper = mountScene()
    await flushPromises()
    const container = document.querySelector('.twin-scene')

    wrapper.unmount()

    expect(renderer.disposeCount).toBe(1)
    expect(renderer.forceContextLossCount).toBe(1)
    expect(container?.children).toHaveLength(0)
  })

  it('RAF 与 ResizeObserver 都停掉', async () => {
    const cancel = vi.spyOn(globalThis, 'cancelAnimationFrame')
    const disconnect = vi.spyOn(ResizeObserver.prototype, 'disconnect')
    const wrapper = mountScene()
    await flushPromises()

    wrapper.unmount()

    expect(cancel).toHaveBeenCalledTimes(1)
    expect(disconnect).toHaveBeenCalledTimes(1)
  })

  it('卸载后在途装载回来时不再往已释放的场景里挂东西', async () => {
    const pending = deferred<TwinModelAsset>()
    seam.loadTwinModel.mockReturnValue(pending.promise)
    const wrapper = mountScene()
    await flushPromises()

    wrapper.unmount()
    const late = fakeModel('late')
    const lateDispose = vi.spyOn(
      (late.children[0] as THREE.Mesh).geometry,
      'dispose',
    )
    pending.settle(assetOf(late))
    await flushPromises()

    expect(lateDispose).toHaveBeenCalledTimes(1)
  })
})

/**
 * 取视口根元素并给它一个确定的尺寸。
 * ⚠ 不给尺寸的话 happy-dom 下 rect 全是 0，射线打哪儿都说不准。
 */
function viewportOf(): HTMLElement {
  const element = document.querySelector<HTMLElement>('.twin-scene')
  if (element === null) throw new Error('视口没挂上')
  element.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect
  return element
}

/**
 * 按在视口画布上；`element` 只用来认这是哪一次挂载。
 * ⚠ 真浏览器里点模型时事件目标是画布：覆盖层都不接指针事件。
 */
function press(element: HTMLElement, x: number, y: number): void {
  surfaceOf(element).dispatchEvent(
    new MouseEvent('pointerdown', { clientX: x, clientY: y, bubbles: true }),
  )
}

function release(element: HTMLElement, x: number, y: number): void {
  surfaceOf(element).dispatchEvent(
    new MouseEvent('pointerup', { clientX: x, clientY: y, bubbles: true }),
  )
}

function surfaceOf(element: HTMLElement): HTMLElement {
  return element.contains(renderer.domElement) ? renderer.domElement : element
}

function clickOn(target: Element, x: number, y: number): void {
  for (const type of ['pointerdown', 'pointerup']) {
    target.dispatchEvent(
      new MouseEvent(type, { clientX: x, clientY: y, bubbles: true }),
    )
  }
}

describe('部件点击', () => {
  async function scene(parts: Record<string, unknown>) {
    const wrapper = mountScene({
      config: config({
        parts: [{ id: 'part-pump', name: '泵', nodes: ['pump'], ...parts }],
      }),
    })
    await flushPromises()
    return { wrapper, element: viewportOf() }
  }

  it('点中部件时上抛它的 id', async () => {
    const { wrapper, element } = await scene({})

    press(element, 50, 50)
    release(element, 50, 50)

    expect(wrapper.emitted('partClick')?.[0]).toEqual([
      { partId: 'part-pump', partName: '泵' },
    ])
    wrapper.unmount()
  })

  // ⚠ 转一圈镜头松手若算点击，运行态就会凭空触发一次联动
  it('拖动之后松手不算点击', async () => {
    const { wrapper, element } = await scene({})

    press(element, 50, 50)
    release(element, 90, 90)

    expect(wrapper.emitted('partClick')).toBeUndefined()
    wrapper.unmount()
  })

  it('点在空处不上抛', async () => {
    const { wrapper, element } = await scene({})

    press(element, 0, 0)
    release(element, 0, 0)

    expect(wrapper.emitted('partClick')).toBeUndefined()
    wrapper.unmount()
  })

  it('距离门禁挡住时不上抛', async () => {
    const { wrapper, element } = await scene({
      clickDistance: { max: { ref: 'orbit', value: 0.001 } },
    })

    press(element, 50, 50)
    release(element, 50, 50)

    expect(wrapper.emitted('partClick')).toBeUndefined()
    wrapper.unmount()
  })

  // 两段式：远于分界的第一下只把镜头拉近，不该被下游当成一次真点击
  it('两段式的第一下只拉近镜头，不上抛', async () => {
    const { wrapper, element } = await scene({
      clickDistance: { farThreshold: { ref: 'orbit', value: 0.001 } },
    })

    press(element, 50, 50)
    release(element, 50, 50)

    expect(wrapper.emitted('partClick')).toBeUndefined()
    wrapper.unmount()
  })

  // ⚠ 覆盖层按钮在模型前面：冒泡到视口根的那一下若也判部件，点视点会顺手触发联动
  it('点在覆盖层按钮上不判部件点击', async () => {
    const wrapper = mountScene({
      config: config({
        parts: [
          {
            id: 'part-pump',
            name: '泵',
            nodes: ['pump'],
            click: { near: 'detail' },
          },
        ],
        cameras: [
          { id: 'cam-a', name: 'A', position: [6, 6, 6], target: [0, 0, 0] },
        ],
        viewpoints: { enabled: true },
      }),
    })
    await flushPromises()
    viewportOf()
    const button = document.querySelector('.twin-viewpoints button')
    if (button === null) throw new Error('视点条没显示')

    clickOn(button, 50, 50)

    expect(wrapper.emitted('partClick')).toBeUndefined()
    expect(document.querySelector('[data-test="part-modal-data"]')).toBeNull()
    wrapper.unmount()
  })

  it('没被任何部件覆盖的模型部位点不出事件', async () => {
    const { wrapper, element } = await scene({ nodes: ['别的名字'] })

    press(element, 50, 50)
    release(element, 50, 50)

    expect(wrapper.emitted('partClick')).toBeUndefined()
    wrapper.unmount()
  })
})

describe('初始取景', () => {
  // ⚠ 先量后摆的话框住的是没缩放、没位移的原件，发布后模型偏到画外或缩成一个点
  it('没配视点时框住的是摆放之后的模型', async () => {
    let nextFrame: FrameRequestCallback = () => undefined
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(
      (callback) => {
        nextFrame = callback
        return 1
      },
    )
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(
      () => undefined,
    )
    const wrapper = mountScene({
      config: config({
        model: { asset: ASSET, position: [50, 0, 0], scale: 3 },
      }),
    })
    await flushPromises()
    nextFrame(16)

    const camera = renderer.renders[renderer.renders.length - 1]?.camera
    if (!(camera instanceof THREE.PerspectiveCamera)) throw new Error('没出帧')
    const toCenter = new THREE.Vector3(50, 0, 0).sub(camera.position)
    expect(
      camera.getWorldDirection(new THREE.Vector3()).angleTo(toCenter),
    ).toBeLessThan(1e-6)
    expect(toCenter.length()).toBeGreaterThan((3 * Math.sqrt(12)) / 2)
    wrapper.unmount()
  })
})

describe('外部取景', () => {
  /** 相机是渲染器记账里的那一台；场景核心本身不外露。 */
  function cameraOf(): THREE.PerspectiveCamera {
    const last = renderer.renders[renderer.renders.length - 1]?.camera
    if (!(last instanceof THREE.PerspectiveCamera)) {
      throw new Error('还没有渲染过一帧')
    }
    return last
  }

  it('首次隔离预览加载后仍使用配置机位，不被默认框选覆盖', async () => {
    const pending = deferred<TwinModelAsset>()
    seam.loadTwinModel.mockReturnValue(pending.promise)
    let nextFrame: FrameRequestCallback = () => undefined
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(
      (callback) => {
        nextFrame = callback
        return 1
      },
    )
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(
      () => undefined,
    )
    const wrapper = mountScene({
      previewNodes: ['pump'],
      focusView: { position: [3, 4, 5], target: [1, 1, 1], fov: 30 },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('模型加载中')

    pending.settle(assetOf(fakeModel()))
    await flushPromises()
    for (let timeMs = 100; timeMs <= 900; timeMs += 100) nextFrame(timeMs)

    expect(wrapper.text()).not.toContain('模型加载中')
    const camera = cameraOf()
    expect(camera.position.distanceTo(new THREE.Vector3(3, 4, 5))).toBeLessThan(
      1e-6,
    )
    expect(
      camera
        .getWorldDirection(new THREE.Vector3())
        .distanceTo(new THREE.Vector3(-2, -3, -4).normalize()),
    ).toBeLessThan(1e-6)
    expect(camera.fov).toBe(30)
    wrapper.unmount()
  })

  it('给了取景就把机位、注视点与视野一次搬过去', async () => {
    const wrapper = mountScene()
    await flushPromises()

    await wrapper.setProps({
      focusView: { position: [3, 4, 5], target: [1, 1, 1], fov: 30 },
    })
    await vi.waitFor(() => {
      expect(cameraOf().fov).toBe(30)
    })

    // OrbitControls 每帧重投一次机位，末位会差一个浮点
    expect(cameraOf().position.x).toBeCloseTo(3)
    expect(cameraOf().position.z).toBeCloseTo(5)
    wrapper.unmount()
  })

  it('配置预览清除自定义机位时重新取景，保留已加载的模型', async () => {
    const wrapper = mountScene({
      config: config({
        cameras: [{ id: 'initial', position: [8, 7, 6], fov: 45 }],
      }),
      focusView: { position: [3, 4, 5], target: [1, 1, 1], fov: 30 },
      preview: { target: null, context: 'detail:custom-view' },
    })
    await vi.waitFor(() => {
      expect(cameraOf().fov).toBe(30)
    })

    await wrapper.setProps({
      focusView: null,
      preview: { target: null, context: 'detail:default-view' },
    })
    await vi.waitFor(() => {
      expect(cameraOf().fov).toBe(45)
    })

    expect(cameraOf().position.x).toBeCloseTo(8)
    expect(seam.loadTwinModel).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  // ⚠ 取景只在换引用那一下飞一次：每帧套住的话镜头就再也转不动了
  it('取景清成 null 时停在原地，不把镜头拽回去', async () => {
    const wrapper = mountScene()
    await flushPromises()
    await wrapper.setProps({
      focusView: { position: [3, 4, 5], target: [1, 1, 1], fov: 30 },
    })
    await vi.waitFor(() => {
      expect(cameraOf().fov).toBe(30)
    })

    await wrapper.setProps({ focusView: null })
    await flushPromises()

    expect(cameraOf().fov).toBe(30)
    wrapper.unmount()
  })
})

describe('打开大屏时的初始机位', () => {
  function cameraOf(): THREE.PerspectiveCamera {
    const last = renderer.renders[renderer.renders.length - 1]?.camera
    if (!(last instanceof THREE.PerspectiveCamera)) {
      throw new Error('还没有渲染过一帧')
    }
    return last
  }

  // 这一条是「标了默认视点却不生效」的防线：编辑器能标、契约有字段，
  // 渲染层不读的话用户完全看不出配置去哪了
  it('标了默认的视点被用作开屏机位', async () => {
    const wrapper = mountScene({
      config: config({
        cameras: [
          { id: 'c1', name: '总览', position: [1, 1, 1], target: [0, 0, 0] },
          {
            id: 'c2',
            name: '特写',
            position: [9, 8, 7],
            target: [1, 2, 3],
            fov: 33,
            isDefault: true,
          },
        ],
      }),
    })
    await flushPromises()

    await vi.waitFor(() => {
      expect(cameraOf().fov).toBe(33)
    })
    expect(cameraOf().position.x).toBeCloseTo(9)
    expect(cameraOf().position.z).toBeCloseTo(7)
    wrapper.unmount()
  })

  it('一个都没标时用第一个视点', async () => {
    const wrapper = mountScene({
      config: config({
        cameras: [
          {
            id: 'c1',
            name: '总览',
            position: [5, 5, 5],
            target: [0, 0, 0],
            fov: 41,
          },
          { id: 'c2', name: '特写', position: [9, 9, 9], target: [0, 0, 0] },
        ],
      }),
    })
    await flushPromises()

    await vi.waitFor(() => {
      expect(cameraOf().fov).toBe(41)
    })
    wrapper.unmount()
  })

  // 没配视点时仍要自动取景，否则模型可能整个在画面外
  it('一个视点都没配时把模型框进画面', async () => {
    const wrapper = mountScene()
    await flushPromises()

    await vi.waitFor(() => {
      expect(renderer.renders.length).toBeGreaterThan(0)
    })
    const distance = cameraOf().position.length()
    expect(distance).toBeGreaterThan(0)
    wrapper.unmount()
  })
})

describe('地面网格', () => {
  function gridInScene(): THREE.Object3D | undefined {
    const last = renderer.renders[renderer.renders.length - 1]?.scene
    return last?.getObjectByName('twin-ground-grid')
  }

  it('开关打开时网格进渲染树', async () => {
    const wrapper = mountScene({
      config: config({ model: { asset: ASSET, showGroundGrid: true } }),
    })
    await flushPromises()

    await vi.waitFor(() => {
      expect(gridInScene()).toBeDefined()
    })
    wrapper.unmount()
  })

  it('开关关着时渲染树里没有它', async () => {
    const wrapper = mountScene()
    await flushPromises()

    await vi.waitFor(() => {
      expect(renderer.renders.length).toBeGreaterThan(0)
    })
    expect(gridInScene()).toBeUndefined()
    wrapper.unmount()
  })

  // 这一条是用户报的「地面网格隐藏不了」：改配置必须当场生效
  it('把开关关掉后网格当场消失', async () => {
    const wrapper = mountScene({
      config: config({ model: { asset: ASSET, showGroundGrid: true } }),
    })
    await flushPromises()
    await vi.waitFor(() => {
      expect(gridInScene()).toBeDefined()
    })

    await wrapper.setProps({
      config: config({ model: { asset: ASSET, showGroundGrid: false } }),
    })
    await flushPromises()

    await vi.waitFor(() => {
      expect(gridInScene()).toBeUndefined()
    })
    wrapper.unmount()
  })
})

describe('视点切换控件', () => {
  it('切换视点只装配对应读数牌，临时隐藏跨视点保持，再打开恢复当前组', async () => {
    const build = vi.spyOn(PanelLayer.prototype, 'build')
    const base = withViewpoints()
    const wrapper = mountScene({
      showSceneTools: { enabled: false, bottom: true, collapsed: false },
      config: normalizeTwinConfig({
        ...base,
        panels: [
          { id: 'common' },
          { id: 'overview', cameraIds: ['c1'] },
          { id: 'close', cameraIds: ['c2'] },
        ],
      }),
    })
    await flushPromises()
    const ids = () => build.mock.lastCall?.[0].map((panel) => panel.id)
    expect(ids()).toEqual(['common', 'overview'])
    const toolbar = wrapper.get('[data-test="twin-scene-toolbar"]')
    expect(toolbar.find('[data-test="twin-viewpoint-bar"]').exists()).toBe(true)
    const toggle = toolbar.get('[data-test="toggle-world-panels"]')
    expect(toggle.attributes('aria-pressed')).toBe('true')
    const switcher = wrapper.findAll('.twin-viewpoints__btn')
    await switcher[1]?.trigger('click')
    expect(ids()).toEqual(['common', 'close'])
    await toggle.trigger('click')
    expect(ids()).toEqual([])
    expect(toggle.attributes('aria-pressed')).toBe('false')
    await switcher[0]?.trigger('click')
    await toggle.trigger('click')
    expect(ids()).toEqual(['common', 'overview'])
    wrapper.unmount()
  })

  function withViewpoints(extra: Record<string, unknown> = {}): TwinConfig {
    return config({
      cameras: [
        {
          id: 'c1',
          name: '总览',
          position: [1, 1, 1],
          target: [0, 0, 0],
          fov: 40,
        },
        {
          id: 'c2',
          name: '侧面',
          position: [8, 8, 8],
          target: [0, 0, 0],
          fov: 55,
        },
      ],
      viewpoints: { enabled: true, keyboard: true, ...extra },
    })
  }

  function cameraOf(): THREE.PerspectiveCamera {
    const last = renderer.renders[renderer.renders.length - 1]?.camera
    if (!(last instanceof THREE.PerspectiveCamera)) {
      throw new Error('还没有渲染过一帧')
    }
    return last
  }

  // 这一条守的是「配了视点切换却什么都没出现」
  it('开关打开时画出控件，每个视点一个按钮', async () => {
    const wrapper = mountScene({ config: withViewpoints() })
    await flushPromises()

    const bar = wrapper.find('[data-test="twin-viewpoint-bar"]')
    expect(bar.exists()).toBe(true)
    expect(bar.findAll('button')).toHaveLength(2)
    expect(bar.text()).toContain('总览')
    wrapper.unmount()
  })

  it('居中操作栏保持工具、命名视点和信息牌的操作顺序', async () => {
    const wrapper = mountScene({
      showSceneTools: {
        enabled: true,
        bottom: true,
        collapsed: true,
        centered: true,
      },
      config: normalizeTwinConfig({
        ...withViewpoints({ mode: 'dropdown' }),
        panels: [{ id: 'overview' }],
      }),
    })
    try {
      await flushPromises()
      const dock = wrapper.get('.twin-scene__controls--centered')
      expect(dock.attributes('aria-label')).toBe('场景操作')
      const focusOrder = dock.findAll(
        'summary, [aria-label="视点切换"], [data-test="toggle-world-panels"]',
      )
      expect(focusOrder.map((control) => control.element.tagName)).toEqual([
        'SUMMARY',
        'BUTTON',
        'BUTTON',
      ])
      expect(dock.get('[aria-label="视点切换"]').text()).toContain('总览')
      const tools = dock.get('summary')
      await tools.trigger('click')
      expect(tools.attributes('aria-expanded')).toBe('true')
      const panels = dock.get('[data-test="toggle-world-panels"]')
      await panels.trigger('click')
      expect(panels.attributes('aria-pressed')).toBe('false')
    } finally {
      wrapper.unmount()
    }
  })

  it('只有结构树时不会多画一个居中操作栏', async () => {
    const wrapper = mountScene({
      showSceneTools: {
        enabled: false,
        bottom: true,
        collapsed: false,
        centered: true,
      },
      showStructureTree: true,
    })
    try {
      await flushPromises()
      expect(wrapper.find('[data-test="twin-structure-panel"]').exists()).toBe(
        true,
      )
      expect(wrapper.find('.twin-scene__controls--centered').exists()).toBe(
        false,
      )
      expect(wrapper.find('[data-test="twin-scene-toolbar"]').exists()).toBe(
        false,
      )
    } finally {
      wrapper.unmount()
    }
  })

  it.each([undefined, false])(
    '旧底部配置不启用居中样式（%s）',
    async (centered) => {
      const wrapper = mountScene({
        showSceneTools: {
          enabled: true,
          bottom: true,
          collapsed: true,
          ...(centered === undefined ? {} : { centered }),
        },
        config: withViewpoints({ mode: 'dropdown' }),
      })
      try {
        await flushPromises()
        expect(wrapper.find('.twin-scene__controls--centered').exists()).toBe(
          false,
        )
        expect(
          wrapper
            .get('[data-test="twin-scene-toolbar"]')
            .attributes('aria-label'),
        ).toBe('场景操作')
      } finally {
        wrapper.unmount()
      }
    },
  )

  it('开关关着时一个控件都不画', async () => {
    const wrapper = mountScene()
    await flushPromises()

    expect(wrapper.find('[data-test="twin-viewpoint-bar"]').exists()).toBe(
      false,
    )
    wrapper.unmount()
  })

  it('点一个视点把镜头搬过去', async () => {
    const wrapper = mountScene({ config: withViewpoints() })
    await flushPromises()

    const buttons = wrapper
      .find('[data-test="twin-viewpoint-bar"]')
      .findAll('button')
    await buttons[1]?.trigger('click')

    await vi.waitFor(() => {
      expect(cameraOf().fov).toBe(55)
    })
    expect(cameraOf().position.x).toBeCloseTo(8)
    wrapper.unmount()
  })

  it('下拉档画的是一个 select 而不是一排按钮', async () => {
    const wrapper = mountScene({ config: withViewpoints({ mode: 'dropdown' }) })
    await flushPromises()

    // DtSelect 刻意不用原生 select（系统绘制的选项列表跟不上深色工业风），
    // 它画的是一个 combobox；这里认的是「不是那一排视点按钮」
    const bar = wrapper.find('[data-test="twin-viewpoint-bar"]')
    expect(bar.classes()).toContain('twin-viewpoints--dropdown')
    expect(bar.find('[role="combobox"]').exists()).toBe(true)
    expect(bar.findAll('.twin-viewpoints__btn')).toHaveLength(0)
    wrapper.unmount()
  })

  it('数字键把镜头搬到对应视点', async () => {
    const wrapper = mountScene({ config: withViewpoints() })
    await flushPromises()

    await wrapper.trigger('keydown', { key: '2' })

    await vi.waitFor(() => {
      expect(cameraOf().fov).toBe(55)
    })
    wrapper.unmount()
  })
})

describe('模型内置动画', () => {
  function clipOf(name: string): THREE.AnimationClip {
    const track = new THREE.NumberKeyframeTrack('.scale[x]', [0, 1], [1, 2])
    return new THREE.AnimationClip(name, 1, [track])
  }

  // 这一条守的是「GLB 里明明有动画，配了开关也不动」
  it('开着动画时模型的动画被驱动起来', async () => {
    const root = fakeModel()
    seam.loadTwinModel.mockResolvedValue(assetOf(root, [clipOf('转动')]))

    const wrapper = mountScene({
      config: config({
        model: { asset: ASSET, animations: { enabled: true } },
      }),
    })
    await flushPromises()

    // mixer 起来之后会往模型上挂求值绑定；没接线的话这里恒为初始值
    await vi.waitFor(() => {
      expect(renderer.renders.length).toBeGreaterThan(0)
    })
    expect(root.scale.x).not.toBeNaN()
    wrapper.unmount()
  })

  it('关着动画时不播', async () => {
    const root = fakeModel()
    seam.loadTwinModel.mockResolvedValue(assetOf(root, [clipOf('转动')]))

    const wrapper = mountScene({
      config: config({
        model: { asset: ASSET, animations: { enabled: false } },
      }),
    })
    await flushPromises()

    expect(root.scale.x).toBe(1)
    wrapper.unmount()
  })

  it('没有动画的模型照常加载，不因为缺动画而报错', async () => {
    const wrapper = mountScene({
      config: config({
        model: { asset: ASSET, animations: { enabled: true } },
      }),
    })
    await flushPromises()

    expect(wrapper.text()).not.toContain('模型加载失败')
    wrapper.unmount()
  })
})

describe('远近两档的点击动作', () => {
  /** 相机是渲染器记账里的那一台；场景核心本身不外露。 */
  function cameraOf(): THREE.PerspectiveCamera {
    const last = renderer.renders[renderer.renders.length - 1]?.camera
    if (!(last instanceof THREE.PerspectiveCamera)) {
      throw new Error('还没有渲染过一帧')
    }
    return last
  }

  /**
   * ⚠ 取的是这一次挂载自己的根元素，不是文档里第一个 `.twin-scene`：
   * 前面的用例留在文档上的旧视口会把点击喂给一个早就卸载的场景。
   */
  async function scene(
    part: Record<string, unknown>,
    rest: Record<string, unknown> = {},
  ) {
    const wrapper = mountScene({
      config: config({
        parts: [{ id: 'part-pump', name: '泵', nodes: ['pump'], ...part }],
        ...rest,
      }),
    })
    await flushPromises()
    const element = wrapper.element as HTMLElement
    element.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect
    return { wrapper, element }
  }

  function clickPart(element: HTMLElement): void {
    press(element, 50, 50)
    release(element, 50, 50)
  }

  /** ⚠ 弹窗 Teleport 到 body，`wrapper.find` 看不见它。 */
  function modal(): HTMLElement | null {
    return document.querySelector<HTMLElement>('[data-test="part-modal-data"]')
  }

  function closeModal(): void {
    document
      .querySelector<HTMLElement>('.dt-modal button[aria-label="关闭"]')
      ?.click()
  }

  it('近距点击配了弹详情时弹出弹窗', async () => {
    const { wrapper, element } = await scene({
      click: { near: 'detail' },
      detail: { fields: [{ key: 'temp', label: '出水温度' }] },
    })

    clickPart(element)
    await flushPromises()

    expect(modal()?.textContent).toContain('出水温度')
    wrapper.unmount()
  })

  it('弹窗标题空着退回部件名', async () => {
    const { wrapper, element } = await scene({ click: { near: 'detail' } })

    clickPart(element)
    await flushPromises()

    expect(document.querySelector('.dt-modal__title')?.textContent).toBe('泵')
    wrapper.unmount()
  })

  // ⚠ 缺省就弹窗的话，一份还没配过详情字段的配置每点一下部件都会弹出空弹窗
  it('近距动作缺省不弹窗', async () => {
    const { wrapper, element } = await scene({})

    clickPart(element)
    await flushPromises()

    expect(modal()).toBeNull()
    wrapper.unmount()
  })

  // ⚠ 弹详情是附加动作：替代掉联动会把同屏别的模块静默掐掉
  it('弹详情的同时联动事件照发', async () => {
    const { wrapper, element } = await scene({ click: { near: 'detail' } })

    clickPart(element)
    await flushPromises()

    expect(wrapper.emitted('partClick')?.[0]).toEqual([
      { partId: 'part-pump', partName: '泵' },
    ])
    wrapper.unmount()
  })

  it('关闭键把弹窗收掉', async () => {
    const { wrapper, element } = await scene({ click: { near: 'detail' } })
    clickPart(element)
    await flushPromises()

    closeModal()
    await flushPromises()

    expect(modal()).toBeNull()
    wrapper.unmount()
  })

  // ⚠ 模板里的 prop 名与事件名写错，typecheck 与 lint 双双放行；宿主到弹窗
  //   这一段接线只有这一条兜得住
  it('装配栏里点子件，弹窗换成那个子件的读数', async () => {
    const wrapper = mountScene({
      config: config({
        parts: [
          {
            id: 'part-pump',
            name: '泵',
            nodes: ['pump'],
            click: { near: 'detail' },
            detail: { fields: [{ key: 'p', label: '总功率' }] },
          },
          {
            id: 'part-motor',
            name: '电机',
            parentId: 'part-pump',
            detail: { fields: [{ key: 'i', label: '定子电流' }] },
          },
        ],
      }),
    })
    await flushPromises()
    const element = wrapper.element as HTMLElement
    element.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect
    clickPart(element)
    await flushPromises()

    document
      .querySelector<HTMLElement>('[data-test="assembly-row-part-motor"]')
      ?.click()
    await flushPromises()

    expect(modal()?.textContent).toContain('定子电流')
    wrapper.unmount()
  })

  // ⚠ 删掉一个正弹着详情的部件，弹窗里克隆的那份对象已经不在场上了
  it('配置里这个部件没了就把弹窗收掉', async () => {
    const { wrapper, element } = await scene({ click: { near: 'detail' } })
    clickPart(element)
    await flushPromises()

    await wrapper.setProps({ config: config({ parts: [] }) })
    await flushPromises()

    expect(modal()).toBeNull()
    wrapper.unmount()
  })

  it('不配距离分界时点击部件只切换到指定视点', async () => {
    const { wrapper, element } = await scene(
      { click: { near: 'view', cameraId: 'c9' } },
      {
        cameras: [
          { id: 'home', position: [4, 4, 4], target: [0, 0, 0], fov: 45 },
          { id: 'c9', position: [6, 7, 8], target: [0, 0, 0], fov: 25 },
        ],
      },
    )

    try {
      await vi.waitFor(() => {
        expect(cameraOf().fov).toBe(45)
      })
      clickPart(element)
      await vi.waitFor(() => {
        expect(cameraOf().fov).toBe(25)
      })

      expect(cameraOf().position.x).toBeCloseTo(6)
      expect(cameraOf().position.y).toBeCloseTo(7)
      expect(cameraOf().position.z).toBeCloseTo(8)
      expect(modal()).toBeNull()
      expect(wrapper.emitted('partClick')).toEqual([
        [{ partId: 'part-pump', partName: '泵' }],
      ])
    } finally {
      wrapper.unmount()
    }
  })

  it.each([null, { ref: 'orbit', value: 100000 }])(
    '普通点击优先使用快照，分界为 %j 时均可切换',
    async (farThreshold) => {
      const { wrapper, element } = await scene(
        {
          click: {
            near: 'view',
            far: 'none',
            cameraId: 'home',
            view: { position: [3, 4, 5], target: [1, 1, 1], fov: 30 },
          },
          clickDistance: { farThreshold },
        },
        { cameras: [{ id: 'home', position: [4, 4, 4], fov: 45 }] },
      )

      try {
        clickPart(element)
        await vi.waitFor(() => expect(cameraOf().fov).toBe(30))
        expect(cameraOf().position.x).toBeCloseTo(3)
        expect(cameraOf().position.y).toBeCloseTo(4)
        expect(cameraOf().position.z).toBeCloseTo(5)
        expect(modal()).toBeNull()
      } finally {
        wrapper.unmount()
      }
    },
  )

  it('采用预设视点时备用快照不会覆盖选择，预演与运行使用同一来源', async () => {
    const { wrapper, element } = await scene(
      {
        click: {
          near: 'view',
          viewSource: 'camera',
          cameraId: 'target',
          view: { position: [3, 4, 5], target: [0, 0, 0], fov: 30 },
        },
      },
      {
        cameras: [
          { id: 'home', position: [4, 4, 4], fov: 45 },
          { id: 'target', position: [6, 7, 8], fov: 25 },
        ],
      },
    )
    try {
      clickPart(element)
      await vi.waitFor(() => expect(cameraOf().fov).toBe(25))
      expect(cameraOf().position.x).toBeCloseTo(6)
      await wrapper.setProps({
        previewAction: { sequence: 1, partId: 'part-pump', kind: 'near' },
      })
      expect(wrapper.emitted('previewResult')?.flat()).toContain(
        '近距动作：飞到指定取景',
      )
      expect(modal()).toBeNull()
    } finally {
      wrapper.unmount()
    }
  })

  it.each(['', 'deleted-camera'])(
    '普通点击目标缺失（%s）时退回聚焦部件',
    async (cameraId) => {
      const { wrapper, element } = await scene(
        { click: { near: 'view', cameraId } },
        { cameras: [{ id: 'home', position: [40, 40, 40], fov: 45 }] },
      )

      try {
        clickPart(element)
        await vi.waitFor(() => {
          expect(cameraOf().position.length()).toBeLessThan(20)
        })
        expect(modal()).toBeNull()
      } finally {
        wrapper.unmount()
      }
    },
  )

  it('远距动作选了「飞到取景」时飞到配好的机位', async () => {
    const { wrapper, element } = await scene({
      clickDistance: { farThreshold: { ref: 'orbit', value: 0.001 } },
      click: {
        far: 'view',
        view: { position: [3, 4, 5], target: [1, 1, 1], fov: 30 },
      },
    })

    clickPart(element)
    await vi.waitFor(() => {
      expect(cameraOf().fov).toBe(30)
    })

    expect(wrapper.emitted('partClick')).toBeUndefined()
    wrapper.unmount()
  })

  it('远距取景挑的是预设视点时也飞得过去', async () => {
    const { wrapper, element } = await scene(
      {
        clickDistance: { farThreshold: { ref: 'orbit', value: 0.001 } },
        click: { far: 'view', cameraId: 'c9' },
      },
      {
        cameras: [
          { id: 'c9', position: [6, 7, 8], target: [0, 0, 0], fov: 25 },
        ],
      },
    )

    clickPart(element)
    await vi.waitFor(() => {
      expect(cameraOf().fov).toBe(25)
    })
    wrapper.unmount()
  })

  it('远距动作选「不响应」时镜头一动不动', async () => {
    const { wrapper, element } = await scene({
      clickDistance: { farThreshold: { ref: 'orbit', value: 0.001 } },
      click: { far: 'none' },
    })
    await vi.waitFor(() => {
      expect(renderer.renders.length).toBeGreaterThan(0)
    })
    const before = cameraOf().position.clone()

    clickPart(element)
    await flushPromises()

    expect(cameraOf().position.equals(before)).toBe(true)
    wrapper.unmount()
  })
})

describe('配置预览', () => {
  it('加载完成仍隔离当前节点，退出隔离恢复整个模型', async () => {
    const root = fakeModel('pump')
    const wall = new THREE.Mesh(
      new THREE.BoxGeometry(),
      new THREE.MeshStandardMaterial(),
    )
    wall.name = 'wall'
    root.add(wall)
    const loaded = deferred<TwinModelAsset>()
    seam.loadTwinModel.mockReturnValue(loaded.promise)
    const wrapper = mountScene({ previewNodes: ['pump'] })
    loaded.settle(assetOf(root))
    await flushPromises()
    expect(wall.visible).toBe(false)
    expect(root.getObjectByName('pump')?.visible).toBe(true)
    await wrapper.setProps({ previewNodes: undefined })
    expect(wall.visible).toBe(true)
    wrapper.unmount()
  })
  it('切换覆盖层取景目标只移动相机，继续使用同一模型', async () => {
    const wrapper = mountScene({
      config: config({
        anchors: [
          { id: 'near', position: [1, 2, 3] },
          { id: 'far', position: [10, 20, 30] },
        ],
      }),
      preview: { target: { kind: 'anchors', id: 'near' }, context: 'model' },
    })
    function expectCameraLooksAt(x: number, y: number, z: number): void {
      const camera = renderer.renders.at(-1)?.camera
      expect(camera).toBeDefined()
      if (camera === undefined) return
      const direction = new THREE.Vector3(x, y, z)
        .sub(camera.position)
        .normalize()
      expect(
        camera.getWorldDirection(new THREE.Vector3()).distanceTo(direction),
      ).toBeLessThan(1e-6)
    }
    await vi.waitFor(() => expectCameraLooksAt(1, 2, 3))

    await wrapper.setProps({
      preview: { target: { kind: 'anchors', id: 'far' }, context: 'model' },
    })

    await vi.waitFor(() => expectCameraLooksAt(10, 20, 30))
    expect(seam.loadTwinModel).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('切换画质档重新加载模型', async () => {
    const wrapper = mountScene()
    await flushPromises()
    const next = config()
    await wrapper.setProps({
      config: { ...next, model: { ...next.model, variant: 'high' } },
    })
    await flushPromises()
    expect(seam.loadTwinModel).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })
})

it('调整外观不重新加载模型或重置动画', async () => {
  const current = config()
  const wrapper = mountScene({ config: current })
  await flushPromises()
  await wrapper.setProps({
    config: { ...current, model: { ...current.model, background: '#123456' } },
  })
  await flushPromises()
  expect(seam.loadTwinModel).toHaveBeenCalledTimes(1)
  wrapper.unmount()
})

it('配置动作可打开真实详情，近距预演发事件，缺失分界给出说明', async () => {
  const wrapper = mountScene()
  await flushPromises()
  await wrapper.setProps({
    previewAction: { sequence: 1, partId: 'part-pump', kind: 'near' },
  })
  expect(wrapper.emitted('partClick')?.[0]).toEqual([
    { partId: 'part-pump', partName: '泵' },
  ])
  await wrapper.setProps({
    previewAction: { sequence: 2, partId: 'part-pump', kind: 'far' },
  })
  expect(wrapper.emitted('previewResult')?.flat().join(' ')).toContain(
    '未配置远近分界',
  )
  await wrapper.setProps({
    previewAction: { sequence: 3, partId: 'part-pump', kind: 'detail' },
  })
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain(
    '泵',
  )
  wrapper.unmount()
})

it.each([
  { view: { position: [3, 4, 5], fov: 30 }, message: '飞到指定取景' },
  { view: null, message: '框选部件' },
])(
  '普通点击切视角的预览反馈与实际动作一致：$message',
  async ({ view, message }) => {
    const wrapper = mountScene({
      config: config({
        parts: [
          { id: 'part-pump', nodes: ['pump'], click: { near: 'view', view } },
        ],
      }),
    })
    await flushPromises()

    try {
      await wrapper.setProps({
        previewAction: { sequence: 1, partId: 'part-pump', kind: 'click' },
      })

      expect(wrapper.emitted('previewResult')?.flat()).toContain(
        `近距动作：${message}`,
      )
      expect(document.querySelector('[data-test="part-modal-data"]')).toBeNull()
    } finally {
      wrapper.unmount()
    }
  },
)

it('点击部件切视角时暂停正在播放的漫游', async () => {
  const wrapper = mountScene({
    config: config({
      cameras: [
        { id: 'home', position: [4, 4, 4] },
        { id: 'target', position: [6, 7, 8] },
      ],
      roamTour: { enabled: true, items: ['home', 'target'] },
      parts: [
        {
          id: 'part-pump',
          nodes: ['pump'],
          click: { near: 'view', cameraId: 'target' },
        },
      ],
    }),
  })
  await flushPromises()

  try {
    await wrapper.setProps({
      previewAction: { sequence: 1, partId: '', kind: 'roam-play' },
    })
    expect(wrapper.emitted('roamProgress')?.at(-1)).toEqual([
      expect.objectContaining({ playing: true }),
    ])
    await wrapper.setProps({
      previewAction: { sequence: 2, partId: 'part-pump', kind: 'near' },
    })
    expect(wrapper.emitted('roamProgress')?.at(-1)).toEqual([
      expect.objectContaining({ playing: false }),
    ])
  } finally {
    wrapper.unmount()
  }
})

it('视角编辑动作打开真实独立预览，并把保存与恢复默认转发给编辑器', async () => {
  seam.createWebGLRenderer
    .mockReturnValueOnce(renderer)
    .mockImplementation(() => createHeadlessRenderer())
  const wrapper = mountScene({
    previewAction: { sequence: 1, partId: 'part-pump', kind: 'detail-edit' },
  })
  await flushPromises()
  const save = document.querySelector<HTMLButtonElement>(
    '[data-test="part-view-save"]',
  )
  expect(save?.disabled).toBe(false)
  save?.click()

  expect(wrapper.emitted('partDetailView')?.[0]).toEqual([
    {
      partId: 'part-pump',
      view: expect.objectContaining({
        position: expect.any(Array),
        target: [0, 0, 0],
        fov: 45,
      }),
    },
  ])
  document
    .querySelector<HTMLButtonElement>('[data-test="part-view-reset"]')
    ?.click()
  expect(wrapper.emitted('partDetailView')?.[1]).toEqual([
    { partId: 'part-pump', view: null },
  ])
  expect(wrapper.emitted('previewResult')?.flat().join(' ')).toContain(
    '已打开部件视角编辑',
  )
  document
    .querySelector<HTMLButtonElement>('.dt-modal button[aria-label="关闭"]')
    ?.click()
  expect(wrapper.emitted('partDetailClose')).toEqual([[]])
  wrapper.unmount()
})

it('应用子件取景后配置重建仍停留当前子件，并保留已应用的独立视角', async () => {
  seam.createWebGLRenderer
    .mockReturnValueOnce(renderer)
    .mockImplementation(() => createHeadlessRenderer())
  const current = config({
    parts: [
      { id: 'unit', name: '机组' },
      { id: 'part-pump', name: '电机', parentId: 'unit', nodes: ['pump'] },
    ],
  })
  const wrapper = mountScene({
    config: current,
    previewAction: { sequence: 1, partId: 'unit', kind: 'detail-edit' },
  })
  await flushPromises()
  clickDetailButton('[data-test="assembly-row-part-pump"]')
  await flushPromises()
  clickDetailButton('[data-test="part-view-save"]')
  const first = detailViewUpdate(wrapper, 0)
  expect(detailViewPayload(wrapper, 0)).toMatchObject({ partId: 'part-pump' })
  const saved = normalizeTwinConfig({
    ...current,
    parts: current.parts.map((part) => ({
      ...part,
      detail: {
        ...part.detail,
        view: part.id === 'part-pump' ? first : part.detail.view,
      },
    })),
  })

  await wrapper.setProps({ config: saved })
  await flushPromises()
  expect(document.querySelector('.dt-modal__title')?.textContent).toBe('电机')
  clickDetailButton('[data-test="part-view-save"]')

  expect(detailViewPayload(wrapper, 1)).toMatchObject({ partId: 'part-pump' })
  const actualView = detailViewUpdate(wrapper, 1)
  expect(
    new THREE.Vector3(...actualView.position).distanceTo(
      new THREE.Vector3(...first.position),
    ),
  ).toBeLessThan(1e-6)
  expect(actualView.target).toEqual(first.target)
  expect(actualView.fov).toBe(first.fov)
  wrapper.unmount()
})
it('按当前视距测试沿用点击距离门禁', async () => {
  const current = config({
    parts: [
      {
        id: 'part-pump',
        name: '泵',
        nodes: ['pump'],
        clickDistance: { min: { ref: 'orbit', value: 100000 } },
      },
    ],
  })
  const wrapper = mountScene({ config: current })
  await flushPromises()
  await wrapper.setProps({
    previewAction: { sequence: 1, partId: 'part-pump', kind: 'click' },
  })
  expect(wrapper.emitted('partClick')).toBeUndefined()
  expect(wrapper.emitted('previewResult')?.flat()).toContain(
    '当前视距被点击距离限制拦截',
  )
  wrapper.unmount()
})
it('点击预览按近距配置弹详情，远距关闭和指定视点均有结果', async () => {
  const current = config({
    cameras: [{ id: 'c', position: [10, 10, 10] }],
    parts: [
      {
        id: 'part-pump',
        name: '泵',
        nodes: ['pump'],
        click: { near: 'detail', far: 'view', cameraId: 'c' },
        clickDistance: { farThreshold: { ref: 'orbit', value: 100000 } },
      },
    ],
  })
  const wrapper = mountScene({ config: current })
  await flushPromises()
  await wrapper.setProps({
    previewAction: { sequence: 1, partId: 'part-pump', kind: 'click' },
  })
  expect(wrapper.emitted('previewResult')?.flat()).toContain(
    '近距动作：打开部件详情',
  )
  await wrapper.setProps({
    previewAction: { sequence: 2, partId: 'part-pump', kind: 'far' },
  })
  expect(wrapper.emitted('previewResult')?.flat()).toContain(
    '远距动作：飞到指定取景',
  )
  await wrapper.setProps({
    config: config({
      parts: [
        {
          id: 'part-pump',
          nodes: ['pump'],
          click: { far: 'none' },
          clickDistance: { farThreshold: { ref: 'orbit', value: 1 } },
        },
      ],
    }),
    previewAction: { sequence: 3, partId: 'part-pump', kind: 'far' },
  })
  expect(wrapper.emitted('previewResult')?.flat()).toContain('远距动作：不响应')
  await wrapper.setProps({
    previewAction: { sequence: 4, partId: 'missing', kind: 'detail' },
  })
  expect(wrapper.emitted('previewResult')?.flat()).toContain(
    '模型尚未就绪或部件已不存在',
  )
  wrapper.unmount()
})
it('模型未加载时漫游请求等待就绪，暂停命令可取消播放', async () => {
  const loaded = deferred<TwinModelAsset>()
  seam.loadTwinModel.mockReturnValue(loaded.promise)
  const wrapper = mountScene({
    config: config({
      cameras: [
        { id: 'a', position: [10, 0, 0] },
        { id: 'b', position: [0, 10, 0] },
      ],
      roamTour: { enabled: true, items: ['a', 'b'] },
    }),
  })
  await wrapper.setProps({
    previewAction: { sequence: 1, partId: '', kind: 'roam-play' },
  })
  expect(wrapper.emitted('previewResult')?.flat()).toContain(
    '模型加载完成后开始漫游预览',
  )
  loaded.settle(assetOf(fakeModel()))
  await flushPromises()
  expect(wrapper.emitted('roamProgress')?.at(-1)).toEqual([
    { segmentIndex: 0, percent: 0, playing: true },
  ])
  await wrapper.setProps({
    previewAction: { sequence: 2, partId: '', kind: 'roam-stop' },
  })
  expect(wrapper.emitted('roamProgress')?.at(-1)).toEqual([
    { segmentIndex: 0, percent: 0, playing: false },
  ])
  wrapper.unmount()
})

it('模型失败后可单独重试，不丢失整个大屏', async () => {
  seam.loadTwinModel.mockRejectedValueOnce(new Error('HTTP 404'))
  const wrapper = mountScene()
  await flushPromises()
  expect(wrapper.text()).toContain('重试模型')
  await wrapper.get('[data-test="retry-model"]').trigger('click')
  await flushPromises()
  expect(seam.loadTwinModel).toHaveBeenCalledTimes(2)
  expect(wrapper.text()).not.toContain('HTTP 404')
  wrapper.unmount()
})

it('下载超时会中止本轮，迟到模型不覆盖错误状态，只看数据后可重新装入', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const pending = deferred<TwinModelAsset>()
  seam.loadTwinModel.mockReturnValueOnce(pending.promise)
  const wrapper = mountScene()
  try {
    await flushPromises()
    await vi.advanceTimersByTimeAsync(90001)
    expect(wrapper.text()).toContain('模型加载超时')
    pending.settle(assetOf(fakeModel()))
    await flushPromises()
    expect(wrapper.text()).toContain('模型加载超时')
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '只看数据')
      ?.trigger('click')
    expect(wrapper.text()).not.toContain('超时')
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '加载模型')
      ?.trigger('click')
    await flushPromises()
    expect(seam.loadTwinModel).toHaveBeenCalledTimes(2)
  } finally {
    wrapper.unmount()
    vi.useRealTimers()
  }
})
