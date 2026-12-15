/** @fileoverview TwinEditor 模型特效检查器与变量联动行组件单测。 */
import { normalizeTwinConfig, type TwinModelEffect } from '@dt/twin-config'
import {
  DtButton,
  DtFilePicker,
  DtNumberInput,
  DtSelect,
  DtSwitch,
} from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h } from 'vue'

import type { ModelEffect } from '@/api/assets'
import ModelEffectFields from '@/pages/TwinEditor/components/fields/ModelEffectFields.vue'
import {
  provideTwinEffectSimulation,
  type TwinEffectSimulationChannel,
} from '@/pages/TwinEditor/scripts/effectSimulation'

const mocks = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastInfo: vi.fn(),
  listModelEffects: vi.fn(),
  parseModelEffectFile: vi.fn(),
  createModelEffect: vi.fn(),
}))

vi.mock('@dt/ui', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@dt/ui')),
  useToast: () => ({ success: mocks.toastSuccess, info: mocks.toastInfo }),
}))

vi.mock('@/api/assets', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/api/assets')),
  listModelEffects: mocks.listModelEffects,
  parseModelEffectFile: mocks.parseModelEffectFile,
  createModelEffect: mocks.createModelEffect,
}))

const EFFECT_ID = '0192f0aa-0000-7000-8000-000000000002'
const ASSET_REF = 'asset:0192f0aa-0000-7000-8000-000000000001'

function sampleEffect(): ModelEffect {
  return {
    id: EFFECT_ID,
    assetId: '0192f0aa-0000-7000-8000-000000000001',
    name: 'AHU 特效',
    description: '',
    schemaVersion: 1,
    sizeBytes: 512,
    checksum: 'sum1',
    createdAt: '2026-12-15T00:00:00Z',
    updatedAt: '2026-12-15T00:00:00Z',
    createdBy: 'admin',
    manifest: {
      variables: [
        {
          key: 'fanFrequency',
          label: '送风机频率',
          unit: 'Hz',
          kind: 'number',
          defaultValue: 45,
          min: 0,
          max: 60,
          step: 1,
          description: '主风机运行频率',
          options: [],
        },
      ],
      themes: [
        { key: 'cyber', label: '赛博蓝', swatch: '#00d2ff' },
        { key: 'obsidian', label: '黑曜金', swatch: '#f5b942' },
      ],
      layers: [
        {
          key: 'airflow',
          label: '3D 流体风道',
          kind: 'airflow',
          defaultEnabled: true,
        },
      ],
      hasXray: true,
      cameraPresets: [
        {
          key: 'hero',
          label: '全景展示',
          position: [0, 4, 12],
          target: [0, 2, 0],
          fov: 42,
        },
      ],
      scenarios: [
        {
          key: 'cool',
          label: '表冷工况',
          color: '#00d8ff',
          description: '冷水阀开启',
          presetValues: { fanFrequency: 48 },
        },
      ],
    },
  }
}

afterEach(() => {
  vi.clearAllMocks()
})

function mountFieldsHost() {
  const cfg = normalizeTwinConfig({
    model: {
      asset: ASSET_REF,
      effect: {
        enabled: true,
        effectId: EFFECT_ID,
        variables: [
          {
            key: 'fanFrequency',
            mode: 'point',
            staticValue: 45,
            scale: 1,
            offset: 0,
            fallback: 0,
          },
        ],
      },
    },
  })
  const simHolder: { channel: TwinEffectSimulationChannel | null } = {
    channel: null,
  }
  const emittedEffects: TwinModelEffect[] = []
  const pickEvents: string[] = []
  const dropEvents: string[] = []
  const importEvents: unknown[] = []

  const Host = defineComponent({
    setup() {
      simHolder.channel = provideTwinEffectSimulation(
        computed(() => ({ fanFrequency: 42 })),
      )
      return () =>
        h(ModelEffectFields, {
          model: cfg.model,
          cameras: cfg.cameras,
          bindings: [
            {
              id: 'b1',
              nodeId: 'n1',
              fieldKey: 'modelEffectValues[0].value',
              sourceKind: 'opcua',
              nodeKey: 's1:freq',
              staticValueJson: null,
              computeJson: null,
              detailJson: null,
              transformJson: null,
              createdAt: '',
              updatedAt: '',
            },
          ],
          isDirty: true,
          'onUpdate:effect': (next: TwinModelEffect) =>
            emittedEffects.push(next),
          onPickPoint: (key: string) => pickEvents.push(key),
          onDropBinding: (key: string) => dropEvents.push(key),
          onImportCameras: (cams: unknown[]) => importEvents.push(cams),
        })
    },
  })

  const wrapper = mount(Host, { global: { stubs: { teleport: true } } })
  return {
    wrapper,
    simHolder,
    emittedEffects,
    pickEvents,
    dropEvents,
    importEvents,
  }
}

describe('ModelEffectFields 与 ModelEffectVarRow', () => {
  it('未选模型素材时展示引导提示', () => {
    const cfg = normalizeTwinConfig({})
    const wrapper = mount(ModelEffectFields, {
      props: {
        model: cfg.model,
        cameras: [],
        bindings: [],
        isDirty: false,
      },
    })
    expect(wrapper.text()).toContain('请先在「模型」页签选择一个三维模型素材')
  })

  it('支持变量点位绑定、控制模式与比例映射及特效上传', async () => {
    const fx = sampleEffect()
    mocks.listModelEffects.mockResolvedValue([fx])
    mocks.parseModelEffectFile.mockResolvedValue({
      name: '新传特效',
      description: '',
      definition: { schemaVersion: 1 },
    })
    mocks.createModelEffect.mockResolvedValue({
      ...fx,
      id: 'e-uploaded',
      name: '新传特效',
    })

    const { wrapper, emittedEffects, pickEvents, dropEvents } =
      mountFieldsHost()
    await flushPromises()

    expect(wrapper.text()).toContain('送风机频率')
    expect(wrapper.text()).toContain('s1:freq')
    expect(wrapper.text()).toContain('新绑定保存后开始接收实时数据')

    await buttonByText(wrapper, '更换点位')?.trigger('click')
    await buttonByText(wrapper, '解除绑定')?.trigger('click')
    expect(pickEvents).toEqual(['modelEffectValues[0].value'])
    expect(dropEvents).toEqual(['modelEffectValues[0].value'])

    wrapper
      .findAllComponents(DtSelect)[1]
      ?.vm.$emit('update:modelValue', 'static')
    expect(emittedEffects.at(-1)?.variables[0]?.mode).toBe('static')

    wrapper
      .findAllComponents(DtNumberInput)[0]
      ?.vm.$emit('update:modelValue', 2)
    expect(emittedEffects.at(-1)?.variables[0]?.scale).toBe(2)

    wrapper
      .getComponent(DtFilePicker)
      .vm.$emit('select', [
        new File(['{}'], 'up.effect.json', { type: 'application/json' }),
      ])
    await flushPromises()
    expect(mocks.createModelEffect).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

  it('支持切换主题、X-Ray、图层、推荐视点导入与本地仿真预设', async () => {
    mocks.listModelEffects.mockResolvedValue([sampleEffect()])
    const { wrapper, simHolder, emittedEffects, importEvents } =
      mountFieldsHost()
    await flushPromises()

    await buttonByText(wrapper, '导入 1 个推荐视点').trigger('click')
    expect(importEvents).toHaveLength(1)

    await buttonByText(wrapper, '黑曜金').trigger('click')
    expect(emittedEffects.at(-1)?.theme).toBe('obsidian')

    const switches = wrapper.findAllComponents(DtSwitch)
    switches[1]?.vm.$emit('update:modelValue', true)
    expect(emittedEffects.at(-1)?.xray).toBe(true)
    switches[2]?.vm.$emit('update:modelValue', false)
    expect(emittedEffects.at(-1)?.layerOverrides).toEqual({ airflow: false })

    await buttonByText(wrapper, '表冷工况').trigger('click')
    expect(simHolder.channel?.overrides.value).toEqual({ fanFrequency: 48 })
    await buttonByText(wrapper, '恢复实时控制').trigger('click')
    expect(simHolder.channel?.overrides.value).toEqual({})
    wrapper.unmount()
  })
})

function buttonByText(wrapper: ReturnType<typeof mount>, label: string) {
  const found = wrapper
    .findAllComponents(DtButton)
    .find((btn) => btn.text().includes(label))
  if (found === undefined) throw new Error(`找不到按钮：${label}`)
  return found
}
