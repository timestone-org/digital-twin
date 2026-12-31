/** @fileoverview 运行态漫游控件显隐、交互控制、跨屏完播事件、信息牌匹配与闲置自动播放契约。 */
import { normalizeTwinConfig, type TwinConfig } from '@dt/twin-config'
import { flushPromises, mount } from '@vue/test-utils'
import * as THREE from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { configureTwinModelHost, resetTwinModelHost } from '../src/host'
import type { TwinModelAsset } from '../src/modelLoader'
import { PanelLayer } from '../src/panelLayer'
import type * as SceneCoreModule from '../src/sceneCore'
import {
  createHeadlessRenderer,
  type HeadlessRenderer,
} from '../src/testing/createHeadlessRenderer'
import TwinScene from '../src/TwinScene.vue'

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

const ASSET = 'asset:0192f0aa-0000-7000-8000-000000000001' // 测试用模型资源标识
const CONTROLS = '[data-test="twin-roam-controls"]' // 漫游控件选择器

let renderer: HeadlessRenderer

/** 构造用于场景挂载测试的模型资产替身。 */
function fakeAsset(): TwinModelAsset {
  const root = new THREE.Group()
  const pump = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1))
  pump.name = 'Pump A'
  root.add(pump)
  return { root, clips: [] }
}

/**
 * 构造含漫游与示例视点的场景配置。
 * @param roamTour 漫游配置覆写项
 */
function config(roamTour: Record<string, unknown>): TwinConfig {
  return normalizeTwinConfig({
    model: { asset: ASSET },
    cameras: [
      { id: 'c1', name: '一号', position: [10, 0, 0] },
      { id: 'c2', name: '二号', position: [0, 0, 10] },
    ],
    roamTour: { items: ['c1', 'c2'], ...roamTour },
  })
}

/**
 * 挂载带指定漫游配置的运行态场景组件。
 * @param roamTour 漫游配置覆写项
 */
function mountScene(roamTour: Record<string, unknown>) {
  return mount(TwinScene, {
    props: { config: config(roamTour) },
    attachTo: document.body,
  })
}

beforeEach(() => {
  renderer = createHeadlessRenderer()
  seam.createWebGLRenderer.mockReturnValue(renderer)
  seam.loadTwinModel.mockResolvedValue(fakeAsset())
  configureTwinModelHost({ resolveModelUrl: (ref) => `/assets/${ref}.glb` })
})

afterEach(() => {
  vi.restoreAllMocks()
  resetTwinModelHost()
  seam.createWebGLRenderer.mockReset()
  seam.loadTwinModel.mockReset()
})

/** 验证漫游控件在不同配置条件下的显隐。 */
describe('播放控件画不画', () => {
  /** 验证启用漫游且开启控件开关时显示播放控件。 */
  it('启用漫游且要控件时画出来', async () => {
    const wrapper = mountScene({ enabled: true, showControls: true })
    await flushPromises()

    expect(wrapper.find(CONTROLS).exists()).toBe(true)
    wrapper.unmount()
  })

  /** 验证关闭控件开关时隐藏播放控件。 */
  it('关掉控件开关时不画', async () => {
    const wrapper = mountScene({ enabled: true, showControls: false })
    await flushPromises()

    expect(wrapper.find(CONTROLS).exists()).toBe(false)
    wrapper.unmount()
  })

  /** 验证未启用漫游时隐藏播放控件。 */
  it('没启用漫游时不画', async () => {
    const wrapper = mountScene({ enabled: false, showControls: true })
    await flushPromises()

    expect(wrapper.find(CONTROLS).exists()).toBe(false)
    wrapper.unmount()
  })

  /** 验证漫游站点不足两个时隐藏播放控件。 */
  it('轨迹凑不够两站时不画', async () => {
    const wrapper = mountScene({ enabled: true, items: ['c1'] })
    await flushPromises()

    expect(wrapper.find(CONTROLS).exists()).toBe(false)
    wrapper.unmount()
  })
})

/** 验证漫游控件及关联场景工具按钮的交互行为。 */
describe('按钮', () => {
  /** 验证底部居中布局下漫游播放按钮仍可正常切换状态。 */
  it('底部居中时仍可操作漫游播放', async () => {
    const wrapper = mountScene({ enabled: true, showControls: true })
    try {
      await wrapper.setProps({
        showSceneTools: {
          enabled: false,
          bottom: true,
          collapsed: false,
          centered: true,
        },
      })
      await flushPromises()
      const controls = wrapper
        .get('.twin-scene__controls--centered')
        .get(CONTROLS)
      const play = controls.get('.twin-roam__play')
      expect(play.text()).toBe('播放漫游')
      await play.trigger('click')
      expect(play.text()).toBe('暂停漫游')
    } finally {
      wrapper.unmount()
    }
  })

  /** 验证截图导出并发互斥、失败提示与重试能力。 */
  it('导出期间只发起一次合成，失败可见并可重试', async () => {
    /** 保存导出 Promise 的拒绝回调。 */
    let rejectCapture: (reason: Error) => void = () => undefined
    const exportScene = vi.fn(
      () =>
        new Promise<Blob>((_, reject) => {
          rejectCapture = reject
        }),
    )
    configureTwinModelHost({ resolveModelUrl: () => '/model.glb', exportScene })
    const wrapper = mountScene({ enabled: false })
    await wrapper.setProps({ showSceneTools: true })
    await flushPromises()
    const button = wrapper.get('button[aria-label="截图导出"]')
    await button.trigger('click')
    await button.trigger('click')
    expect(exportScene).toHaveBeenCalledOnce()
    rejectCapture(new Error('画布不可读'))
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('画布不可读')
    await button.trigger('click')
    expect(exportScene).toHaveBeenCalledTimes(2)
    rejectCapture(new Error('结束'))
    await flushPromises()
    wrapper.unmount()
  })
  /** 验证搜索回车定位时暂停漫游、收起列表并支持回到初始机位。 */
  it('回车定位首条搜索结果会暂停漫游，收起结果，并允许回到初始机位', async () => {
    const wrapper = mountScene({
      enabled: true,
      autoplay: true,
      showControls: true,
    })
    await wrapper.setProps({ showSceneTools: true })
    await flushPromises()
    const input = wrapper.get('input[type="search"]')
    await input.setValue('未登记')
    expect(wrapper.text()).toContain('没有匹配的部件或节点')
    await input.setValue('pump')
    expect(wrapper.text()).toContain('Pump A')
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.get(CONTROLS).text()).toContain('播放漫游')
    expect(wrapper.find('.twin-tools__list').exists()).toBe(false)

    const toggle = wrapper
      .get(CONTROLS)
      .findAll('button')
      .find((item) => item.text() === '播放漫游')
    await toggle?.trigger('click')
    await wrapper.get('button[aria-label="初始视角"]').trigger('click')
    expect(wrapper.get(CONTROLS).text()).toContain('播放漫游')
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    const distance = renderer.renders
      .at(-1)
      ?.camera.position.distanceTo(new THREE.Vector3(10, 0, 0))
    expect(distance).toBeCloseTo(0)
    wrapper.unmount()
  })

  /** 验证游戏模式下测量期间释放鼠标捕获并在关闭工具后恢复。 */
  it('游戏操作测量期间释放鼠标捕获，关闭工具后恢复游戏控制', async () => {
    const wrapper = mountScene({
      enabled: true,
      autoplay: true,
      showControls: true,
    })
    await wrapper.setProps({ showSceneTools: true, navigationMode: 'game' })
    await flushPromises()
    const measure = wrapper.get('button[aria-label="两点测量"]')
    await measure.trigger('click')
    expect(measure.attributes('aria-pressed')).toBe('true')
    expect(wrapper.get(CONTROLS).text()).toContain('播放漫游')
    expect(renderer.domElement.style.cursor).not.toBe('crosshair')
    expect(wrapper.text()).toContain('点击模型表面设置起点')
    await wrapper.setProps({ showSceneTools: false })
    expect(renderer.domElement.style.cursor).toBe('crosshair')
    await wrapper.setProps({ showSceneTools: true })
    expect(
      wrapper.get('button[aria-label="两点测量"]').attributes('aria-pressed'),
    ).toBe('false')
    wrapper.unmount()
  })

  /** 验证播放与暂停共用按钮且文案随状态切换。 */
  it('播放与暂停共用一个键，文案跟着状态换', async () => {
    const wrapper = mountScene({ enabled: true, showControls: true })
    await flushPromises()

    const toggle = wrapper
      .findAll('button')
      .find((item) => item.text() === '播放漫游')
    expect(toggle).toBeDefined()
    await toggle?.trigger('click')
    expect(wrapper.find(CONTROLS).text()).toContain('暂停漫游')
  })

  /** 验证上一段与下一段按钮提供可访问名称。 */
  it('上一段与下一段各有可读名称', async () => {
    const wrapper = mountScene({ enabled: true, showControls: true })
    await flushPromises()

    expect(wrapper.find('button[aria-label="上一段漫游"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="下一段漫游"]').exists()).toBe(true)
    wrapper.unmount()
  })

  /** 验证开启自动播放时初始按钮文案为暂停态。 */
  it('自动播放开着时进来就是「暂停」那一档', async () => {
    const wrapper = mountScene({
      enabled: true,
      showControls: true,
      autoplay: true,
    })
    await flushPromises()

    expect(wrapper.find(CONTROLS).text()).toContain('暂停漫游')
    wrapper.unmount()
  })
})
/** 验证关闭漫游配置后停止播放并交还镜头控制。 */
it('退出漫游配置后停止播放，镜头交还配置预览', async () => {
  const wrapper = mountScene({ enabled: true, showControls: true })
  await flushPromises()
  await wrapper.setProps({
    previewAction: { sequence: 1, partId: '', kind: 'roam-play' },
  })
  expect(wrapper.emitted('roamProgress')?.at(-1)).toEqual([
    { segmentIndex: 0, percent: 0, playing: true },
  ])
  await wrapper.setProps({
    config: config({ enabled: false, showControls: false }),
  })
  expect(wrapper.emitted('roamProgress')?.at(-1)).toEqual([
    { segmentIndex: 0, percent: 0, playing: false },
  ])
  wrapper.unmount()
})

/** 验证漫游播放过程中的逐帧性能约束。 */
describe('逐帧开销', () => {
  /** 验证漫游播放时不会逐帧重新计算模型包围盒。 */
  it('漫游播放中不逐帧重量模型包围盒', async () => {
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
    const wrapper = mountScene({ enabled: true, showControls: true })
    await flushPromises()
    const toggle = wrapper
      .findAll('button')
      .find((item) => item.text() === '播放漫游')
    await toggle?.trigger('click')
    nextFrame(16)
    const measure = vi.spyOn(THREE.Box3.prototype, 'setFromObject')

    for (let timeMs = 32; timeMs <= 200; timeMs += 16) nextFrame(timeMs)

    expect(wrapper.find(CONTROLS).text()).toContain('暂停漫游')
    expect(measure).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

/** 验证非循环漫游仅在自然播放完毕时派发完播事件。 */
it('非循环漫游只在自然完播时发出跨屏联动事件', async () => {
  /** 保存最近一次注册的动画帧回调。 */
  let frame: FrameRequestCallback = () => undefined
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frame = callback
    return 1
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
  const wrapper = mountScene({
    enabled: true,
    loop: false,
    segmentMs: 60,
    pauseMs: 60,
  })
  try {
    await flushPromises()
    const toggle = wrapper.get(`${CONTROLS} button:not([aria-label])`)
    await toggle.trigger('click')
    frame(16)
    frame(46)
    await toggle.trigger('click')
    frame(146)
    expect(wrapper.emitted('roamComplete')).toBeUndefined()

    await toggle.trigger('click')
    frame(246)
    frame(346)
    frame(446)
    await nextTick()
    expect(toggle.text()).toBe('播放漫游')
    expect(wrapper.emitted('roamComplete')).toEqual([[]])
  } finally {
    wrapper.unmount()
  }
})

/** 验证漫游站点与手动视点切换时的信息牌匹配规则。 */
describe('路线对应的信息牌', () => {
  /** 验证到站、暂停、跳站与切回手动视点时均展示对应机位的信息牌。 */
  it('到独立漫游站、暂停、跳站及切回手动视点都匹配当前机位', async () => {
    /** 保存最近一次注册的动画帧回调。 */
    let frame: FrameRequestCallback = () => undefined
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frame = callback
      return 1
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
    const build = vi.spyOn(PanelLayer.prototype, 'build')
    const wrapper = mount(TwinScene, {
      props: {
        config: normalizeTwinConfig({
          model: { asset: ASSET },
          cameras: [
            { id: 'overview', position: [10, 0, 0] },
            { id: 'walk-device', position: [0, 0, 10] },
            { id: 'walk-aisle', position: [10, 0, 10] },
          ],
          viewpoints: { enabled: true, items: ['overview'] },
          panels: [
            { id: 'overview-panel', cameraIds: ['overview'] },
            { id: 'device-panel', cameraIds: ['walk-device'] },
          ],
          roamTour: {
            enabled: true,
            items: ['overview', 'walk-device', 'walk-aisle'],
            segmentMs: 100,
            pauseMs: 200,
          },
        }),
      },
      attachTo: document.body,
    })
    try {
      await flushPromises()
      /** 获取最近一次构建的信息牌 ID 列表。 */
      const panels = () => build.mock.lastCall?.[0].map((p) => p.id)
      const toggle = wrapper.get(`${CONTROLS} button:not([aria-label])`)
      expect(panels()).toEqual(['overview-panel'])

      await toggle.trigger('click')
      frame(16)
      frame(66)
      await nextTick()
      expect(panels()).toEqual(['overview-panel'])
      frame(116)
      await nextTick()
      expect(panels()).toEqual(['device-panel'])
      await toggle.trigger('click')
      frame(250)
      await nextTick()
      expect(panels()).toEqual(['device-panel'])

      const next = wrapper.get('button[aria-label="下一段漫游"]')
      await next.trigger('click')
      await next.trigger('click')
      expect(panels()).toEqual([])
      await wrapper.get('button[aria-label="上一段漫游"]').trigger('click')
      expect(panels()).toEqual(['device-panel'])

      await toggle.trigger('click')
      await wrapper.get('.twin-viewpoints__btn').trigger('click')
      frame(300)
      await nextTick()
      expect(toggle.text()).toBe('播放漫游')
      expect(panels()).toEqual(['overview-panel'])
    } finally {
      wrapper.unmount()
    }
  })
})

/** 验证闲置自动播放的计时器重置语义。 */
describe('闲置自动开播', () => {
  /** 验证点击视点栏后会重新计算闲置自动播放延迟。 */
  it('点视点条之后闲置计时从这一下重新算', async () => {
    const IDLE_MS = 5000
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const wrapper = mount(TwinScene, {
        props: {
          config: normalizeTwinConfig({
            model: { asset: ASSET },
            cameras: [
              { id: 'c1', name: '一号', position: [10, 0, 0] },
              { id: 'c2', name: '二号', position: [0, 0, 10] },
            ],
            viewpoints: { enabled: true },
            roamTour: {
              items: ['c1', 'c2'],
              enabled: true,
              showControls: true,
              idleAutoplay: true,
              idleAutoplayDelayMs: IDLE_MS,
            },
          }),
        },
        attachTo: document.body,
      })
      await flushPromises()
      vi.advanceTimersByTime(IDLE_MS - 100)
      await wrapper.find('.twin-viewpoints button').trigger('click')
      vi.advanceTimersByTime(200)
      await flushPromises()

      expect(wrapper.find(CONTROLS).text()).toContain('播放漫游')
      vi.advanceTimersByTime(IDLE_MS)
      await flushPromises()
      expect(wrapper.find(CONTROLS).text()).toContain('暂停漫游')
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })
})
