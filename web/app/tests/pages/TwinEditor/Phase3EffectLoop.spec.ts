/**
 * @fileoverview TwinEditor 装配闭环、绑定收窄、批量替换与 DashboardEditor 通用摘要测试。
 */
import type { BindingPayload, ModelEffect, ModuleManifest } from '@dt/contracts'
import { normalizeTwinConfig, type TwinModelRef } from '@dt/twin-config'
import { DtButton } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h } from 'vue'

import type { Asset } from '@/api/assets'
import SubEditorEntry from '@/pages/DashboardEditor/components/SubEditorEntry.vue'
import TwinBindingPane from '@/pages/TwinEditor/components/TwinBindingPane.vue'
import ModelInspector from '@/pages/TwinEditor/components/inspector/ModelInspector.vue'
import {
  batchCandidates,
  replacementPlan,
} from '@/pages/TwinEditor/scripts/batchConfig'
import { configPreviewOf } from '@/pages/TwinEditor/scripts/configPreview'
import { provideTwinEffectSimulation } from '@/pages/TwinEditor/scripts/effectSimulation'
import { filterTwinOutline } from '@/pages/TwinEditor/scripts/outlineFilter'
import {
  TWIN_SCENE_ENTRIES,
  buildTwinOutline,
  twinIssueSelection,
} from '@/pages/TwinEditor/scripts/outlineNodes'
import { scopeOutline } from '@/pages/TwinEditor/scripts/outlineScope'
import {
  applyPreviewData,
  previewDataRows,
  rowSample,
} from '@/pages/TwinEditor/scripts/previewData'
import { TWIN_SELECT_MODEL } from '@/pages/TwinEditor/scripts/types'

const apiMocks = vi.hoisted(() => ({
  getAsset: vi.fn(),
  listModelEffects: vi.fn(),
}))

vi.mock('@/api/assets', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/api/assets')),
  getAsset: apiMocks.getAsset,
  listModelEffects: apiMocks.listModelEffects,
}))

vi.mock('@/features/assets/useAssetName', () => ({
  useAssetName: () => computed(() => '冷机.glb'),
}))

const ASSET_ID = '0192f0aa-0000-7000-8000-000000000001' // 测试模型资产标识
const EFFECT_ID = '0192f0aa-0000-7000-8000-000000000002' // 测试特效方案标识

// 测试模型资产夹具
const MODEL_ASSET: Asset = {
  id: ASSET_ID,
  ref: `asset:${ASSET_ID}`,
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

// 测试模型特效方案夹具
const SAMPLE_EFFECT: ModelEffect = {
  id: EFFECT_ID,
  assetId: ASSET_ID,
  name: '多插件组合方案',
  description: '',
  schemaVersion: 2,
  sizeBytes: 512,
  checksum: 'sum2',
  createdAt: '2026-12-16T00:00:00Z',
  updatedAt: '2026-12-16T00:00:00Z',
  createdBy: 'admin',
  manifest: {
    variables: [
      {
        key: 'fanFrequency',
        label: '送风机频率',
        unit: 'Hz',
        kind: 'number',
        defaultValue: 40,
        min: 0,
        max: 50,
        step: 1,
        description: '',
        options: [],
      },
    ],
    themes: [],
    layers: [
      {
        key: 'floor',
        label: '全息底座',
        kind: 'holoFloor',
        defaultEnabled: true,
      },
    ],
    hasXray: false,
    cameraPresets: [],
    scenarios: [],
  },
}

// 测试模型特效变量绑定夹具
const SAMPLE_BINDING: BindingPayload = {
  id: 'b-fx-0',
  nodeId: 'node-1',
  fieldKey: 'modelEffectValues[0].value',
  sourceKind: 'opcua',
  nodeKey: 'plc1:AHU01.freq',
  staticValueJson: null,
  computeJson: null,
  detailJson: null,
  transformJson: null,
  createdAt: '',
  updatedAt: '',
}

afterEach(() => {
  vi.clearAllMocks()
})

/** TwinEditor 模型特效装配闭环、绑定收窄、筛选与批量替换测试。 */
describe('Phase 3: TwinEditor 装配闭环、绑定收窄、筛选与批量替换', () => {
  /** 验证 ModelInspector 检测到模型已配特效时提供一键启用入口。 */
  it('ModelInspector 检测到模型已配特效时提供一键启用引导', async () => {
    apiMocks.listModelEffects.mockResolvedValue([SAMPLE_EFFECT])
    const cfg = normalizeTwinConfig({ model: { asset: MODEL_ASSET.ref } })
    const updates: (typeof cfg.model)[] = []
    const Host = defineComponent({
      /** 挂载模型检查器并收集配置更新。 */
      setup() {
        provideTwinEffectSimulation(computed(() => ({})))
        return () =>
          h(ModelInspector, {
            modelValue: cfg.model,
            frameOrigin: [0, 0, 0],
            'onUpdate:modelValue': (next: TwinModelRef) => updates.push(next),
          })
      },
    })
    const wrapper = mount(Host, { global: { stubs: { teleport: true } } })
    await flushPromises()
    expect(
      wrapper.get('[data-test="quick-enable-model-effect"]').text(),
    ).toContain('1 套预设特效')
    const enableBtn = wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('一键启用'))
    await enableBtn?.trigger('click')
    expect(updates.at(-1)?.effect).toMatchObject({
      enabled: true,
      effectId: EFFECT_ID,
    })
    expect(updates.at(-1)?.effect.variables[0]?.label).toBe('送风机频率')
    wrapper.unmount()
  })

  /** 验证选中模型时绑定面板收窄至模型特效变量，大纲筛选保留未绑定与问题模型。 */
  it('TwinBindingPane 选中模型时精准收窄到模型特效变量，大纲筛选保留未绑定与问题模型', () => {
    const cfg = normalizeTwinConfig({
      model: {
        asset: MODEL_ASSET.ref,
        effect: {
          enabled: true,
          effectId: EFFECT_ID,
          variables: [{ key: 'fanFrequency', label: '送风机频率', unit: 'Hz' }],
        },
      },
    })
    const pane = mount(TwinBindingPane, {
      props: {
        config: cfg,
        bindings: [],
        selection: TWIN_SELECT_MODEL,
        isDirty: false,
      },
      global: { stubs: { BindingPanel: true } },
    })
    expect(pane.text()).toContain('仅显示选中的模型特效')

    const baseOutline = filterTwinOutline(
      buildTwinOutline(cfg, new Set(['model'])),
      TWIN_SCENE_ENTRIES,
      '',
    )
    const unbound = scopeOutline(baseOutline, cfg, [], 'all', 'unbound')
    expect(unbound.scene.map((s) => s.entry.key)).toEqual(['model'])

    const issues = scopeOutline(
      baseOutline,
      cfg,
      [SAMPLE_BINDING],
      'scene',
      'issues',
      new Set(['model']),
    )
    expect(issues.scene.map((s) => s.entry.key)).toEqual(['model'])
    expect(
      twinIssueSelection({
        kind: 'model-effect-missing-id',
        entityId: 'model',
        path: 'model.effect.effectId',
        detail: '缺少方案',
      }),
    ).toEqual(TWIN_SELECT_MODEL)
  })

  /** 验证批量替换与配置预览支持模型特效，且部件隔离时暂停整机特效。 */
  it('批量点位替换与配置预览均支持模型特效，单部件隔离自动暂停整机特效', () => {
    const cfg = normalizeTwinConfig({
      model: {
        asset: MODEL_ASSET.ref,
        effect: {
          enabled: true,
          effectId: EFFECT_ID,
          variables: [{ key: 'fanFrequency', label: '送风机频率', unit: 'Hz' }],
        },
      },
      parts: [{ id: 'p1', name: '风机', nodes: ['Fan_Mesh'] }],
    })
    expect(batchCandidates(cfg, 'modelEffects')).toEqual([
      { id: 'fanFrequency', name: '送风机频率' },
    ])
    const plan = replacementPlan(
      cfg,
      [SAMPLE_BINDING],
      'modelEffects',
      ['fanFrequency'],
      {
        find: 'AHU01',
        replace: 'AHU02',
      },
    )
    expect(plan).toHaveLength(1)
    expect(plan[0]?.after).toBe('plc1:AHU02.freq')

    const partPreview = configPreviewOf(cfg, { kind: 'parts', id: 'p1' }, null)
    expect(partPreview.config.model.effect.enabled).toBe(false)

    const rows = previewDataRows(cfg, TWIN_SELECT_MODEL, null)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.slot).toBe('modelEffects')
    const nextVals = applyPreviewData(
      {
        parts: {},
        effectParts: {},
        anchors: {},
        panels: {},
        arrows: {},
        flows: {},
        partFields: {},
        animations: {},
        modelEffects: { fanFrequency: 30 },
      },
      rows,
      { 'modelEffects:fanFrequency': 48 },
    )
    const firstRow = rows[0]
    expect(firstRow).toBeDefined()
    if (firstRow !== undefined) expect(rowSample(nextVals, firstRow)).toBe(48)
  })
})

/** DashboardEditor 子编辑器摘要展示测试。 */
describe('Phase 3: DashboardEditor 泛型子编辑器摘要', () => {
  /** 验证 SubEditorEntry 展示模型名、特效方案名与变量绑定进度。 */
  it('SubEditorEntry 异步解析并展示模型名、特效方案名与变量绑定进度', async () => {
    apiMocks.getAsset.mockResolvedValue(MODEL_ASSET)
    apiMocks.listModelEffects.mockResolvedValue([SAMPLE_EFFECT])
    const subEditor: NonNullable<ModuleManifest['subEditor']> = {
      configKey: 'twin',
      routeName: 'twin-editor',
      label: '打开孪生编辑器',
    }
    const wrapper = mount(SubEditorEntry, {
      props: {
        subEditor,
        value: { model: { asset: MODEL_ASSET.ref } },
        summary: [
          {
            label: '三维模型',
            value: MODEL_ASSET.ref,
            assetRef: MODEL_ASSET.ref,
            intent: 'info',
          },
          {
            label: '模型特效',
            value: '已启用',
            modelEffectRef: { assetRef: MODEL_ASSET.ref, effectId: EFFECT_ID },
            intent: 'success',
          },
          { label: '变量绑定', value: '已绑 1 / 1 个变量', intent: 'success' },
        ],
      },
    })
    await flushPromises()
    const summaryText = wrapper.get('[data-test="sub-editor-summary"]').text()
    expect(summaryText).toContain('冷机.glb')
    expect(summaryText).toContain('多插件组合方案')
    expect(summaryText).toContain('已绑 1 / 1 个变量')
  })
})
