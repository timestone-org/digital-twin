/** @fileoverview 运行态孪生场景宿主的降级空态、模型装载与竞态、覆盖层更新、剖切、拾取交互、机位切换与资源清理契约。 */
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

const ASSET = 'asset:0192f0aa-0000-7000-8000-000000000001' // 测试主模型资源标识
const OTHER_ASSET = 'asset:0192f0aa-0000-7000-8000-000000000002' // 测试替换模型资源标识

let renderer: HeadlessRenderer

/** 可手动完成的延迟承诺对象。 */
interface Deferred<T> {
  promise: Promise<T>
  settle: (value: T) => void
}

/** 创建可手动控制解决时机的延迟承诺对象。 */
function deferred<T>(): Deferred<T> {
  /** 延迟承诺的默认空解决回调。 */
  let settle: (value: T) => void = () => undefined
  const promise = new Promise<T>((resolve) => {
    settle = resolve
  })
  return { promise, settle }
}

/**
 * 构造含单个命名网格的测试模型。
 * @param nodeName 网格节点名称
 */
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

/**
 * 将模型根节点与动画剪辑封装为装载资产对象。
 * @param root 模型根节点
 * @param clips 动画剪辑列表
 */
function assetOf(
  root: THREE.Object3D,
  clips: THREE.AnimationClip[] = [],
): TwinModelAsset {
  return { root, clips }
}

/**
 * 构造含默认模型与部件的归一化孪生配置。
 * @param overrides 需要覆盖的配置字段
 */
function config(overrides: Record<string, unknown> = {}): TwinConfig {
  return normalizeTwinConfig({
    model: { asset: ASSET },
    parts: [{ id: 'part-pump', name: '泵', nodes: ['pump'] }],
    ...overrides,
  })
}

/**
 * 挂载运行态孪生场景测试组件。
 * @param props 需要覆盖的组件属性
 */
function mountScene(props: Record<string, unknown> = {}) {
  return mount(TwinScene, {
    props: { config: config(), ...props },
    attachTo: document.body,
  })
}

/**
 * 点击详情弹窗中的指定按钮。
 * @param selector 目标按钮选择器
 */
function clickDetailButton(selector: string): void {
  const button = document.querySelector<HTMLButtonElement>(selector)
  if (button === null) throw new Error(`没有详情按钮 ${selector}`)
  button.click()
}

/**
 * 获取指定索引的详情视角变更事件载荷。
 * @param wrapper 组件包装器
 * @param index 事件索引
 */
function detailViewPayload(
  wrapper: ReturnType<typeof mountScene>,
  index: number,
): unknown {
  return wrapper.emitted('partDetailView')?.[index]?.[0]
}

/**
 * 规范化并提取指定索引的详情视角更新值。
 * @param wrapper 组件包装器
 * @param index 事件索引
 */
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

/** 验证 KeepAlive 停用后暂停绘制并在恢复时复用模型与渲染器。 */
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

/** 验证渲染不可用、空模型与加载异常时的降级提示行为。 */
describe('降级路径', () => {
  /** 验证 WebGL 不可用时显示错误提示且不发起装载。 */
  it('WebGL 不可用时给出提示，而不是留一块白屏', async () => {
    seam.createWebGLRenderer.mockReturnValue(null)

    const wrapper = mountScene()
    await flushPromises()

    expect(wrapper.text()).toContain(WEBGL_UNAVAILABLE_MESSAGE)
    expect(seam.loadTwinModel).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  /** 验证未配置模型时显示空态提示且不发起装载。 */
  it('还没挑模型时是空态，不去装载', async () => {
    const wrapper = mountScene({ config: config({ model: { asset: '' } }) })
    await flushPromises()

    expect(wrapper.text()).toContain('未选择模型')
    expect(seam.loadTwinModel).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  /** 验证模型地址解析失败时展示错误提示且不发请求。 */
  it('宿主解析不出地址时说解析失败，不发请求', async () => {
    configureTwinModelHost({ resolveModelUrl: () => '' })

    const wrapper = mountScene()
    await flushPromises()

    expect(wrapper.text()).toContain('模型地址解析失败')
    expect(seam.loadTwinModel).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  /** 验证模型装载抛错时原样呈现错误信息。 */
  it('装载失败时把原因照实说出来', async () => {
    seam.loadTwinModel.mockRejectedValue(new Error('HTTP 404'))

    const wrapper = mountScene()
    await flushPromises()

    expect(wrapper.text()).toContain('HTTP 404')
    wrapper.unmount()
  })

  /** 验证非 Error 异常时呈现统一的失败文案。 */
  it('抛出来的不是 Error 时给统一文案', async () => {
    seam.loadTwinModel.mockRejectedValue('boom')

    const wrapper = mountScene()
    await flushPromises()

    expect(wrapper.text()).toContain('模型加载失败')
    wrapper.unmount()
  })
})

/** 验证模型装载流程、进度提示、节点校验、初始尺寸与背景样式。 */
describe('装载', () => {
  /** 验证传入解析后的地址发起装载并先展示加载态。 */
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

  /** 验证总字节数已知时按百分比展示装载进度。 */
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

  /** 验证总字节数未知时不展示虚构的百分比。 */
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

  /** 验证配置引用了模型中缺失的节点名时显示警告信息。 */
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

  /** 验证全部配置节点均存在时不显示缺失警告。 */
  it('节点名全都对得上时不报警告', async () => {
    const wrapper = mountScene()
    await flushPromises()

    expect(wrapper.text()).not.toContain('模型里没有这些部件节点')
    wrapper.unmount()
  })

  /** 验证挂载时完成初始尺寸测量且零高度兜底为正值。 */
  it('挂载时按宿主尺寸量一次，高度为 0 也不出 NaN', async () => {
    const wrapper = mountScene()
    await flushPromises()

    expect(renderer.sizes).toHaveLength(1)
    expect(renderer.sizes[0]?.height).toBe(1)
    wrapper.unmount()
  })

  /** 验证 token 背景色会被包装为 CSS var() 应用于根元素。 */
  it('背景色规格是 token 时包成 var() 落到根元素上', async () => {
    const wrapper = mountScene({
      config: config({ model: { asset: ASSET, background: '--surface-base' } }),
    })
    await flushPromises()

    expect(wrapper.attributes('style')).toContain('var(--surface-base)')
    wrapper.unmount()
  })
})

/** 验证实时值更新与模型摆放属性变更。 */
describe('实时值', () => {
  /** 验证锚点读数更新后会反映到标签文本中。 */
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

  /** 验证不更换模型时调整摆放参数会即时更新模型变换。 */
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

/** 验证箭头与信息牌的实时读数更新及卸载 DOM 清理。 */
describe('箭头与信息牌', () => {
  /** 验证箭头读数更新后会同步写入标签文本。 */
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
    wrapper.unmount()
  })

  /** 验证信息牌字段按牌 ID 与字段键组合取值。 */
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

  /** 验证卸载场景后箭头与信息牌的标签节点被全部移除。 */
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

/** 验证快速切换模型时的竞态丢弃、取消信号与失败隔离。 */
describe('快速切模型的竞态', () => {
  /** 验证迟到的旧装载结果被丢弃并释放其 GPU 资源。 */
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

  /** 验证切换模型时会中止前一次装载的取消信号。 */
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

  /** 验证旧请求的失败不会覆盖新请求的成功状态。 */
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

/** 验证模型清空与装载失败后的状态清理与资源释放。 */
describe('模型清空与装载失败', () => {
  /**
   * 监听模型节点原始几何与材质的 dispose 调用。
   * @param model 目标模型根节点
   */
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
  const TREE_ROOT_LABEL = '无名分组'

  /** 验证清空模型后结构树不再展示旧模型节点。 */
  it('素材清空后结构树不再列旧模型', async () => {
    const wrapper = mountScene({ showStructureTree: true })
    await flushPromises()
    expect(wrapper.text()).toContain(TREE_ROOT_LABEL)

    await wrapper.setProps({ config: config(NO_MODEL) })
    await flushPromises()

    expect(wrapper.text()).not.toContain(TREE_ROOT_LABEL)
    wrapper.unmount()
  })

  /** 验证结构树隐藏的节点在距离规则重算后仍保持隐藏。 */
  it('结构树勾掉的部件节点在距离规则重算后仍保持隐藏', async () => {
    /** 保存最近一次注册的动画帧回调。 */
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

  /** 验证切换至装载失败的模型后结构树清空旧节点。 */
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

  /** 验证装载失败后搜索不再匹配旧模型节点。 */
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

  /** 验证切换模型时先还原部件层克隆件并释放原始资源。 */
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

  /** 验证清空模型时同样释放原始几何与材质。 */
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

/** 验证剖切平面随模型加载、摆放调整与清空同步更新。 */
describe('剖切随模型与摆放重算', () => {
  /**
   * 在场景工具栏中选择 X 轴作为剖切轴。
   * @param wrapper 组件包装器
   */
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

  /** 验证加载期间选择的剖切轴在模型就绪后自动生效。 */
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

  /** 验证模型摆放变更后剖切平面位置同步重算。 */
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

  /** 验证清空模型后同步清除剖切平面。 */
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

  /** 验证未启用剖切时模型加载完成不创建剖切平面。 */
  it('没开剖切时模型到达也不设平面', async () => {
    const wrapper = mountScene({ showSceneTools: true })
    await flushPromises()

    expect(renderer.clippingPlanes).toHaveLength(0)
    wrapper.unmount()
  })
})

/** 验证运行态渲染快照源的登记与注销。 */
describe('快照登记', () => {
  /** 验证挂载时以画布为宿主登记快照源并在卸载时注销。 */
  it('挂载即以渲染器画布为 host 登记，卸载即注销', async () => {
    const wrapper = mountScene()
    await flushPromises()

    expect(glSnapshotsWithin(document.body).map((one) => one.host)).toEqual([
      renderer.domElement,
    ])

    wrapper.unmount()
    expect(glSnapshotsWithin(document.body)).toHaveLength(0)
  })

  /** 验证 WebGL 不可用时不登记快照源。 */
  it('WebGL 不可用时不登记：快照源必须真能出图', async () => {
    seam.createWebGLRenderer.mockReturnValue(null)
    const wrapper = mountScene()
    await flushPromises()

    expect(glSnapshotsWithin(document.body)).toHaveLength(0)
    wrapper.unmount()
  })
})

/** 验证游戏导航模式操作提示的显隐。 */
describe('游戏操作模式', () => {
  /** 验证游戏模式下显示 Pointer Lock 与 WASD 操作提示。 */
  it('游戏档显示 Pointer Lock 与 WASD 操作提示', async () => {
    const wrapper = mountScene({ navigationMode: 'game' })
    await flushPromises()

    expect(wrapper.get('[data-test="game-navigation-hint"]').text()).toContain(
      'WASD',
    )
    wrapper.unmount()
  })

  /** 验证默认轨道模式不显示游戏操作提示。 */
  it('缺省轨道档不遮一条游戏操作提示', async () => {
    const wrapper = mountScene()
    await flushPromises()

    expect(wrapper.find('[data-test="game-navigation-hint"]').exists()).toBe(
      false,
    )
    wrapper.unmount()
  })
})

/** 验证场景卸载时的上下文释放、监听注销与在途加载丢弃。 */
describe('卸载清理', () => {
  /** 验证卸载后释放渲染上下文并移除画布子节点。 */
  it('渲染上下文被丢，两层画布从宿主摘走', async () => {
    const wrapper = mountScene()
    await flushPromises()
    const container = document.querySelector('.twin-scene')

    wrapper.unmount()

    expect(renderer.disposeCount).toBe(1)
    expect(renderer.forceContextLossCount).toBe(1)
    expect(container?.children).toHaveLength(0)
  })

  /** 验证卸载后取消动画帧并断开尺寸监听。 */
  it('RAF 与 ResizeObserver 都停掉', async () => {
    const cancel = vi.spyOn(globalThis, 'cancelAnimationFrame')
    const disconnect = vi.spyOn(ResizeObserver.prototype, 'disconnect')
    const wrapper = mountScene()
    await flushPromises()

    wrapper.unmount()

    expect(cancel).toHaveBeenCalledTimes(1)
    expect(disconnect).toHaveBeenCalledTimes(1)
  })

  /** 验证卸载后才完成的装载结果直接释放资源而不挂载。 */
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

/** 获取视口根元素并固定其测试边界矩形。 */
function viewportOf(): HTMLElement {
  const element = document.querySelector<HTMLElement>('.twin-scene')
  if (element === null) throw new Error('视口没挂上')
  element.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect
  return element
}

/**
 * 在对应交互画布上派发指针按下事件。
 * @param element 视口根元素
 * @param x 客户端横坐标
 * @param y 客户端纵坐标
 */
function press(element: HTMLElement, x: number, y: number): void {
  surfaceOf(element).dispatchEvent(
    new MouseEvent('pointerdown', { clientX: x, clientY: y, bubbles: true }),
  )
}

/**
 * 在对应交互画布上派发指针抬起事件。
 * @param element 视口根元素
 * @param x 客户端横坐标
 * @param y 客户端纵坐标
 */
function release(element: HTMLElement, x: number, y: number): void {
  surfaceOf(element).dispatchEvent(
    new MouseEvent('pointerup', { clientX: x, clientY: y, bubbles: true }),
  )
}

/**
 * 返回接收指针事件的画布或容器元素。
 * @param element 视口根元素
 */
function surfaceOf(element: HTMLElement): HTMLElement {
  return element.contains(renderer.domElement) ? renderer.domElement : element
}

/**
 * 在目标元素上依次派发指针按下与抬起事件。
 * @param target 目标 DOM 元素
 * @param x 客户端横坐标
 * @param y 客户端纵坐标
 */
function clickOn(target: Element, x: number, y: number): void {
  for (const type of ['pointerdown', 'pointerup']) {
    target.dispatchEvent(
      new MouseEvent(type, { clientX: x, clientY: y, bubbles: true }),
    )
  }
}

/** 验证运行态部件点击拾取、拖拽过滤与距离门禁行为。 */
describe('部件点击', () => {
  /**
   * 挂载带自定义部件配置的测试场景并返回视口元素。
   * @param parts 部件属性覆写项
   */
  async function scene(parts: Record<string, unknown>) {
    const wrapper = mountScene({
      config: config({
        parts: [{ id: 'part-pump', name: '泵', nodes: ['pump'], ...parts }],
      }),
    })
    await flushPromises()
    return { wrapper, element: viewportOf() }
  }

  /** 验证点击已配置部件时上抛部件标识与名称。 */
  it('点中部件时上抛它的 id', async () => {
    const { wrapper, element } = await scene({})

    press(element, 50, 50)
    release(element, 50, 50)

    expect(wrapper.emitted('partClick')?.[0]).toEqual([
      { partId: 'part-pump', partName: '泵' },
    ])
    wrapper.unmount()
  })

  /** 验证拖拽后松手不视为部件点击。 */
  it('拖动之后松手不算点击', async () => {
    const { wrapper, element } = await scene({})

    press(element, 50, 50)
    release(element, 90, 90)

    expect(wrapper.emitted('partClick')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证点击空白区域不上抛部件点击事件。 */
  it('点在空处不上抛', async () => {
    const { wrapper, element } = await scene({})

    press(element, 0, 0)
    release(element, 0, 0)

    expect(wrapper.emitted('partClick')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证被距离门禁拦截时不触发部件点击事件。 */
  it('距离门禁挡住时不上抛', async () => {
    const { wrapper, element } = await scene({
      clickDistance: { max: { ref: 'orbit', value: 0.001 } },
    })

    press(element, 50, 50)
    release(element, 50, 50)

    expect(wrapper.emitted('partClick')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证超过远近分界时的首次点击仅拉近而不上抛点击事件。 */
  it('两段式的第一下只拉近镜头，不上抛', async () => {
    const { wrapper, element } = await scene({
      clickDistance: { farThreshold: { ref: 'orbit', value: 0.001 } },
    })

    press(element, 50, 50)
    release(element, 50, 50)

    expect(wrapper.emitted('partClick')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证点击覆盖层按钮不会误触发底层部件点击。 */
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

  /** 验证未归属任何部件的模型节点点击不触发事件。 */
  it('没被任何部件覆盖的模型部位点不出事件', async () => {
    const { wrapper, element } = await scene({ nodes: ['别的名字'] })

    press(element, 50, 50)
    release(element, 50, 50)

    expect(wrapper.emitted('partClick')).toBeUndefined()
    wrapper.unmount()
  })
})

/** 验证无视点配置时的初始自动取景语义。 */
describe('初始取景', () => {
  /** 验证初始取景基于摆放变换后的模型包围盒计算。 */
  it('没配视点时框住的是摆放之后的模型', async () => {
    /** 保存最近一次注册的动画帧回调。 */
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

/** 验证外部传入取景参数时的相机更新与清除行为。 */
describe('外部取景', () => {
  /** 获取最近一次渲染使用的透视相机。 */
  function cameraOf(): THREE.PerspectiveCamera {
    const last = renderer.renders[renderer.renders.length - 1]?.camera
    if (!(last instanceof THREE.PerspectiveCamera)) {
      throw new Error('还没有渲染过一帧')
    }
    return last
  }

  /** 验证首次隔离预览加载完成后保持外部指定机位。 */
  it('首次隔离预览加载后仍使用配置机位，不被默认框选覆盖', async () => {
    const pending = deferred<TwinModelAsset>()
    seam.loadTwinModel.mockReturnValue(pending.promise)
    /** 保存最近一次注册的动画帧回调。 */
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

  /** 验证传入外部取景时同步应用机位、注视点与视野角。 */
  it('给了取景就把机位、注视点与视野一次搬过去', async () => {
    const wrapper = mountScene()
    await flushPromises()

    await wrapper.setProps({
      focusView: { position: [3, 4, 5], target: [1, 1, 1], fov: 30 },
    })
    await vi.waitFor(() => {
      expect(cameraOf().fov).toBe(30)
    })

    expect(cameraOf().position.x).toBeCloseTo(3)
    expect(cameraOf().position.z).toBeCloseTo(5)
    wrapper.unmount()
  })

  /** 验证配置预览清除自定义机位时重新取景并复用已加载模型。 */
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

  /** 验证外部取景清空为 null 时保持当前镜头位置不变。 */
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

/** 验证场景初始化时的默认开屏机位选择规则。 */
describe('打开大屏时的初始机位', () => {
  /** 获取最近一次渲染使用的透视相机。 */
  function cameraOf(): THREE.PerspectiveCamera {
    const last = renderer.renders[renderer.renders.length - 1]?.camera
    if (!(last instanceof THREE.PerspectiveCamera)) {
      throw new Error('还没有渲染过一帧')
    }
    return last
  }

  /** 验证标记为默认的视点会被选为开屏机位。 */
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

  /** 验证无默认标记时选用列表中的首个视点。 */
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

  /** 验证未配置视点时自动将模型框入画面。 */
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

/** 验证运行态地面网格的开关同步行为。 */
describe('地面网格', () => {
  /** 获取最近一帧场景中的地面网格对象。 */
  function gridInScene(): THREE.Object3D | undefined {
    const last = renderer.renders[renderer.renders.length - 1]?.scene
    return last?.getObjectByName('twin-ground-grid')
  }

  /** 验证开启开关时地面网格被加入渲染树。 */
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

  /** 验证关闭开关时渲染树中不包含地面网格。 */
  it('开关关着时渲染树里没有它', async () => {
    const wrapper = mountScene()
    await flushPromises()

    await vi.waitFor(() => {
      expect(renderer.renders.length).toBeGreaterThan(0)
    })
    expect(gridInScene()).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证动态关闭开关后地面网格立即移除。 */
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

/** 验证视点切换控件与信息牌过滤、工具栏布局及快捷切换契约。 */
describe('视点切换控件', () => {
  /** 验证切换视点按关联过滤信息牌并保持临时隐藏状态。 */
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
    /** 获取最近一次构建的信息牌 ID 列表。 */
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

  /**
   * 构造启用视点切换控件的场景配置。
   * @param extra 视点控件配置覆写项
   */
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

  /** 获取最近一次渲染使用的透视相机。 */
  function cameraOf(): THREE.PerspectiveCamera {
    const last = renderer.renders[renderer.renders.length - 1]?.camera
    if (!(last instanceof THREE.PerspectiveCamera)) {
      throw new Error('还没有渲染过一帧')
    }
    return last
  }

  /** 验证启用视点控件时为每个视点渲染对应按钮。 */
  it('开关打开时画出控件，每个视点一个按钮', async () => {
    const wrapper = mountScene({ config: withViewpoints() })
    await flushPromises()

    const bar = wrapper.find('[data-test="twin-viewpoint-bar"]')
    expect(bar.exists()).toBe(true)
    expect(bar.findAll('button')).toHaveLength(2)
    expect(bar.text()).toContain('总览')
    wrapper.unmount()
  })

  /** 验证居中操作栏保持工具、视点与信息牌开关的操作顺序。 */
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

  /** 验证仅显示结构树时不额外渲染居中操作栏。 */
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

  /** 验证未启用居中标记的旧底部配置不应用居中样式。 */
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

  /** 验证关闭视点开关时不渲染视点切换控件。 */
  it('开关关着时一个控件都不画', async () => {
    const wrapper = mountScene()
    await flushPromises()

    expect(wrapper.find('[data-test="twin-viewpoint-bar"]').exists()).toBe(
      false,
    )
    wrapper.unmount()
  })

  /** 验证点击视点按钮后切换至对应机位。 */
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

  /** 验证下拉模式渲染组合框而非按钮列表。 */
  it('下拉档画的是一个 select 而不是一排按钮', async () => {
    const wrapper = mountScene({ config: withViewpoints({ mode: 'dropdown' }) })
    await flushPromises()

    const bar = wrapper.find('[data-test="twin-viewpoint-bar"]')
    expect(bar.classes()).toContain('twin-viewpoints--dropdown')
    expect(bar.find('[role="combobox"]').exists()).toBe(true)
    expect(bar.findAll('.twin-viewpoints__btn')).toHaveLength(0)
    wrapper.unmount()
  })

  /** 验证按下数字快捷键后切换至对应视点。 */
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

/** 验证模型内置动画开关与无动画模型的兼容行为。 */
describe('模型内置动画', () => {
  /**
   * 创建用于测试的缩放动画剪辑。
   * @param name 动画剪辑名称
   */
  function clipOf(name: string): THREE.AnimationClip {
    const track = new THREE.NumberKeyframeTrack('.scale[x]', [0, 1], [1, 2])
    return new THREE.AnimationClip(name, 1, [track])
  }

  /** 验证启用动画时驱动模型内置动画。 */
  it('开着动画时模型的动画被驱动起来', async () => {
    const root = fakeModel()
    seam.loadTwinModel.mockResolvedValue(assetOf(root, [clipOf('转动')]))

    const wrapper = mountScene({
      config: config({
        model: { asset: ASSET, animations: { enabled: true } },
      }),
    })
    await flushPromises()

    await vi.waitFor(() => {
      expect(renderer.renders.length).toBeGreaterThan(0)
    })
    expect(root.scale.x).not.toBeNaN()
    wrapper.unmount()
  })

  /** 验证关闭动画开关时模型动画不播放。 */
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

  /** 验证无内置动画的模型在启用动画配置下仍正常加载。 */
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

/** 验证部件近距与远距两档点击动作及详情弹窗联动。 */
describe('远近两档的点击动作', () => {
  /** 获取最近一次渲染使用的透视相机。 */
  function cameraOf(): THREE.PerspectiveCamera {
    const last = renderer.renders[renderer.renders.length - 1]?.camera
    if (!(last instanceof THREE.PerspectiveCamera)) {
      throw new Error('还没有渲染过一帧')
    }
    return last
  }

  /**
   * 挂载带自定义部件与附加配置的测试场景。
   * @param part 部件属性覆写项
   * @param rest 其余场景配置覆写项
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

  /**
   * 在测试视口中心执行一次部件点击。
   * @param element 视口根元素
   */
  function clickPart(element: HTMLElement): void {
    press(element, 50, 50)
    release(element, 50, 50)
  }

  /** 获取当前挂载在文档中的部件详情数据区元素。 */
  function modal(): HTMLElement | null {
    return document.querySelector<HTMLElement>('[data-test="part-modal-data"]')
  }

  /** 点击当前打开的详情弹窗关闭按钮。 */
  function closeModal(): void {
    document
      .querySelector<HTMLElement>('.dt-modal button[aria-label="关闭"]')
      ?.click()
  }

  /** 验证近距动作配置为打开详情时弹出部件详情弹窗。 */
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

  /** 验证弹窗未配置标题时回退显示部件名称。 */
  it('弹窗标题空着退回部件名', async () => {
    const { wrapper, element } = await scene({ click: { near: 'detail' } })

    clickPart(element)
    await flushPromises()

    expect(document.querySelector('.dt-modal__title')?.textContent).toBe('泵')
    wrapper.unmount()
  })

  /** 验证默认近距点击不自动弹出详情弹窗。 */
  it('近距动作缺省不弹窗', async () => {
    const { wrapper, element } = await scene({})

    clickPart(element)
    await flushPromises()

    expect(modal()).toBeNull()
    wrapper.unmount()
  })

  /** 验证打开详情弹窗时仍继续派发部件点击事件。 */
  it('弹详情的同时联动事件照发', async () => {
    const { wrapper, element } = await scene({ click: { near: 'detail' } })

    clickPart(element)
    await flushPromises()

    expect(wrapper.emitted('partClick')?.[0]).toEqual([
      { partId: 'part-pump', partName: '泵' },
    ])
    wrapper.unmount()
  })

  /** 验证点击关闭按钮会收起详情弹窗。 */
  it('关闭键把弹窗收掉', async () => {
    const { wrapper, element } = await scene({ click: { near: 'detail' } })
    clickPart(element)
    await flushPromises()

    closeModal()
    await flushPromises()

    expect(modal()).toBeNull()
    wrapper.unmount()
  })

  /** 验证详情弹窗装配栏切换子件后同步更新展示读数。 */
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

  /** 验证当前弹窗部件被配置删除时自动关闭弹窗。 */
  it('配置里这个部件没了就把弹窗收掉', async () => {
    const { wrapper, element } = await scene({ click: { near: 'detail' } })
    clickPart(element)
    await flushPromises()

    await wrapper.setProps({ config: config({ parts: [] }) })
    await flushPromises()

    expect(modal()).toBeNull()
    wrapper.unmount()
  })

  /** 验证未配置远近分界时点击部件仅切换至指定视点。 */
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

  /** 验证普通点击优先使用取景快照且在不同分界配置下均可生效。 */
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

  /** 验证指定使用预设视点时备用快照不会覆盖且预演与运行口径一致。 */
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

  /** 验证普通点击的目标视点缺失时回退为聚焦该部件。 */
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

  /** 验证远距动作配置为飞到取景时切换至指定机位。 */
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

  /** 验证远距动作指向预设视点时正确切换机位。 */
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

  /** 验证远距动作配置为不响应时镜头保持静止。 */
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

/** 验证配置预览时的节点隔离、目标切换与画质档切换。 */
describe('配置预览', () => {
  /** 验证加载完成后保持节点隔离并在退出隔离后恢复全模型显示。 */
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
  /** 验证切换覆盖层取景目标时仅移动相机并复用当前模型。 */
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
    /**
     * 断言当前渲染相机朝向指定世界坐标。
     * @param x 目标横坐标
     * @param y 目标纵坐标
     * @param z 目标竖坐标
     */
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

  /** 验证切换画质档位时会重新加载模型。 */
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

/** 验证调整外观参数不会重新加载模型或重置状态。 */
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

/** 验证配置动作可打开详情、派发近距事件并在缺失分界时返回说明。 */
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

/** 验证普通点击切视角的预览反馈与实际执行动作一致。 */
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

/** 验证点击部件切换视角时会暂停当前漫游播放。 */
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

/** 验证视角编辑动作打开独立预览并将保存与重置结果转发给宿主。 */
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

/** 验证保存子件独立取景后配置重建仍停留在当前子件并保留机位。 */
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
/** 验证按当前视距测试时会遵循点击距离门禁规则。 */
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
/** 验证点击预览按近远距动作配置与缺失部件场景给出准确反馈。 */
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
/** 验证模型未加载时漫游预览等待就绪并支持暂停命令取消。 */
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

/** 验证模型加载失败后支持单独重试并恢复显示。 */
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

/** 验证下载超时会中止本轮加载且支持只看数据后重新载入。 */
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
