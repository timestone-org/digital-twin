/** @fileoverview 验证模型特效检查器与变量联动行的绑定、上传、仿真及异常提示行为。 */
import { normalizeTwinConfig, type TwinModelEffect } from '@dt/twin-config'
import {
  DtButton,
  DtFilePicker,
  DtNumberInput,
  DtSelect,
  DtSlider,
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

const EFFECT_ID = '0192f0aa-0000-7000-8000-000000000002' // 测试特效标识
const ASSET_REF = 'asset:0192f0aa-0000-7000-8000-000000000001' // 测试模型资源引用

/** 构造示例模型特效清单数据。 */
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

/** 挂载注入特效仿真通道的字段测试宿主。 */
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
    /** 注入特效仿真通道并渲染模型特效字段组件。 */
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

/** 验证模型特效字段与变量联动行的配置与仿真交互。 */
describe('ModelEffectFields 与 ModelEffectVarRow', () => {
  /** 验证未选择模型素材时展示引导提示。 */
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

  /** 验证变量点位绑定、控制模式调整、比例映射及特效包上传。 */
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

  /** 验证主题、透视、图层开关、推荐视点导入与本地仿真预设控制。 */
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

    const slider = wrapper.findComponent(DtSlider)
    slider.vm.$emit('update:modelValue', 35)
    expect(simHolder.channel?.overrides.value).toEqual({ fanFrequency: 35 })

    wrapper.findAllComponents(DtSelect)[0]?.vm.$emit('update:modelValue', '')
    expect(emittedEffects.at(-1)).toMatchObject({
      effectId: '',
      enabled: false,
      variables: [],
    })
    wrapper.unmount()
  })

  /** 验证非直连绑定来源摘要、自动模式提示及布尔与枚举变量仿真。 */
  it('支持非 OPC-UA 绑定来源摘要、自动模式已绑定提示及布尔/枚举变量控制与模拟', async () => {
    const richFx: ModelEffect = {
      ...sampleEffect(),
      manifest: {
        ...sampleEffect().manifest,
        variables: [
          {
            key: 'alarm',
            label: '告警状态',
            unit: '',
            kind: 'boolean',
            defaultValue: false,
            min: null,
            max: null,
            step: null,
            description: '',
            options: [],
          },
          {
            key: 'runMode',
            label: '运行模式',
            unit: '',
            kind: 'enum',
            defaultValue: 1,
            min: null,
            max: null,
            step: null,
            description: '',
            options: [
              { value: '0', label: '停机' },
              { value: '1', label: '制冷' },
            ],
          },
        ],
      },
    }
    mocks.listModelEffects.mockResolvedValue([richFx])
    const cfg = normalizeTwinConfig({
      model: {
        asset: ASSET_REF,
        effect: {
          enabled: true,
          effectId: EFFECT_ID,
          variables: [
            {
              key: 'alarm',
              mode: 'default',
              staticValue: 0,
              scale: 1,
              offset: 0,
              fallback: 0,
            },
            {
              key: 'runMode',
              mode: 'static',
              staticValue: 1,
              scale: 1,
              offset: 0,
              fallback: 0,
            },
          ],
        },
      },
    })
    const emitted: TwinModelEffect[] = []
    const simHolder: { channel: TwinEffectSimulationChannel | null } = {
      channel: null,
    }
    const Host = defineComponent({
      /** 注入空实时值仿真通道并渲染模型特效字段组件。 */
      setup() {
        simHolder.channel = provideTwinEffectSimulation(computed(() => ({})))
        return () =>
          h(ModelEffectFields, {
            model: cfg.model,
            cameras: [],
            bindings: [
              {
                id: 'b-comp',
                nodeId: 'n1',
                fieldKey: 'modelEffectValues[0].value',
                sourceKind: 'computed',
                nodeKey: null,
                staticValueJson: null,
                computeJson: null,
                detailJson: null,
                transformJson: null,
                createdAt: '',
                updatedAt: '',
              },
            ],
            isDirty: false,
            'onUpdate:effect': (next: TwinModelEffect) => emitted.push(next),
          })
      },
    })
    const wrapper = mount(Host, { global: { stubs: { teleport: true } } })
    await flushPromises()

    expect(wrapper.text()).toContain('派生计算公式')
    expect(wrapper.text()).not.toContain('尚未绑定点位')
    await buttonByText(wrapper, '调整映射/回退').trigger('click')
    expect(emitted.at(-1)?.variables[0]?.mode).toBe('point')

    const selects = wrapper.findAllComponents(DtSelect)
    const enumStatic = selects.find((s) => s.props('label') === '固定选项')
    enumStatic?.vm.$emit('update:modelValue', '0')
    expect(emitted.at(-1)?.variables[1]?.staticValue).toBe(0)

    const enumSim = selects.find((s) => s.props('label') === '运行模式')
    enumSim?.vm.$emit('update:modelValue', '0')
    expect(simHolder.channel?.overrides.value.runMode).toBe(0)

    const boolSim = wrapper
      .findAllComponents(DtSwitch)
      .find((s) => s.props('label') === '告警状态')
    boolSim?.vm.$emit('update:modelValue', true)
    expect(simHolder.channel?.overrides.value.alarm).toBe(1)
    expect(wrapper.text()).not.toContain('null')
    wrapper.unmount()
    expect(simHolder.channel?.overrides.value.alarm).toBe(1)
  })

  /** 验证语义状态徽章、固定值暂停提示、错误重试及全息底座冲突避让。 */
  it('展示语义状态徽章、固定值暂停警告、运行态错误重试与全息底座冲突避让', async () => {
    const holoFx: ModelEffect = {
      ...sampleEffect(),
      manifest: {
        ...sampleEffect().manifest,
        layers: [
          {
            key: 'floor',
            label: '全息底座',
            kind: 'holoFloor',
            defaultEnabled: true,
          },
        ],
      },
    }
    mocks.listModelEffects.mockResolvedValue([holoFx])
    const cfg = normalizeTwinConfig({
      model: {
        asset: ASSET_REF,
        sceneEffects: { pedestal: { enabled: true } },
        effect: {
          enabled: true,
          effectId: EFFECT_ID,
          variables: [
            {
              key: 'fanFrequency',
              label: '送风机频率',
              unit: 'Hz',
              min: 0,
              max: 60,
              mode: 'static',
              staticValue: 30,
              scale: 1,
              offset: 0,
              fallback: 0,
            },
          ],
        },
      },
    })
    const emitted: TwinModelEffect[] = []
    const disabledPedestal = vi.fn()
    const retrySpy = vi.fn()
    const simHolder: { channel: TwinEffectSimulationChannel | null } = {
      channel: null,
    }
    const Host = defineComponent({
      /** 注入带错误与诊断信息的仿真通道并渲染模型特效字段组件。 */
      setup() {
        const ch = provideTwinEffectSimulation(computed(() => ({})))
        ch.registerRetry(retrySpy)
        ch.setRuntimeError('加载特效包失败（HTTP 404）')
        ch.setRuntimeDiagnostics([
          {
            key: 'floor',
            slug: 'builtin.holo-floor',
            status: 'error',
            error: '着色器编译异常',
          },
        ])
        simHolder.channel = ch
        return () =>
          h(ModelEffectFields, {
            model: cfg.model,
            cameras: [],
            bindings: [
              {
                id: 'b-static-paused',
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
            isDirty: false,
            'onUpdate:effect': (next: TwinModelEffect) => emitted.push(next),
            onDisablePedestal: disabledPedestal,
          })
      },
    })
    const wrapper = mount(Host, { global: { stubs: { teleport: true } } })
    await flushPromises()

    expect(wrapper.text()).toContain('固定值')
    expect(wrapper.text()).toContain('已绑定的点位（s1:freq）已暂停')
    await buttonByText(wrapper, '切换为点位联动').trigger('click')
    expect(emitted.at(-1)?.variables[0]?.mode).toBe('point')

    expect(
      wrapper.get('[data-test="model-effect-runtime-error"]').text(),
    ).toContain('HTTP 404')
    await wrapper.get('[data-test="retry-model-effect"]').trigger('click')
    expect(retrySpy).toHaveBeenCalledOnce()

    expect(
      wrapper.get('[data-test="model-effect-broken-plugins"]').text(),
    ).toContain('着色器编译异常')

    expect(
      wrapper.get('[data-test="pedestal-holo-conflict"]').text(),
    ).toContain('全息底座')
    await wrapper.get('[data-test="disable-stage-pedestal"]').trigger('click')
    expect(disabledPedestal).toHaveBeenCalledOnce()
    wrapper.unmount()
  })
})

/**
 * 按包含的按钮文本查找按钮组件。
 * @param wrapper 组件挂载包装器
 * @param label 目标按钮文本片段
 */
function buttonByText(wrapper: ReturnType<typeof mount>, label: string) {
  const found = wrapper
    .findAllComponents(DtButton)
    .find((btn) => btn.text().includes(label))
  if (found === undefined) throw new Error(`找不到按钮：${label}`)
  return found
}
