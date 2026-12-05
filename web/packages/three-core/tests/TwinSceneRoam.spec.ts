/**
 * @fileoverview 守运行态漫游控件的契约：配了才画、按钮点得动、暂停播放的文案跟着换。
 *
 * ⚠ 控件是浮在画布上的唯一一块要吃指针事件的浮层；它要是铺满画布，
 * OrbitControls 就收不到拖拽了，表现是「模型转不动」而跟控件毫无关系。
 */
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

const ASSET = 'asset:0192f0aa-0000-7000-8000-000000000001'
const CONTROLS = '[data-test="twin-roam-controls"]'

let renderer: HeadlessRenderer

/**
 * ⚠ 形状必须是 `TwinModelAsset`（`{ root, clips }`），不是裸的 Object3D：
 * 桩比真实现宽的时候装配点拿到的是 `undefined`，模型压根没进场景，而用例
 * 只断言浮层、照样全绿——唯一的痕迹是一行 THREE 的控制台报错。
 */
function fakeAsset(): TwinModelAsset {
  const root = new THREE.Group()
  const pump = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1))
  pump.name = 'Pump A'
  root.add(pump)
  return { root, clips: [] }
}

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

describe('播放控件画不画', () => {
  it('启用漫游且要控件时画出来', async () => {
    const wrapper = mountScene({ enabled: true, showControls: true })
    await flushPromises()

    expect(wrapper.find(CONTROLS).exists()).toBe(true)
    wrapper.unmount()
  })

  it('关掉控件开关时不画', async () => {
    const wrapper = mountScene({ enabled: true, showControls: false })
    await flushPromises()

    expect(wrapper.find(CONTROLS).exists()).toBe(false)
    wrapper.unmount()
  })

  it('没启用漫游时不画', async () => {
    const wrapper = mountScene({ enabled: false, showControls: true })
    await flushPromises()

    expect(wrapper.find(CONTROLS).exists()).toBe(false)
    wrapper.unmount()
  })

  // ⚠ 站点不够两站时轨迹根本不成立，给一排点了没反应的按钮更糟
  it('轨迹凑不够两站时不画', async () => {
    const wrapper = mountScene({ enabled: true, items: ['c1'] })
    await flushPromises()

    expect(wrapper.find(CONTROLS).exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('按钮', () => {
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

  it('导出期间只发起一次合成，失败可见并可重试', async () => {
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

  it('上一段与下一段各有可读名称', async () => {
    const wrapper = mountScene({ enabled: true, showControls: true })
    await flushPromises()

    expect(wrapper.find('button[aria-label="上一段漫游"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="下一段漫游"]').exists()).toBe(true)
    wrapper.unmount()
  })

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

describe('逐帧开销', () => {
  // ⚠ 漫游每帧都要模型体量：每帧重量包围盒等于每帧遍历整棵模型树
  it('漫游播放中不逐帧重量模型包围盒', async () => {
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

it('非循环漫游只在自然完播时发出跨屏联动事件', async () => {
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

describe('路线对应的信息牌', () => {
  it('到独立漫游站、暂停、跳站及切回手动视点都匹配当前机位', async () => {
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

describe('闲置自动开播', () => {
  // ⚠ 视点条是用户在操作：只停播不重新计闲置的话，装上时的那个计时器照旧到点开播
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
