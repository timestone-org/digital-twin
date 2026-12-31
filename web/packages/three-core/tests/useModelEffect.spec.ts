/** @fileoverview 模型特效加载、程序化贴图绘制、宿主生命周期与快捷控制组件的单元测试。 */
import { normalizeModelEffect } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, ref } from 'vue'

import { configureTwinModelHost, resetTwinModelHost } from '../src/host'
import TwinEffectControls from '../src/modelEffects/TwinEffectControls.vue'
import { ModelEffectHost } from '../src/modelEffects/effectHost'
import {
  createBrushedMetalTexture,
  createChevronTexture,
  createGlowSpriteTexture,
  createSoftMistTexture,
} from '../src/modelEffects/textures'
import {
  useModelEffect,
  type ModelEffectDockController,
} from '../src/modelEffects/useModelEffect'

/** 构造包含主题、透视、工况与图层定义的测试特效包。 */
function sampleEffectJson(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    name: 'AHU 快捷控制测试包',
    description: '测试主题、透视与图层切换',
    variables: [
      { key: 'fanFrequency', label: '频率', defaultValue: 45, min: 0, max: 60 },
      { key: 'coolingValve', label: '表冷', defaultValue: 0, min: 0, max: 100 },
    ],
    themes: [
      { key: 'cyber', label: '赛博蓝', swatch: '#00d2ff' },
      { key: 'obsidian', label: '黑曜金', swatch: '#f5b942' },
    ],
    xray: { shellNodeNames: ['Cabinet'], shellOpacity: 0.2 },
    scenarios: [
      {
        key: 'cool',
        label: '表冷工况',
        color: '#00d8ff',
        description: '冷阀开启',
        all: [{ var: 'coolingValve', op: 'gte', value: 20 }],
        layerOverrides: { airflow: true },
      },
      {
        key: 'vent',
        label: '新风通风',
        color: '#00ffaa',
        description: '仅风机运行',
        all: [{ var: 'fanFrequency', op: 'gte', value: 5 }],
      },
    ],
    layers: [
      {
        key: 'airflow',
        label: '流体风道',
        kind: 'airflow',
        defaultEnabled: true,
        streamlines: [
          {
            points: [
              [-2, 1, 0],
              [0, 1, 0],
              [2, 1, 0],
            ],
          },
        ],
      },
    ],
  }
}

/** 创建含单个命名机柜网格的测试模型根节点。 */
function makeModelRoot(): THREE.Group {
  const root = new THREE.Group()
  const cabinet = new THREE.Mesh(
    new THREE.BoxGeometry(2, 2, 2),
    new THREE.MeshStandardMaterial({ name: 'Shell' }),
  )
  cabinet.name = 'Cabinet'
  root.add(cabinet)
  return root
}

/**
 * 连续等待指定轮次的微任务完成。
 * @param rounds 需要等待的微任务轮数
 */
async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve()
  }
}

afterEach(() => {
  resetTwinModelHost()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** 验证程序化贴图在有无二维画布上下文时的生成行为。 */
describe('textures 程序化贴图', () => {
  /** 验证可用绘图上下文时生成画布贴图并在缺失时回退为数据贴图。 */
  it('存在 2D 上下文时绘制拉丝金属、光晕、雾滴与箭头贴图，缺失时退回 DataTexture', () => {
    const gradient = { addColorStop: vi.fn() }
    const ctxStub = {
      fillStyle: '',
      strokeStyle: '',
      lineCap: 'butt',
      lineJoin: 'miter',
      lineWidth: 1,
      fillRect: vi.fn(),
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      createRadialGradient: vi.fn(() => gradient),
    }
    const origCreate = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = origCreate(tag)
      if (tag === 'canvas' && el instanceof HTMLCanvasElement) {
        Object.defineProperty(el, 'getContext', {
          value: () => ctxStub,
        })
      }
      return el
    })

    expect(createBrushedMetalTexture()).toBeInstanceOf(THREE.CanvasTexture)
    expect(createGlowSpriteTexture()).toBeInstanceOf(THREE.CanvasTexture)
    expect(createSoftMistTexture()).toBeInstanceOf(THREE.CanvasTexture)
    expect(createChevronTexture()).toBeInstanceOf(THREE.CanvasTexture)
    expect(ctxStub.createRadialGradient).toHaveBeenCalledTimes(2)
    expect(ctxStub.stroke).toHaveBeenCalledTimes(3)

    vi.restoreAllMocks()
    const origCreateFallback = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = origCreateFallback(tag)
      if (tag === 'canvas' && el instanceof HTMLCanvasElement) {
        Object.defineProperty(el, 'getContext', { value: () => null })
      }
      return el
    })
    expect(createGlowSpriteTexture()).toBeInstanceOf(THREE.DataTexture)
  })
})

/** 验证特效宿主与组合式控制器的加载、工况响应、覆写及竞态处理。 */
describe('ModelEffectHost 与 useModelEffect', () => {
  const ASSET_REF = 'asset:0192f0aa-0000-7000-8000-000000000001'
  const EFFECT_ID = '0192f0aa-0000-7000-8000-000000000002'

  /** 验证按需加载特效包、响应工况与快捷控制、支持仿真覆盖及销毁。 */
  it('按需拉取特效包、响应工况与快捷栏控制，并支持仿真覆盖和销毁', async () => {
    configureTwinModelHost({
      resolveModelUrl: () => '',
      resolveModelEffectUrl: (ref, fx) => `/oss/${ref}/${fx}.json`,
    })
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify(sampleEffectJson()), { status: 200 }),
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const root = makeModelRoot()
    const cfg = ref(
      normalizeModelEffect({
        enabled: true,
        effectId: EFFECT_ID,
        showControls: true,
      }),
    )
    const values = ref<Record<string, unknown>>({ coolingValve: 0 })
    const sim = ref<Record<string, number> | undefined>(undefined)

    const ctl = useModelEffect({
      root: () => root,
      asset: () => ASSET_REF,
      config: () => cfg.value,
      values: () => values.value,
      simulation: () => sim.value,
    })

    expect(ctl.dock.visible.value).toBe(false)
    ctl.sync()
    await vi.waitFor(() => expect(ctl.dock.visible.value).toBe(true))

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(ctl.dock.activeTheme.value).toBe('cyber')
    expect(ctl.dock.hasXray.value).toBe(true)
    expect(ctl.dock.xray.value).toBe(false)
    expect(ctl.dock.activeScenario.value?.key).toBe('vent')
    expect(ctl.dock.layers.value).toEqual([
      { key: 'airflow', label: '流体风道', enabled: true },
    ])

    ctl.dock.setTheme('obsidian')
    expect(ctl.dock.activeTheme.value).toBe('obsidian')
    ctl.dock.toggleXray()
    expect(ctl.dock.xray.value).toBe(true)
    ctl.dock.toggleLayer('airflow')
    expect(ctl.dock.layers.value[0]?.enabled).toBe(false)

    sim.value = { coolingValve: 40 }
    ctl.sync()
    for (let i = 0; i < 30; i++) ctl.update(0.05)
    expect(ctl.dock.activeScenario.value?.key).toBe('cool')

    expect(ctl.dock.hasManualOverride.value).toBe(true)
    ctl.dock.resetOverrides()
    expect(ctl.dock.hasManualOverride.value).toBe(false)
    expect(ctl.dock.activeTheme.value).toBe('cyber')
    expect(ctl.dock.xray.value).toBe(false)
    expect(ctl.dock.layers.value[0]?.enabled).toBe(true)

    cfg.value = { ...cfg.value, showControls: false }
    expect(ctl.dock.visible.value).toBe(false)

    expect(ctl.legendEntries.value).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ group: '模型特效', label: '表冷工况' }),
        expect.objectContaining({ group: '模型特效', label: '赛博蓝' }),
      ]),
    )

    const showOverride = ref<boolean | undefined>(true)
    const ctl2 = useModelEffect({
      root: () => root,
      asset: () => ASSET_REF,
      config: () => ({ ...cfg.value, showControls: false }),
      values: () => values.value,
      showControlsOverride: () => showOverride.value,
    })
    ctl2.sync()
    await vi.waitFor(() => expect(ctl2.dock.visible.value).toBe(true))
    showOverride.value = false
    expect(ctl2.dock.visible.value).toBe(false)
    ctl2.dispose()

    ctl.clear()
    expect(ctl.dock.activeScenario.value).toBeNull()
    ctl.dispose()
  })

  /** 验证直连预览地址、模型切换清理、错误上报与并发请求取消。 */
  it('直接预览 URL、切换模型清理、以及处理非 200 与并发竞态取消', async () => {
    configureTwinModelHost({
      resolveModelUrl: () => '',
      resolveModelEffectUrl: (ref, fx) => `/oss/${ref}/${fx}.json`,
    })
    const pkgChanges: Array<string | null> = []
    const scenarioChanges: Array<string | null> = []
    const errorChanges: Array<string | null> = []
    const host = new ModelEffectHost(
      (pkg) => pkgChanges.push(pkg?.name ?? null),
      (sc) => scenarioChanges.push(sc?.key ?? null),
      { onError: (msg) => errorChanges.push(msg) },
    )
    const root1 = makeModelRoot()
    const root2 = makeModelRoot()
    const cfg = normalizeModelEffect({
      enabled: true,
      effectId: EFFECT_ID,
      theme: 'cyber',
    })

    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('missing', { status: 404 }))),
    )
    host.loadFromUrl(root1, '/oss/missing.json', cfg)
    await vi.waitFor(() => expect(errorChanges.at(-1)).toContain('HTTP 404'))
    expect(host.currentPackage()).toBeNull()
    expect(host.currentDiagnostics()).toEqual([])

    let resolveStale!: (value: Response) => void
    const stalePromise = new Promise<Response>((resolve) => {
      resolveStale = resolve
    })
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockReturnValueOnce(stalePromise)
        .mockResolvedValueOnce(
          new Response(JSON.stringify(sampleEffectJson()), { status: 200 }),
        ),
    )
    host.loadFromUrl(root1, '/oss/first.json', cfg)
    host.loadFromUrl(root1, '/oss/second.json', cfg)
    await vi.waitFor(() =>
      expect(host.currentPackage()?.name).toBe('AHU 快捷控制测试包'),
    )
    resolveStale(
      new Response(JSON.stringify({ ...sampleEffectJson(), name: '过时包' }), {
        status: 200,
      }),
    )
    await flushMicrotasks()
    expect(host.currentPackage()?.name).toBe('AHU 快捷控制测试包')

    host.loadFromUrl(root1, '/oss/second.json', { ...cfg, xray: true })
    host.setValues({ coolingValve: 60 }, { xray: false })
    host.update(0.1)

    host.loadFromUrl(root2, '', cfg)
    expect(host.currentPackage()).toBeNull()

    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('network down'))),
    )
    host.sync(root2, ASSET_REF, cfg, undefined)
    await flushMicrotasks()
    expect(host.currentPackage()).toBeNull()

    host.sync(root2, ASSET_REF, { ...cfg, enabled: false }, undefined)
    host.dispose()
    expect(pkgChanges.length).toBeGreaterThan(0)
    expect(scenarioChanges.length).toBeGreaterThan(0)
  })
})

/** 验证特效快捷控制组件的显示控制与交互事件。 */
describe('TwinEffectControls 组件', () => {
  /** 验证控制面板支持工况展示、主题切换、透视与图层开关及关闭交互。 */
  it('支持展开工况、主题、X-Ray 与图层开关，不可见时不渲染', async () => {
    const visible = ref(false)
    const activeTheme = ref('cyber')
    const xray = ref(false)
    const hasManualOverride = ref(true)
    const layers = ref<
      Array<{
        key: string
        label: string
        enabled: boolean
        status?: 'active' | 'error'
        error?: string
      }>
    >([
      { key: 'airflow', label: '流体风道', enabled: true, status: 'active' },
      {
        key: 'broken',
        label: '异常脚本',
        enabled: true,
        status: 'error',
        error: '脚本加载失败',
      },
    ])
    const setTheme = vi.fn((key: string) => {
      activeTheme.value = key
    })
    const toggleXray = vi.fn(() => {
      xray.value = !xray.value
    })
    const toggleLayer = vi.fn((key: string) => {
      layers.value = layers.value.map((l) =>
        l.key === key ? { ...l, enabled: !l.enabled } : l,
      )
    })
    const resetOverrides = vi.fn(() => {
      hasManualOverride.value = false
    })

    const controller: ModelEffectDockController = {
      visible: computed(() => visible.value),
      activeScenario: computed(() => ({
        key: 'cool',
        label: '表冷工况',
        color: '#00d8ff',
        description: '表冷阀开启中',
        layerOverrides: {},
      })),
      themes: computed(() => [
        {
          key: 'cyber',
          label: '赛博蓝',
          swatch: '#00d2ff',
          brushedMetalMaterials: [],
          materialOverrides: {},
          floorPalette: null,
        },
        {
          key: 'obsidian',
          label: '黑曜金',
          swatch: '#f5b942',
          brushedMetalMaterials: [],
          materialOverrides: {},
          floorPalette: null,
        },
      ]),
      activeTheme: computed(() => activeTheme.value),
      hasXray: computed(() => true),
      xray: computed(() => xray.value),
      layers: computed(() => layers.value),
      hasManualOverride: computed(() => hasManualOverride.value),
      loadError: computed(() => null),
      setTheme,
      toggleXray,
      toggleLayer,
      resetOverrides,
    }

    const Host = defineComponent({
      props: { inline: { type: Boolean, default: false } },
      /**
       * 渲染挂载特效控制条的测试宿主组件。
       * @param props 宿主组件属性
       */
      setup(props) {
        return () => h(TwinEffectControls, { controller, inline: props.inline })
      },
    })

    const wrapper = mount(Host, {
      props: { inline: true },
      attachTo: document.body,
    })
    expect(wrapper.find('[data-test="toggle-model-effects"]').exists()).toBe(
      false,
    )

    visible.value = true
    await flushMicrotasks()
    const trigger = wrapper.get('[data-test="toggle-model-effects"]')
    expect(trigger.text()).toContain('表冷工况')

    await trigger.trigger('click')
    const region = wrapper.get('[role="region"][aria-label="模型特效控制"]')
    expect(region.text()).toContain('表冷阀开启中')
    expect(region.find('[data-test="layer-error-badge"]').text()).toBe('异常')

    const obsidianBtn = region
      .findAll('button')
      .find((b) => b.text().includes('黑曜金'))
    await obsidianBtn?.trigger('click')
    expect(setTheme).toHaveBeenCalledWith('obsidian')

    const switches = region.findAll('button[role="switch"]')
    await switches[0]?.trigger('click')
    await switches[1]?.trigger('click')
    expect(switches[2]?.attributes('disabled')).toBeDefined()
    expect(toggleXray).toHaveBeenCalledOnce()
    expect(toggleLayer).toHaveBeenCalledWith('airflow')

    await region.get('[data-test="reset-model-effects"]').trigger('click')
    expect(resetOverrides).toHaveBeenCalledOnce()

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushMicrotasks()
    expect(
      wrapper.find('[role="region"][aria-label="模型特效控制"]').exists(),
    ).toBe(false)

    await trigger.trigger('click')
    expect(
      wrapper.find('[role="region"][aria-label="模型特效控制"]').exists(),
    ).toBe(true)
    document.body.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true }),
    )
    await flushMicrotasks()
    expect(
      wrapper.find('[role="region"][aria-label="模型特效控制"]').exists(),
    ).toBe(false)
    wrapper.unmount()
  })
})
