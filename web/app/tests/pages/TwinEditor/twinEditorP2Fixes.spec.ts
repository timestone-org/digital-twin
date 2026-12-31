/** @fileoverview 孪生编辑器批量复制部件配置、模型特效上传与切换以及动态配置补丁校验的测试。 */
import type { AssistantToolCall, ModelEffect } from '@dt/contracts'
import { normalizeTwinConfig, type TwinConfig } from '@dt/twin-config'
import { DtFilePicker, DtSelect } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, ref } from 'vue'

import * as assetsApi from '@/api/assets'
import ModelEffectFields from '@/pages/TwinEditor/components/fields/ModelEffectFields.vue'
import {
  createTwinSurface,
  type TwinSurfaceDeps,
} from '@/pages/TwinEditor/scripts/aiSurface'
import { copyPartSettings } from '@/pages/TwinEditor/scripts/batchConfig'
import { provideTwinEffectSimulation } from '@/pages/TwinEditor/scripts/effectSimulation'
import { TWIN_SELECT_MODEL } from '@/pages/TwinEditor/scripts/types'

const ASSET_A = '0192f0aa-0000-7000-8000-000000000001' // 测试用模型资产 A 标识
const ASSET_B = '0192f0aa-0000-7000-8000-000000000002' // 测试用模型资产 B 标识

/**
 * 构造测试用模型特效记录。
 * @param id 特效标识
 * @param assetId 所属模型资产标识
 * @param name 特效名称
 */
function makeEffect(id: string, assetId: string, name: string): ModelEffect {
  return {
    id,
    assetId,
    name,
    description: '',
    schemaVersion: 1,
    sizeBytes: 128,
    checksum: `sum-${id}`,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    createdBy: 'admin',
    manifest: {
      variables: [],
      themes: [{ key: 'cyber', label: '赛博蓝', swatch: '#00d2ff' }],
      layers: [
        {
          key: 'holo',
          label: '全息地台',
          kind: 'holoFloor',
          defaultEnabled: true,
        },
      ],
      hasXray: true,
      cameraPresets: [],
      scenarios: [],
    },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/** 测试批量复制部件设置时保留目标部件既有取景配置。 */
describe('BUG-288: copyPartSettings 保留目标部件的取景配置', () => {
  /** 验证复制详情样式与点击配置时保留目标视角字段。 */
  it('复制 detailStyle 保留 target.detail.view，复制 click 保留 target.click.viewSource', () => {
    const targetDetailView = {
      position: [1, 2, 3] as [number, number, number],
      target: [0, 0, 0] as [number, number, number],
      fov: 40,
    }
    const targetClickView = {
      position: [5, 6, 7] as [number, number, number],
      target: [0, 1, 0] as [number, number, number],
      fov: 45,
    }
    const config = normalizeTwinConfig({
      parts: [
        {
          id: 'src',
          detail: { width: 900, view: null },
          click: {
            far: 'approach',
            near: 'detail',
            viewSource: 'camera',
            view: null,
            cameraId: 'cam-src',
          },
        },
        {
          id: 'dst',
          detail: { width: 640, view: targetDetailView },
          click: {
            far: 'none',
            near: 'none',
            viewSource: 'snapshot',
            view: targetClickView,
            cameraId: '',
          },
        },
      ],
    })

    const next = copyPartSettings(
      config,
      'src',
      ['dst'],
      ['detailStyle', 'click'],
    )
    const dst = next.parts[1]
    expect(dst?.detail.width).toBe(900)
    expect(dst?.detail.view).toEqual(targetDetailView)
    expect(dst?.click.near).toBe('detail')
    expect(dst?.click.viewSource).toBe('snapshot')
    expect(dst?.click.view).toEqual(targetClickView)
  })
})

/** 测试模型特效切换清理与资产切换后的上传结果隔离。 */
describe('BUG-290: ModelEffectFields 上传竞态与切换特效状态清理', () => {
  /** 验证切换或清空特效方案时重置模拟覆盖与图层透视配置。 */
  it('切换特效方案或清空特效时清除模拟覆盖并重置 layerOverrides/xray', async () => {
    const eff1 = makeEffect('eff-1', ASSET_A, '特效一')
    const eff2 = makeEffect('eff-2', ASSET_A, '特效二')
    vi.spyOn(assetsApi, 'listModelEffects').mockResolvedValue([eff1, eff2])

    const emitted: unknown[] = []
    const clearSpy = vi.fn()
    const base = normalizeTwinConfig({
      model: {
        asset: `asset:${ASSET_A}`,
        effect: {
          enabled: true,
          effectId: eff1.id,
          theme: 'cyber',
          xray: true,
          layerOverrides: { holo: false },
          variables: [],
        },
      },
    })

    const Host = defineComponent({
      /** 初始化测试宿主组件。 */
      setup() {
        const sim = provideTwinEffectSimulation(computed(() => undefined))
        sim.setVar('temp', 99)
        const origClear = sim.clear
        sim.clear = () => {
          clearSpy()
          origClear()
        }
        return () =>
          h(ModelEffectFields, {
            model: base.model,
            cameras: [],
            bindings: [],
            isDirty: false,
            'onUpdate:effect': (val: unknown) => emitted.push(val),
          })
      },
    })

    const wrapper = mount(Host)
    await flushPromises()

    const select = wrapper.getComponent(DtSelect)
    select.vm.$emit('update:modelValue', eff1.id)
    await flushPromises()
    expect(emitted[0]).toMatchObject({
      effectId: eff1.id,
      xray: true,
      layerOverrides: { holo: false },
    })

    select.vm.$emit('update:modelValue', eff2.id)
    await flushPromises()

    expect(clearSpy).toHaveBeenCalledTimes(1)
    expect(emitted[1]).toMatchObject({
      effectId: eff2.id,
      xray: false,
      layerOverrides: {},
    })

    select.vm.$emit('update:modelValue', '')
    await flushPromises()
    expect(emitted[2]).toMatchObject({
      effectId: '',
      enabled: false,
      xray: false,
      layerOverrides: {},
    })
    wrapper.unmount()
  })

  /** 验证资产切换后丢弃过期上传结果。 */
  it('onUpload 在资产已切换后丢弃过期上传结果，不污染新资产', async () => {
    const effUploaded = makeEffect('eff-a', ASSET_A, '旧资产特效')
    vi.spyOn(assetsApi, 'listModelEffects').mockResolvedValue([])
    vi.spyOn(assetsApi, 'parseModelEffectFile').mockResolvedValue({
      name: '旧资产特效',
      description: '',
      definition: {
        schemaVersion: 1,
        runtime: 'builtin',
        variables: [],
        themes: [],
        layers: [],
      },
    })

    const gate: { release: (() => void) | null } = { release: null }
    vi.spyOn(assetsApi, 'createModelEffect').mockImplementation(
      () =>
        new Promise((resolve) => {
          gate.release = () => resolve(effUploaded)
        }),
    )

    const emitted: unknown[] = []
    const modelRef = ref(
      normalizeTwinConfig({ model: { asset: `asset:${ASSET_A}` } }).model,
    )
    const Host = defineComponent({
      /** 初始化测试宿主组件。 */
      setup() {
        provideTwinEffectSimulation(computed(() => undefined))
        return () =>
          h(ModelEffectFields, {
            model: modelRef.value,
            cameras: [],
            bindings: [],
            isDirty: false,
            'onUpdate:effect': (val: unknown) => emitted.push(val),
          })
      },
    })

    const wrapper = mount(Host)
    await flushPromises()

    const picker = wrapper.getComponent(DtFilePicker)
    picker.vm.$emit('select', [new File(['{}'], 'effect.json')])
    await flushPromises()

    modelRef.value = normalizeTwinConfig({
      model: { asset: `asset:${ASSET_B}` },
    }).model
    await flushPromises()

    gate.release?.()
    await flushPromises()

    expect(emitted).toHaveLength(0)
    wrapper.unmount()
  })

  /** 验证解析阶段切换资产不发起创建且失败时展示错误提示。 */
  it('onUpload 在解析阶段切换资产不发起创建，在同资产失败时展示错误提示', async () => {
    vi.spyOn(assetsApi, 'listModelEffects').mockResolvedValue([])
    const parseGate: { resolve: (() => void) | null } = { resolve: null }
    const createSpy = vi.spyOn(assetsApi, 'createModelEffect')
    vi.spyOn(assetsApi, 'parseModelEffectFile').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          parseGate.resolve = () =>
            resolve({
              name: '旧解析特效',
              description: '',
              definition: {
                schemaVersion: 1,
                runtime: 'builtin',
                variables: [],
                themes: [],
                layers: [],
              },
            })
        }),
    )

    const modelRef = ref(
      normalizeTwinConfig({ model: { asset: `asset:${ASSET_A}` } }).model,
    )
    const Host = defineComponent({
      /** 初始化测试宿主组件。 */
      setup() {
        provideTwinEffectSimulation(computed(() => undefined))
        return () =>
          h(ModelEffectFields, {
            model: modelRef.value,
            cameras: [],
            bindings: [],
            isDirty: false,
          })
      },
    })

    const wrapper = mount(Host)
    await flushPromises()

    const picker = wrapper.getComponent(DtFilePicker)
    picker.vm.$emit('select', [new File(['{}'], 'parse-race.json')])
    await flushPromises()

    modelRef.value = normalizeTwinConfig({
      model: { asset: `asset:${ASSET_B}` },
    }).model
    await flushPromises()
    parseGate.resolve?.()
    await flushPromises()
    expect(createSpy).not.toHaveBeenCalled()

    vi.spyOn(assetsApi, 'parseModelEffectFile').mockRejectedValueOnce(
      new Error('特效清单损坏'),
    )
    picker.vm.$emit('select', [new File(['bad'], 'broken.json')])
    await flushPromises()
    expect(wrapper.text()).toContain('特效清单损坏')

    vi.spyOn(assetsApi, 'parseModelEffectFile').mockRejectedValueOnce('unknown')
    picker.vm.$emit('select', [new File(['bad'], 'broken2.json')])
    await flushPromises()
    expect(wrapper.text()).toContain('上传特效文件失败')

    wrapper.unmount()
  })
})

/** 测试动态映射键更新与非法键、非法类型校验。 */
describe('BUG-293: twin.patch_config 支持动态映射并拦截原型链键', () => {
  /**
   * 构造测试用孪生助手工作面实例。
   * @param initial 初始孪生配置
   */
  function makeSurface(initial: TwinConfig) {
    let current = initial
    const deps: TwinSurfaceDeps = {
      config: () => current,
      patchConfig: (next) => {
        current = next
      },
      bindings: () => [],
      write: () => undefined,
      writeMany: () => undefined,
      drop: () => undefined,
      nodeId: () => 'n1',
      nodeLabel: () => '孪生场景',
      moduleType: () => 'twin-view',
      selection: () => TWIN_SELECT_MODEL,
      stage: () => null,
      read: () => undefined,
      save: () => Promise.resolve({ isSaved: true, message: '' }),
      savedVersion: () => 1,
    }
    return { surface: createTwinSurface(deps), getConfig: () => current }
  }

  /**
   * 构造助手工具调用请求对象。
   * @param name 工具名称
   * @param args 工具参数对象
   */
  function call(
    name: string,
    args: Record<string, unknown>,
  ): AssistantToolCall {
    return { call_id: 'c1', name, arguments: args }
  }

  /** 验证动态配置映射增删键及非法键和非法类型拦截。 */
  it('允许给空的 model.effect.layerOverrides 与 roam.segmentSettings 新增/删除键并拦截非法键和非法类型', async () => {
    const { surface, getConfig } = makeSurface(normalizeTwinConfig({}))

    const r1 = await surface.run(
      call('twin.patch_config', {
        section: 'model',
        patch: { effect: { layerOverrides: { holoFloor: false } } },
      }),
    )
    expect(r1).toMatchObject({ ok: true, changed: true })
    expect(getConfig().model.effect.layerOverrides).toEqual({
      holoFloor: false,
    })

    await surface.run(
      call('twin.patch_config', {
        section: 'model',
        patch: { effect: { layerOverrides: { holoFloor: null } } },
      }),
    )
    expect(getConfig().model.effect.layerOverrides).toEqual({})

    const r2 = await surface.run(
      call('twin.patch_config', {
        section: 'roam',
        patch: { segmentSettings: { 'cam-1': { segmentMs: 5000 } } },
      }),
    )
    expect(r2).toMatchObject({ ok: true, changed: true })
    expect(getConfig().roamTour.segmentSettings['cam-1']).toEqual({
      segmentMs: 5000,
      pauseMs: null,
    })

    await surface.run(
      call('twin.patch_config', {
        section: 'roam',
        patch: { segmentSettings: { 'cam-1': { pauseMs: 1200 } } },
      }),
    )
    expect(getConfig().roamTour.segmentSettings['cam-1']).toEqual({
      segmentMs: 5000,
      pauseMs: 1200,
    })

    await surface.run(
      call('twin.patch_config', {
        section: 'roam',
        patch: { segmentSettings: { 'cam-1': null } },
      }),
    )
    expect(getConfig().roamTour.segmentSettings).toEqual({})

    await expect(
      surface.run(
        call('twin.patch_config', {
          section: 'model',
          patch: { toString: 'bad' },
        }),
      ),
    ).rejects.toThrow('不是可配置字段')

    await expect(
      surface.run(
        call('twin.patch_config', {
          section: 'model',
          patch: { effect: { layerOverrides: 'bad' } },
        }),
      ),
    ).rejects.toThrow('必须是对象')

    await expect(
      surface.run(
        call('twin.patch_config', {
          section: 'model',
          patch: { effect: { layerOverrides: { constructor: true } } },
        }),
      ),
    ).rejects.toThrow('不是可配置字段')

    await expect(
      surface.run(
        call('twin.patch_config', {
          section: 'model',
          patch: { effect: { layerOverrides: { holoFloor: 'yes' } } },
        }),
      ),
    ).rejects.toThrow('必须是布尔值或 null')

    await expect(
      surface.run(
        call('twin.patch_config', {
          section: 'roam',
          patch: { segmentSettings: { 'cam-1': 'bad' } },
        }),
      ),
    ).rejects.toThrow('必须是对象或 null')
  })
})
