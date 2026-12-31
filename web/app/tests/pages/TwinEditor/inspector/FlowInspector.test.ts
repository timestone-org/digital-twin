/**
 * @fileoverview 验证能量流检查器的能源种类选项、自定义种类保留、路径编辑与反向开关契约。
 */
import type { DtSelectOption } from '@dt/contracts'
import {
  ALWAYS_VISIBLE,
  type TwinAnchor,
  type TwinFlowLink,
} from '@dt/twin-config'
import { DtSelect, DtSwitch } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import AnchorPathField from '@/pages/TwinEditor/components/fields/AnchorPathField.vue'
import FlowInspector from '@/pages/TwinEditor/components/inspector/FlowInspector.vue'

// 测试用锚点列表
const ANCHORS: TwinAnchor[] = ['a1', 'a2'].map((id, index) => ({
  id,
  name: `锚点${index + 1}`,
  position: [0, 0, 0],
  label: '',
  unit: '',
  decimals: null,
  visibility: ALWAYS_VISIBLE,
}))

/**
 * 构造能量流测试配置。
 * @param over 需要覆盖的字段
 */
function flowOf(over: Partial<TwinFlowLink> = {}): TwinFlowLink {
  return {
    id: 'fl1',
    name: '冷冻水',
    kind: 'water',
    pathAnchors: ['a1', 'a2'],
    width: 1,
    reversible: false,
    visibility: ALWAYS_VISIBLE,
    ...over,
  }
}

/**
 * 挂载能量流检查器。
 * @param flow 初始能量流配置
 */
function mountInspector(flow: TwinFlowLink) {
  return mount(FlowInspector, {
    props: { modelValue: flow, anchors: ANCHORS },
  })
}

/** 能量流检查器组件包装器类型。 */
type Wrapper = ReturnType<typeof mountInspector>

/**
 * 读取首次写回的能量流配置。
 * @param wrapper 组件包装器
 */
function written(wrapper: Wrapper): TwinFlowLink {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.[0]) throw new Error('没有写回能量流')
  return events[0][0] as TwinFlowLink
}

/**
 * 查找能源种类下拉组件。
 * @param wrapper 组件包装器
 */
function kindSelect(wrapper: Wrapper) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('ariaLabel') === '能源种类')
  if (!found) throw new Error('未找到能源种类下拉')
  return found
}

/**
 * 读取能源种类下拉的全部选项值。
 * @param wrapper 组件包装器
 */
function kindValues(wrapper: Wrapper): string[] {
  const options: readonly DtSelectOption[] =
    kindSelect(wrapper).props('options')
  return options.map((option) => option.value)
}

/** 验证能源种类下拉选项与写回行为。 */
describe('能源种类', () => {
  /** 验证空字符串对应缺省色选项。 */
  it('空串是一档：不指定就用缺省色', () => {
    const wrapper = mountInspector(flowOf({ kind: '' }))

    expect(kindValues(wrapper)).toContain('')
    expect(wrapper.text()).toContain('缺省色')
  })

  /** 验证内置能源种类均出现在选项列表中。 */
  it('渲染层认得的几种都列出来', () => {
    const values = kindValues(mountInspector(flowOf()))

    expect(values).toContain('water')
    expect(values).toContain('steam')
    expect(values).toContain('electricity')
  })

  /** 验证未知自定义种类会原样保留在选项列表中。 */
  it('认不出的自定义种类原样列出来，不被归成缺省色', () => {
    const wrapper = mountInspector(flowOf({ kind: 'brine' }))

    expect(kindValues(wrapper)).toContain('brine')
    expect(wrapper.text()).toContain('自定义：brine')
  })

  /** 验证切换能源种类仅更新种类字段。 */
  it('改种类只换 kind', async () => {
    const wrapper = mountInspector(flowOf())
    await kindSelect(wrapper).setValue('steam')

    const next = written(wrapper)
    expect(next.kind).toBe('steam')
    expect(next.pathAnchors).toEqual(['a1', 'a2'])
  })
})

/** 验证能量流路径、反向开关与名称编辑契约。 */
describe('路径与反向', () => {
  /** 验证路径更新会写回完整锚点路径且不修改原对象。 */
  it('路径交给 AnchorPathField，写回的是整份 pathAnchors', () => {
    const flow = flowOf()
    const wrapper = mountInspector(flow)
    wrapper
      .findComponent(AnchorPathField)
      .vm.$emit('update:modelValue', ['a2', 'a1'])

    expect(written(wrapper).pathAnchors).toEqual(['a2', 'a1'])
    expect(flow.pathAnchors).toEqual(['a1', 'a2'])
  })

  /** 验证路径点不足两个时展示无法绘制提示。 */
  it('不足两点的提示由路径件给出，检查器里看得见', () => {
    const wrapper = mountInspector(flowOf({ pathAnchors: ['a1'] }))

    expect(wrapper.text()).toContain('无法绘制能量流')
  })

  /** 验证反向流动开关会写回布尔值。 */
  it('反向开关写回布尔', async () => {
    const wrapper = mountInspector(flowOf())
    const toggle = wrapper
      .findAllComponents(DtSwitch)
      .find((item) => item.props('ariaLabel') === '允许负强度反向流动')
    if (!toggle) throw new Error('未找到反向开关')
    await toggle.setValue(true)

    expect(written(wrapper).reversible).toBe(true)
  })

  /** 验证修改名称时不会原地变更原配置对象。 */
  it('改名字不动原对象', async () => {
    const flow = flowOf()
    const wrapper = mountInspector(flow)
    await wrapper.find('input[aria-label="名称"]').setValue('冷却水')

    expect(written(wrapper).name).toBe('冷却水')
    expect(flow.name).toBe('冷冻水')
  })
})
