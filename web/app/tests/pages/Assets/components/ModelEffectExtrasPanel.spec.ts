/**
 * @fileoverview 素材库模型特效徽章与 v2 大屏交互扩展（透视、工况预设、相机视角）单元测试。
 */
import type { EffectPlugin } from '@dt/contracts'
import { DtButton } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import type { Asset } from '@/api/assets'
import AssetGalleryCard from '@/pages/Assets/components/AssetGalleryCard.vue'
import ModelEffectExtrasPanel from '@/pages/Assets/components/ModelEffectExtrasPanel.vue'
import {
  buildV2Definition,
  defaultCoordTransform,
  defaultSchemeExtras,
  parseV2Draft,
  type DraftSchemeExtras,
} from '@/pages/Assets/scripts/modelEffectComposer'
import { createModelWorkspaceExtras } from '@/pages/Assets/scripts/modelEffectExtras'

// 含特效三维模型测试夹具
const MODEL_ASSET: Asset = {
  id: '0192f0aa-0000-7000-8000-000000000001',
  ref: 'asset:0192f0aa-0000-7000-8000-000000000001',
  kind: 'model',
  name: '冷机.glb',
  contentType: 'model/gltf-binary',
  sizeBytes: 2048,
  checksum: 'abc',
  createdAt: '2026-12-16T00:00:00Z',
  createdBy: 'admin',
  variants: [],
  effectCount: 2,
}

/** 验证素材徽章与 v2 扩展配置往返行为。 */
describe('素材徽章与 v2 扩展配置往返', () => {
  /** 验证仅含特效的三维模型卡片显示特效数量徽章。 */
  it('AssetGalleryCard 仅为含特效的三维模型渲染「含 N 套特效」徽章', () => {
    const modelWrap = mount(AssetGalleryCard, { props: { asset: MODEL_ASSET } })
    expect(modelWrap.text()).toContain('含 2 套特效')
    const imgWrap = mount(AssetGalleryCard, {
      props: { asset: { ...MODEL_ASSET, kind: 'image', effectCount: 0 } },
    })
    expect(imgWrap.text()).not.toContain('套特效')
  })

  /** 验证 v2 草稿解析与构建保留透视、工况、视角与主题配置。 */
  it('parseV2Draft 与 buildV2Definition 完整保留外壳透视、工况预设、推荐视角与主题', () => {
    const plugin: EffectPlugin = {
      id: 'p1',
      slug: 'builtin.airflow',
      name: '气流粒子',
      description: '',
      category: 'fluid',
      runtime: 'declarative',
      source: 'builtin',
      status: 'published',
      latestVersion: '1.0.0',
      thumbnailUrl: '',
      tags: [],
      referenceCount: 0,
      createdAt: '',
      updatedAt: '',
      createdBy: '',
      latestManifest: {
        variables: [],
        configSchema: { groups: [], fields: [] },
      },
    }
    const extras = {
      ...defaultSchemeExtras(),
      xray: {
        enabled: true,
        shellNodeNames: ['Shell_Body'],
        shellOpacity: 0.2,
        wireframeColor: '#00f0ff',
        wireframeOpacity: 0.45,
      },
      scenarios: [
        {
          key: 'high_load',
          label: '满载工况',
          color: '#00e5ff',
          description: '',
          presetValues: { fanFrequency: 50 },
        },
      ],
      cameraPresets: [
        {
          key: 'front',
          label: '正视',
          position: [0, 3, 8] as [number, number, number],
          target: [0, 1, 0] as [number, number, number],
          fov: 42,
        },
      ],
      themes: [{ key: 'cyber', label: '赛博蓝', swatch: '#00d2ff' }],
    }
    const defn = buildV2Definition({
      name: '完整方案',
      description: '含扩展',
      coordTransform: defaultCoordTransform(),
      slots: [
        {
          key: 'air',
          label: '气流粒子',
          pluginId: 'p1',
          pluginSlug: 'builtin.airflow',
          pluginVersion: '1.0.0',
          defaultEnabled: true,
          config: {},
        },
      ],
      catalogBySlug: new Map([['builtin.airflow', plugin]]),
      extras,
    })
    const parsed = parseV2Draft(defn)
    expect(parsed.extras.xray.enabled).toBe(true)
    expect(parsed.extras.xray.shellNodeNames).toEqual(['Shell_Body'])
    expect(parsed.extras.scenarios[0]?.label).toBe('满载工况')
    expect(parsed.extras.cameraPresets[0]?.label).toBe('正视')
    expect(parsed.extras.themes).toHaveLength(1)
  })

  /** 验证工况条件、图层覆盖与自动匹配标志在往返转换中保持一致。 */
  it('parseV2Draft 与 buildV2Definition 往返保留工况的 all、any、layerOverrides 与 autoMatch', () => {
    const raw: Record<string, unknown> = {
      schemaVersion: 2,
      name: '带条件工况方案',
      description: '',
      coordTransform: defaultCoordTransform(),
      plugins: [],
      scenarios: [
        {
          key: 'fault',
          label: '故障告警',
          color: '#ef4444',
          description: '超频报警',
          all: [{ var: 'fanFrequency', op: 'gt', value: 60 }],
          any: [{ var: 'alarmFlag', op: 'gte', value: 1 }],
          layerOverrides: { airflow: false, thermal: true },
          presetValues: { fanFrequency: 65 },
        },
        {
          key: 'sim_preset',
          label: '工况预设 1',
          color: '#00e5ff',
          description: '',
          presetValues: { fanFrequency: 30 },
          autoMatch: false,
        },
      ],
    }
    const draft = parseV2Draft(raw)
    expect(draft.extras.scenarios[0]?.all).toEqual([
      { var: 'fanFrequency', op: 'gt', value: 60 },
    ])
    expect(draft.extras.scenarios[0]?.any).toEqual([
      { var: 'alarmFlag', op: 'gte', value: 1 },
    ])
    expect(draft.extras.scenarios[0]?.layerOverrides).toEqual({
      airflow: false,
      thermal: true,
    })
    expect(draft.extras.scenarios[1]?.autoMatch).toBe(false)

    const rebuilt = buildV2Definition({
      name: '带条件工况方案',
      description: '',
      coordTransform: draft.coordTransform,
      slots: draft.slots,
      catalogBySlug: new Map(),
      extras: draft.extras,
    })
    const scenarios = rebuilt.scenarios as Record<string, unknown>[]
    expect(scenarios[0]?.all).toEqual([
      { var: 'fanFrequency', op: 'gt', value: 60 },
    ])
    expect(scenarios[0]?.any).toEqual([
      { var: 'alarmFlag', op: 'gte', value: 1 },
    ])
    expect(scenarios[0]?.layerOverrides).toEqual({
      airflow: false,
      thermal: true,
    })
    expect(scenarios[1]?.autoMatch).toBe(false)
  })

  /** 验证扩展配置面板支持透视开关、工况保存与视角记录。 */
  it('ModelEffectExtrasPanel 支持切换外壳透视、存当前模拟值为工况与记录视角', async () => {
    const emitted: ReturnType<typeof defaultSchemeExtras>[] = []
    const captureSpy = vi.fn()
    const wrapper = mount(ModelEffectExtrasPanel, {
      props: {
        modelValue: defaultSchemeExtras(),
        nodeNames: ['Cabinet_Shell'],
        simVars: { fanFrequency: 45 },
        'onUpdate:modelValue': (next: DraftSchemeExtras) => emitted.push(next),
        onCaptureCamera: captureSpy,
      },
    })
    await wrapper.get('summary').trigger('click')
    await wrapper.get('button[role="switch"]').trigger('click')
    expect(emitted.at(-1)?.xray.enabled).toBe(true)

    const addScenarioBtn = wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('存当前模拟值为工况'))
    await addScenarioBtn?.trigger('click')
    expect(emitted.at(-1)?.scenarios).toHaveLength(1)
    expect(emitted.at(-1)?.scenarios[0]?.presetValues).toEqual({
      fanFrequency: 45,
    })
    expect(emitted.at(-1)?.scenarios[0]?.autoMatch).toBe(false)

    const captureBtn = wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('记录当前视角'))
    await captureBtn?.trigger('click')
    expect(captureSpy).toHaveBeenCalledOnce()
  })

  /** 验证工作台扩展控制器处理透视变更、工况应用与视角采集预览。 */
  it('createModelWorkspaceExtras 处理外壳透视变更、工况应用与相机视角采集预览', () => {
    const extras = ref<DraftSchemeExtras>(defaultSchemeExtras())
    const simVars = ref<Record<string, number>>({ fanFrequency: 20 })
    const onXrayChange = vi.fn()
    const applyCameraPreset = vi.fn()
    const ctrl = createModelWorkspaceExtras({
      extras,
      simVars,
      getStage: () => ({
        getCameraSnapshot: () => ({
          position: [1, 2, 3],
          target: [0, 0, 0],
          fov: 45,
        }),
        applyCameraPreset,
      }),
      onXrayChange,
    })

    ctrl.updateExtras({
      ...extras.value,
      xray: {
        ...extras.value.xray,
        enabled: true,
        shellNodeNames: ['Hull'],
        shellOpacity: 0.2,
      },
      scenarios: [
        {
          key: 'high',
          label: '高载',
          color: '#00e5ff',
          description: '',
          presetValues: { fanFrequency: 55 },
        },
      ],
    })
    expect(onXrayChange).toHaveBeenCalledOnce()
    expect(ctrl.simPresets.value[0]?.variableValues).toEqual({
      fanFrequency: 55,
    })

    const firstSim = ctrl.simPresets.value[0]
    expect(firstSim).toBeDefined()
    if (firstSim !== undefined) ctrl.applyScenarioPreset(firstSim)
    expect(simVars.value.fanFrequency).toBe(55)

    ctrl.captureCameraPreset()
    expect(extras.value.cameraPresets).toHaveLength(1)
    const firstCam = extras.value.cameraPresets[0]
    expect(firstCam).toBeDefined()
    if (firstCam !== undefined) ctrl.previewCameraPreset(firstCam)
    expect(applyCameraPreset).toHaveBeenCalledOnce()
  })
})
