/**
 * @fileoverview 连线样式检查器契约测试，覆盖预置覆盖提示、字段读写、流动动画、端点标记与标签设置。
 */
import { TWIN_2D_EDGE_PRESETS, normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dConfig, Twin2dEdgeStyle } from '@dt/twin2d'
import { DtCheckbox, DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { Component } from 'vue'

import EdgeMarkerField from '@/pages/Twin2dEditor/components/fields/EdgeMarkerField.vue'
import EdgeStyleInspector from '@/pages/Twin2dEditor/components/inspector/EdgeStyleInspector.vue'
import { twin2dEdgeStyleOf } from '@/pages/Twin2dEditor/scripts/styleOps'

/** 夹具坏了要当场炸。 */
function throwMissing(): never {
  throw new Error('预置连线样式库是空的')
}

const PRESET_ID = (TWIN_2D_EDGE_PRESETS[0] ?? throwMissing()).id // 预置连线样式标识

// 自建样式及引用它的两条连线夹具
const OWN: Twin2dConfig = normalizeTwin2dConfig({
  edgeStyles: [{ id: 'wire', name: '我的线', cornerRadius: 4 }],
  nodes: [{ id: 'n1' }, { id: 'n2' }],
  edges: [
    { id: 'e1', styleId: 'wire', from: { nodeId: 'n1' }, to: { nodeId: 'n2' } },
    { id: 'e2', styleId: 'wire', from: { nodeId: 'n2' }, to: { nodeId: 'n1' } },
  ],
})

// 包含同 id 预置覆盖的配置夹具
const OVERRIDE: Twin2dConfig = normalizeTwin2dConfig({
  edgeStyles: [{ id: PRESET_ID, name: '改过的' }],
})

// 不含覆盖的默认配置夹具
const CLEAN: Twin2dConfig = normalizeTwin2dConfig({})

/**
 * 挂一份检查器。
 * @param config 整份配置
 * @param id 正在编辑的样式 id
 */
function mountInspector(config: Twin2dConfig, id: string) {
  const style = twin2dEdgeStyleOf(config, id)
  if (style === null) throw new Error(`${id} 解析不出连线样式`)
  return mount(EdgeStyleInspector, { props: { config, edgeStyle: style } })
}

/** 检查器挂载包装类型。 */
type Wrapper = ReturnType<typeof mountInspector>

/**
 * 最后一次写出去的样式。
 * @param wrapper 挂好的检查器
 * @param event 一次性还是合并
 */
function styleAfter(
  wrapper: Wrapper,
  event: 'change' | 'merge' = 'merge',
): Twin2dEdgeStyle {
  const last = wrapper.emitted(event)?.at(-1)?.[0] as Twin2dConfig | undefined
  const style = last?.edgeStyles.at(-1)
  if (style === undefined) throw new Error('没有写出任何样式')
  return style
}

/**
 * 按 data-test 查找指定控件实例。
 * @param wrapper 挂好的检查器
 * @param what 目标组件类型
 * @param test 目标控件的 data-test
 */
function cell(wrapper: Wrapper, what: Component, test: string) {
  const found = wrapper
    .findAllComponents(what)
    .find((item) => item.attributes('data-test') === test)
  if (found === undefined) throw new Error(`没有 ${test} 这一格`)
  return found
}

/**
 * 向数字框填入文本并提交变更。
 * @param wrapper 挂好的检查器
 * @param test 目标输入框的 data-test
 * @param text 输入文本
 */
async function typeNumber(
  wrapper: Wrapper,
  test: string,
  text: string,
): Promise<void> {
  const input = wrapper.find(`[data-test="${test}"]`)
  await input.setValue(text)
  await input.trigger('change')
}

/** 验证样式来源提示、引用计数与恢复内置行为。 */
describe('来路', () => {
  /** 验证预置样式显示覆盖提示且不显示恢复按钮。 */
  it('预置那一档把「改一项就是落一份覆盖」说在面上', () => {
    const wrapper = mountInspector(CLEAN, PRESET_ID)

    expect(wrapper.find('[data-test="edge-style-builtin"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="edge-style-restore"]').exists()).toBe(
      false,
    )
  })

  /** 验证自建样式不显示覆盖提示与恢复按钮。 */
  it('自建那一档既不提示覆盖也不给恢复', () => {
    const wrapper = mountInspector(OWN, 'wire')

    expect(wrapper.find('[data-test="edge-style-builtin"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="edge-style-restore"]').exists()).toBe(
      false,
    )
  })

  /** 验证展示引用当前样式的连线数量。 */
  it('数得出有几条线在用', () => {
    const wrapper = mountInspector(OWN, 'wire')

    expect(wrapper.find('[data-test="edge-style-id"]').text()).toContain(
      '2 条线在用',
    )
  })

  /** 验证恢复内置会移除样式覆盖记录。 */
  it('恢复内置删的是那条覆盖，样式表里不再有那个 id', async () => {
    const wrapper = mountInspector(OVERRIDE, PRESET_ID)

    await wrapper.find('[data-test="edge-style-restore"]').trigger('click')

    const next = wrapper.emitted('change')?.at(-1)?.[0] as Twin2dConfig
    expect(next.edgeStyles.map((style) => style.id)).not.toContain(PRESET_ID)
  })
})

/** 验证基础字段的读写与撤销事件分发。 */
describe('几格直读直写', () => {
  /** 验证修改样式名通过合并事件提交并携带样式标识。 */
  it('改名走合并撤销，合并键带着样式 id', async () => {
    const wrapper = mountInspector(OWN, 'wire')

    await wrapper.find('input[data-test="edge-style-name"]').setValue('冷水管')

    expect(wrapper.emitted('merge')?.at(-1)?.[1]).toBe('edge-style:wire:name')
    expect(styleAfter(wrapper).name).toBe('冷水管')
  })

  /** 验证切换走线模式提交单步变更。 */
  it('换走线档落一步撤销', async () => {
    const wrapper = mountInspector(OWN, 'wire')

    cell(wrapper, DtSelect, 'edge-style-route').vm.$emit(
      'update:modelValue',
      'bezier',
    )
    await wrapper.vm.$nextTick()

    expect(styleAfter(wrapper, 'change').route).toBe('bezier')
  })

  /** 验证忽略无效走线模式值。 */
  it('认不出的走线档一步不写', async () => {
    const wrapper = mountInspector(OWN, 'wire')

    cell(wrapper, DtSelect, 'edge-style-route').vm.$emit(
      'update:modelValue',
      '斜着走',
    )
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证拐角半径未变化时不触发变更事件。 */
  it('拐角半径写回同一个数时不记帧', async () => {
    const wrapper = mountInspector(OWN, 'wire')

    await typeNumber(wrapper, 'edge-style-corner', '4')

    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证拐角半径变化时提交单步变更。 */
  it('拐角半径换一个数就落一帧', async () => {
    const wrapper = mountInspector(OWN, 'wire')

    await typeNumber(wrapper, 'edge-style-corner', '9')

    expect(styleAfter(wrapper, 'change').cornerRadius).toBe(9)
  })
})

/** 验证流动动画与非活跃状态配置。 */
describe('流动与非活跃', () => {
  /** 验证启用流动动画更新对应字段。 */
  it('开流动动画', async () => {
    const wrapper = mountInspector(OWN, 'wire')

    cell(wrapper, DtCheckbox, 'edge-style-flow-on').vm.$emit(
      'update:modelValue',
      true,
    )
    await wrapper.vm.$nextTick()

    expect(styleAfter(wrapper).flow.enabled).toBe(true)
  })

  /** 验证虚线节奏解析并过滤无效片段。 */
  it('虚线节奏逐键解析，认不出的那一段丢掉', async () => {
    const wrapper = mountInspector(OWN, 'wire')

    await wrapper
      .find('input[data-test="edge-style-flow-dash"]')
      .setValue('6, 4 abc 2')

    expect(styleAfter(wrapper).flow.dash).toEqual([6, 4, 2])
  })

  /** 验证开启非活跃时拉直成实线。 */
  it('非活跃拉直成实线', async () => {
    const wrapper = mountInspector(OWN, 'wire')

    cell(wrapper, DtCheckbox, 'edge-style-inactive-dash').vm.$emit(
      'update:modelValue',
      true,
    )
    await wrapper.vm.$nextTick()

    expect(styleAfter(wrapper).inactive.dashOff).toBe(true)
  })
})

/** 验证端点标记与标签排版配置。 */
describe('端点标记与标签', () => {
  /** 验证切换起点标记提交单步变更。 */
  it('把起点标记换成箭头', async () => {
    const wrapper = mountInspector(OWN, 'wire')
    const markers = wrapper.findAllComponents(EdgeMarkerField)

    markers[0]?.vm.$emit('update:modelValue', { kind: 'arrow', size: 9 })
    await wrapper.vm.$nextTick()

    expect(styleAfter(wrapper, 'change').startMarker.kind).toBe('arrow')
  })

  /** 验证修改标签字号更新对应配置。 */
  it('改标签字号', async () => {
    const wrapper = mountInspector(OWN, 'wire')

    await wrapper.find('[data-test="edge-style-font-size"]').setValue('15')

    expect(styleAfter(wrapper).label.font.size).toBe(15)
  })

  /** 验证清空字号时移除该键。 */
  it('清空字号是把这个键删掉', async () => {
    const wrapper = mountInspector(OWN, 'wire')

    await typeNumber(wrapper, 'edge-style-font-size', '')

    expect('size' in styleAfter(wrapper).label.font).toBe(false)
  })

  /** 验证开关标签底板在对象与 null 间切换。 */
  it('打开底板给一份带缺省的，再关掉是 null', async () => {
    const wrapper = mountInspector(OWN, 'wire')
    const box = cell(wrapper, DtCheckbox, 'edge-style-label-box')

    box.vm.$emit('update:modelValue', true)
    await wrapper.vm.$nextTick()
    expect(styleAfter(wrapper).label.box).not.toBeNull()

    box.vm.$emit('update:modelValue', false)
    await wrapper.vm.$nextTick()
    expect(styleAfter(wrapper).label.box).toBeNull()
  })

  /** 验证根节点失焦触发合并段结束事件。 */
  it('根节点失焦就断段', async () => {
    const wrapper = mountInspector(OWN, 'wire')

    await wrapper.find('[data-test="edge-style-inspector"]').trigger('focusout')

    expect(wrapper.emitted('endMerge')).toHaveLength(1)
  })
})
