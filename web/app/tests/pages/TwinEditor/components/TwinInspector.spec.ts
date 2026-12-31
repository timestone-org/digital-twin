/** @fileoverview 验证右栏检查器的类型分派、整份写回、事件转发以及染色与效果绑定检测。 */
import { normalizeTwinConfig, type TwinConfig } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import type { Component } from 'vue'
import { describe, expect, it } from 'vitest'

import AnchorInspector from '@/pages/TwinEditor/components/inspector/AnchorInspector.vue'
import ArrowInspector from '@/pages/TwinEditor/components/inspector/ArrowInspector.vue'
import CameraInspector from '@/pages/TwinEditor/components/inspector/CameraInspector.vue'
import FlowInspector from '@/pages/TwinEditor/components/inspector/FlowInspector.vue'
import ModelInspector from '@/pages/TwinEditor/components/inspector/ModelInspector.vue'
import PanelInspector from '@/pages/TwinEditor/components/inspector/PanelInspector.vue'
import PartInspector from '@/pages/TwinEditor/components/inspector/PartInspector.vue'
import RoamTourInspector from '@/pages/TwinEditor/components/inspector/RoamTourInspector.vue'
import ViewpointsInspector from '@/pages/TwinEditor/components/inspector/ViewpointsInspector.vue'
import TwinInspector from '@/pages/TwinEditor/components/TwinInspector.vue'
import type { TwinSelection } from '@/pages/TwinEditor/scripts/types'
import type { Vec3 } from '@dt/twin-config'

const ORIGIN: Vec3 = [0, 0, 0] // 测试参考原点

// 各类测试实体配置集合
const CONFIG: TwinConfig = normalizeTwinConfig({
  parts: [
    { id: 'pt1', name: '泵体' },
    { id: 'pt2', name: '底座' },
  ],
  anchors: [
    { id: 'a1', name: '进口' },
    { id: 'a2', name: '出口' },
  ],
  cameras: [
    { id: 'c1', name: '总览' },
    { id: 'c2', name: '侧视' },
  ],
  panels: [
    { id: 'p1', name: '泵组', fields: [{ key: 'temp', label: '温度' }] },
    { id: 'p2', name: '风机', fields: [] },
  ],
  arrows: [
    { id: 'ar1', name: '进气' },
    { id: 'ar2', name: '排气' },
  ],
  flows: [
    { id: 'f1', name: '冷却水' },
    { id: 'f2', name: '回水' },
  ],
})

/**
 * 按选中对象挂载检查器组件。
 * @param selection 当前选中对象
 */
function mountInspector(selection: TwinSelection) {
  return mount(TwinInspector, {
    props: {
      config: CONFIG,
      selection,
      modelNodes: ['Pump', 'Base'],
      picking: false,
      roamPreviewing: false,
      gizmoMode: 'translate',
      frameOrigin: ORIGIN,
      bindings: [],
    },
  })
}

/** 检查器挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountInspector>

/**
 * 读取最近一次向上发出的配置补丁。
 * @param wrapper 检查器挂载包装器
 */
function lastPatch(wrapper: Wrapper): Partial<TwinConfig> {
  const events = wrapper.emitted('patch')
  if (!events?.length) throw new Error('没有向上发 patch')
  return events[events.length - 1]?.[0] as Partial<TwinConfig>
}

/** 选中项到目标检查器组件的测试用例条目。 */
type DispatchCase = readonly [string, TwinSelection, Component]

// 检查器分派测试用例列表
const DISPATCH: readonly DispatchCase[] = [
  ['model', { kind: 'model' }, ModelInspector],
  ['viewpoints', { kind: 'viewpoints' }, ViewpointsInspector],
  ['roam', { kind: 'roam' }, RoamTourInspector],
  ['parts', { kind: 'parts', id: 'pt1' }, PartInspector],
  ['anchors', { kind: 'anchors', id: 'a1' }, AnchorInspector],
  ['cameras', { kind: 'cameras', id: 'c1' }, CameraInspector],
  ['panels', { kind: 'panels', id: 'p1' }, PanelInspector],
  ['arrows', { kind: 'arrows', id: 'ar1' }, ArrowInspector],
  ['flows', { kind: 'flows', id: 'f1' }, FlowInspector],
]

/** 验证不同选中类型准确渲染对应检查器。 */
describe('选中什么就画什么', () => {
  /** 验证各选中类型映射到指定检查器。 */
  it.each(DISPATCH)(
    '选中 %s 画出对应的检查器',
    (_name, selection, expected) => {
      expect(mountInspector(selection).findComponent(expected).exists()).toBe(
        true,
      )
    },
  )

  /** 验证任意时刻仅渲染单个检查器组件。 */
  it('⚠ 一次只画一种：分派链漏写 v-else 会同时画出两个检查器', () => {
    const wrapper = mountInspector({ kind: 'anchors', id: 'a1' })

    expect(wrapper.findComponent(AnchorInspector).exists()).toBe(true)
    expect(wrapper.findComponent(PartInspector).exists()).toBe(false)
    expect(wrapper.findComponent(ArrowInspector).exists()).toBe(false)
  })

  /** 验证选中不存在实体时显示空状态提示。 */
  it('选中的实体已经不在了就说出来，不画任何检查器', () => {
    const wrapper = mountInspector({ kind: 'anchors', id: 'gone' })

    expect(wrapper.text()).toContain('所选对象已不存在')
    expect(wrapper.findComponent(AnchorInspector).exists()).toBe(false)
  })
})

/** 列表型实体写回测试用例条目。 */
type ListCase = readonly [string, TwinSelection, Component, string]

// 列表型实体写回测试用例列表
const LISTS: readonly ListCase[] = [
  ['anchors', { kind: 'anchors', id: 'a1' }, AnchorInspector, 'a2'],
  ['cameras', { kind: 'cameras', id: 'c1' }, CameraInspector, 'c2'],
  ['panels', { kind: 'panels', id: 'p1' }, PanelInspector, 'p2'],
  ['arrows', { kind: 'arrows', id: 'ar1' }, ArrowInspector, 'ar2'],
  ['flows', { kind: 'flows', id: 'f1' }, FlowInspector, 'f2'],
  ['parts', { kind: 'parts', id: 'pt1' }, PartInspector, 'pt2'],
]

/** 单例配置写回测试用例条目。 */
type SingletonCase = readonly [string, TwinSelection, Component]

// 单例配置写回测试用例列表
const SINGLETONS: readonly SingletonCase[] = [
  ['model', { kind: 'model' }, ModelInspector],
  ['viewpoints', { kind: 'viewpoints' }, ViewpointsInspector],
  ['roamTour', { kind: 'roam' }, RoamTourInspector],
]

/** 验证修改配置时按完整列表或整段单例向上写回。 */
describe('改完整份写回', () => {
  /** 验证更新列表项时保留同组其余实体。 */
  it.each(LISTS)(
    '改 %s 里的一项，另一项还在原地',
    (key, selection, child, siblingId) => {
      const wrapper = mountInspector(selection)
      const list = CONFIG[key as 'anchors'] as readonly { id: string }[]

      wrapper
        .findComponent(child)
        .vm.$emit('update:modelValue', { ...list[0], name: '改过了' })

      const patched = lastPatch(wrapper)[key as 'anchors'] as readonly {
        id: string
        name?: string
      }[]
      expect(patched).toHaveLength(2)
      expect(patched[0]?.name).toBe('改过了')
      expect(patched[1]?.id).toBe(siblingId)
    },
  )

  /** 验证单例配置变更时直接整段写回。 */
  it.each(SINGLETONS)('单例段 %s 直接整段写回', (key, selection, child) => {
    const wrapper = mountInspector(selection)
    const next = CONFIG[key as 'model']

    wrapper.findComponent(child).vm.$emit('update:modelValue', next)

    expect(lastPatch(wrapper)).toEqual({ [key]: next })
  })
})

/** 验证检查器内各类交互动作按契约向上转发。 */
describe('往上转发的动作', () => {
  /** 验证部件发起节点拾取请求。 */
  it('部件要拾取模型节点', () => {
    const wrapper = mountInspector({ kind: 'parts', id: 'pt1' })

    wrapper.findComponent(PartInspector).vm.$emit('requestPickNode')

    expect(wrapper.emitted('requestPick')?.[0]).toEqual(['node'])
  })

  /** 验证锚点发起位置拾取请求。 */
  it('锚点要拾取的是位置，不是节点', () => {
    const wrapper = mountInspector({ kind: 'anchors', id: 'a1' })

    wrapper.findComponent(AnchorInspector).vm.$emit('requestPickPosition')

    expect(wrapper.emitted('requestPick')?.[0]).toEqual(['position'])
  })

  /** 验证取消拾取事件原样上抛。 */
  it('取消拾取原样上抛', () => {
    const wrapper = mountInspector({ kind: 'anchors', id: 'a1' })

    wrapper.findComponent(AnchorInspector).vm.$emit('cancelPick')

    expect(wrapper.emitted('cancelPick')).toHaveLength(1)
  })

  /** 验证视点保存当前视角时携带目标视点标识。 */
  it('视点存当前视角带上它自己的 id', () => {
    const wrapper = mountInspector({ kind: 'cameras', id: 'c2' })

    wrapper.findComponent(CameraInspector).vm.$emit('captureCurrent')

    expect(wrapper.emitted('captureCamera')?.[0]).toEqual(['c2'])
  })

  /** 验证部件获取当前机位时携带目标部件标识。 */
  it('部件取当前机位带上它自己的 id', () => {
    const wrapper = mountInspector({ kind: 'parts', id: 'pt2' })

    wrapper.findComponent(PartInspector).vm.$emit('captureView')

    expect(wrapper.emitted('capturePartView')?.[0]).toEqual(['pt2'])
  })

  /** 验证独立视角编辑事件携带当前部件标识并独立转发。 */
  it('独立视角编辑事件携带当前部件 id，和远距取景分别转发', async () => {
    const wrapper = mountInspector({ kind: 'parts', id: 'pt2' })

    await wrapper.get('[data-test="part-detail-edit-view"]').trigger('click')

    expect(wrapper.emitted('editPartDetailView')?.[0]).toEqual(['pt2'])
    expect(wrapper.emitted('capturePartView')).toBeUndefined()
  })

  /** 验证部件检查器接收完整部件列表。 */
  it('部件检查器拿得到全部部件，从属一节才列得出候选', () => {
    const wrapper = mountInspector({ kind: 'parts', id: 'pt1' })

    expect(wrapper.findComponent(PartInspector).props('parts')).toEqual(
      CONFIG.parts,
    )
  })

  /** 验证跳转选中其他部件事件原样上抛。 */
  it('从检查器里跳到另一个部件原样上抛', () => {
    const wrapper = mountInspector({ kind: 'parts', id: 'pt1' })

    wrapper.findComponent(PartInspector).vm.$emit('selectPart', 'pt2')

    expect(wrapper.emitted('selectPart')).toEqual([['pt2']])
  })

  /** 验证漫游预览与停止事件分别上抛。 */
  it('漫游的预览与停止各自上抛', () => {
    const wrapper = mountInspector({ kind: 'roam' })
    const roam = wrapper.findComponent(RoamTourInspector)

    roam.vm.$emit('preview')
    roam.vm.$emit('stopPreview')

    expect(wrapper.emitted('previewRoam')).toHaveLength(1)
    expect(wrapper.emitted('stopRoamPreview')).toHaveLength(1)
  })

  /** 验证箭头检查器可转发手柄模式切换事件。 */
  it('箭头能改视口手柄的模式', () => {
    const wrapper = mountInspector({ kind: 'arrows', id: 'ar1' })

    wrapper.findComponent(ArrowInspector).vm.$emit('update:gizmoMode', 'rotate')

    expect(wrapper.emitted('update:gizmoMode')?.[0]).toEqual(['rotate'])
  })
})

/** 验证部件染色绑定状态的槽位匹配逻辑。 */
describe('部件染色的「有没有挑点位」', () => {
  const TINTED = normalizeTwinConfig({
    parts: [
      { id: 'plain', name: '外壳' },
      { id: 'first', name: '泵体', tint: { mode: 'stops' } },
      { id: 'second', name: '风机', tint: { mode: 'stops' } },
    ],
  })

  /**
   * 挂载带指定绑定槽键的染色测试检查器。
   * @param id 目标部件标识
   * @param fieldKeys 模拟绑定的槽键列表
   */
  function mountWith(id: string, fieldKeys: readonly string[]) {
    return mount(TwinInspector, {
      props: {
        config: TINTED,
        selection: { kind: 'parts', id },
        modelNodes: [],
        picking: false,
        roamPreviewing: false,
        gizmoMode: 'translate' as const,
        frameOrigin: ORIGIN,
        bindings: fieldKeys.map((fieldKey) => ({
          id: fieldKey,
          nodeId: 'n1',
          fieldKey,
          sourceKind: 'opcua' as const,
          nodeKey: null,
          staticValueJson: null,
          computeJson: null,
          transformJson: null,
          detailJson: null,
          createdAt: '',
          updatedAt: '',
        })),
      },
    })
  }

  /** 验证命中当前部件染色槽位时标记为已绑定。 */
  it('绑了它那一行就算挑过了', () => {
    const wrapper = mountWith('first', ['partValues[0].value'])

    expect(wrapper.findComponent(PartInspector).props('tintBound')).toBe(true)
  })

  /** 验证染色槽位序号按已配置染色部件顺序计算。 */
  it('行号按配了染色的部件数，不按它在 parts 里的下标', () => {
    const wrapper = mountWith('second', ['partValues[1].value'])

    expect(wrapper.findComponent(PartInspector).props('tintBound')).toBe(true)
  })

  /** 验证绑定其他部件槽位时当前部件不标记为已绑定。 */
  it('绑的是别的部件那一行时不算', () => {
    const wrapper = mountWith('second', ['partValues[0].value'])

    expect(wrapper.findComponent(PartInspector).props('tintBound')).toBe(false)
  })

  /** 验证未配置染色的部件始终视为未绑定状态。 */
  it('没配染色的部件恒不算，免得摆一条永远消不掉的提醒', () => {
    const wrapper = mountWith('plain', ['partValues[0].value'])

    expect(wrapper.findComponent(PartInspector).props('tintBound')).toBe(false)
  })
})

/** 验证部件状态效果绑定检测与预设写回契约。 */
describe('状态效果独立绑定与写回', () => {
  const EFFECTS = normalizeTwinConfig({
    parts: [
      { id: 'plain', name: '外壳' },
      { id: 'tinted', name: '温度染色', tint: { mode: 'stops' } },
      { id: 'paused', name: '暂停效果', effect: { enabled: false } },
      {
        id: 'always',
        name: '始终显示',
        tint: { mode: 'stops' },
        effect: { mode: 'always' },
      },
      { id: 'point', name: '开关控制', effect: { threshold: 0 } },
    ],
  })

  /**
   * 挂载带指定绑定槽键的效果测试检查器。
   * @param id 目标部件标识
   * @param fieldKeys 模拟绑定的槽键列表
   */
  function mountWith(id: string, fieldKeys: readonly string[]) {
    return mount(TwinInspector, {
      props: {
        config: EFFECTS,
        selection: { kind: 'parts', id },
        modelNodes: [],
        picking: false,
        roamPreviewing: false,
        gizmoMode: 'translate',
        frameOrigin: ORIGIN,
        bindings: fieldKeys.map((fieldKey) => ({
          id: fieldKey,
          nodeId: 'n1',
          fieldKey,
          sourceKind: 'opcua' as const,
          nodeKey: null,
          staticValueJson: null,
          computeJson: null,
          transformJson: null,
          detailJson: null,
          createdAt: '',
          updatedAt: '',
        })),
      },
    })
  }

  /** 验证效果槽位跳过未配置部件并保留暂停与始终触发占位。 */
  it('效果行跳过未配置部件，暂停和始终触发仍占原行', () => {
    const paused = mountWith('paused', ['partEffectValues[0].value'])
    const always = mountWith('always', ['partEffectValues[1].value'])
    const point = mountWith('point', ['partEffectValues[2].value'])

    expect(paused.findComponent(PartInspector).props('effectBound')).toBe(true)
    expect(always.findComponent(PartInspector).props('effectBound')).toBe(true)
    expect(point.findComponent(PartInspector).props('effectBound')).toBe(true)
    expect(point.text()).not.toContain('尚未绑定状态点位')
  })

  /** 验证染色槽位或其他部件效果槽位不视为当前部件效果绑定。 */
  it('染色槽和其他部件的效果槽不能当作当前部件的绑定', () => {
    const wrapper = mountWith('point', [
      'partValues[2].value',
      'partEffectValues[1].value',
    ])

    expect(wrapper.findComponent(PartInspector).props('effectBound')).toBe(
      false,
    )
    expect(wrapper.text()).toContain('尚未绑定状态点位')
  })

  /** 验证未配置效果规则的部件不视为已绑定。 */
  it('没有效果规则时不认为已绑定', () => {
    const wrapper = mountWith('plain', ['partEffectValues[0].value'])

    expect(wrapper.findComponent(PartInspector).props('effectBound')).toBe(
      false,
    )
  })

  /** 验证同一部件可独立识别染色与效果绑定状态。 */
  it('状态染色和状态效果可分别检测同一部件的绑定', () => {
    const wrapper = mountWith('always', [
      'partValues[1].value',
      'partEffectValues[1].value',
    ])

    expect(wrapper.findComponent(PartInspector).props()).toMatchObject({
      tintBound: true,
      effectBound: true,
    })
  })

  /** 验证选择预设按钮仅更新当前部件效果并保留染色与其他部件。 */
  it('从真实预设按钮写回当前部件效果，其余部件和染色原样保留', async () => {
    const wrapper = mountWith('always', ['partEffectValues[1].value'])
    const preset = wrapper
      .findAll('button')
      .find((button) => button.text() === '故障闪烁')
    if (!preset) throw new Error('没有故障预设')

    await preset.trigger('click')

    const parts = lastPatch(wrapper).parts
    expect(parts).toHaveLength(5)
    expect(parts?.find((part) => part.id === 'always')).toMatchObject({
      effect: { mode: 'always', pattern: 'blink', color: '--state-danger' },
      tint: EFFECTS.parts.find((part) => part.id === 'always')?.tint,
    })
    expect(parts?.filter((part) => part.id !== 'always')).toEqual(
      EFFECTS.parts.filter((part) => part.id !== 'always'),
    )
  })
})
