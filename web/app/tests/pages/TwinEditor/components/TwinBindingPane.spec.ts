/** @fileoverview 验证孪生绑定页的实体行对齐、标识展示、动作转发、未保存提醒与选中收窄行为。 */
import type { BindingPayload } from '@dt/contracts'
import { normalizeTwinConfig } from '@dt/twin-config'
import { DtHelpTip } from '@dt/ui'
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import TwinBindingPane from '@/pages/TwinEditor/components/TwinBindingPane.vue'
import {
  TWIN_SELECT_MODEL,
  type TwinSelection,
} from '@/pages/TwinEditor/scripts/types'

// 默认测试孪生配置
const CONFIG = normalizeTwinConfig({
  anchors: [{ id: 'a1', name: '进口' }],
  panels: [
    {
      id: 'p1',
      name: '泵组',
      fields: [
        { key: 'temp', label: '温度' },
        { key: 'flow', label: '流量' },
      ],
    },
  ],
})

/**
 * 构造指定槽键的测试绑定记录。
 * @param fieldKey 目标绑定槽键
 */
function binding(fieldKey: string): BindingPayload {
  return {
    id: fieldKey,
    nodeId: 'n1',
    fieldKey,
    sourceKind: 'opcua',
    nodeKey: null,
    staticValueJson: null,
    computeJson: null,
    transformJson: null,
    detailJson: null,
    createdAt: '',
    updatedAt: '',
  }
}

/**
 * 挂载绑定面板组件。
 * @param bindings 当前绑定列表
 * @param isDirty 是否存在未保存修改
 * @param selection 当前选中对象
 */
function mountPane(
  bindings: BindingPayload[] = [],
  isDirty = false,
  selection: TwinSelection = TWIN_SELECT_MODEL,
) {
  return mount(TwinBindingPane, {
    props: { config: CONFIG, bindings, isDirty, selection },
  })
}

/** 验证绑定行与实体配置保持一致且不支持手工增删。 */
describe('行跟着实体走', () => {
  /** 验证无绑定记录时仍为每个实体展示对应行。 */
  it('一条绑定都没有也把每个实体摆成一行', () => {
    const wrapper = mountPane()

    expect(wrapper.text()).toContain('进口')
    expect(wrapper.text()).toContain('泵组 · 温度')
    expect(wrapper.text()).toContain('泵组 · 流量')
  })

  /** 验证每行展示与信息牌字段列表一致的实体标识。 */
  it('每一行标着与信息牌字段列表一致的 id', () => {
    const wrapper = mountPane()
    const details = wrapper
      .findAllComponents(DtHelpTip)
      .map((item) => String(item.props('text')))

    expect(details).toContain('实体标识：p1::temp')
    expect(details).toContain('实体标识：p1::flow')
  })

  /** 验证界面不提供手工新增或删除绑定行入口。 */
  it('不摆「新增一行」，也不摆正常行的删除键', () => {
    const wrapper = mountPane([binding('panelValues[0].value')])
    const buttons = wrapper.findAll('button')

    expect(buttons.some((item) => item.text().includes('新增一行'))).toBe(false)
    expect(
      buttons.some((item) => item.attributes('aria-label') === '删除数据行'),
    ).toBe(false)
  })
})

/** 验证绑定行操作按钮正确向上转发对应槽键。 */
describe('转发', () => {
  /** 验证点击绑定按钮时抛出对应行槽键。 */
  it('点「绑定」抛出这一行的槽键', async () => {
    const wrapper = mountPane()
    const bind = wrapper
      .findAll('button')
      .find((item) => item.text().includes('绑定'))

    await bind?.trigger('click')

    expect(wrapper.emitted('bind')?.[0]).toEqual(['anchorValues[0].value'])
  })

  /** 验证点击选择点位按钮时抛出对应行槽键。 */
  it('点「挑点位」抛出这一行的槽键', async () => {
    const wrapper = mountPane([binding('anchorValues[0].value')])
    const pick = wrapper
      .findAll('button')
      .find((item) => item.text().includes('选择点位'))

    await pick?.trigger('click')

    expect(wrapper.emitted('pick')?.[0]).toEqual(['anchorValues[0].value'])
  })
})

/** 验证存在未保存修改时的实时数据生效提示。 */
describe('没保存的提醒', () => {
  /** 验证有未保存修改时提示需保存后生效。 */
  it('有未保存改动时说明推送要等保存', () => {
    expect(mountPane([], true).text()).toContain(
      '保存场景后，新配置的点位绑定开始接收实时数据',
    )
  })

  /** 验证无未保存修改时不展示保存提示。 */
  it('干净时不摆这条提醒', () => {
    expect(mountPane([], false).text()).not.toContain(
      '保存场景后，新配置的点位绑定开始接收实时数据',
    )
  })
})

/** 验证绑定列表按当前选中对象收窄展示及空态回退行为。 */
describe('只看选中的那一个', () => {
  /** 验证选中信息牌时仅展示该牌字段。 */
  it('⚠ 选中一张信息牌，只摆这张牌的字段，别的实体一个都不摆', () => {
    const wrapper = mountPane([], false, { kind: 'panels', id: 'p1' })

    expect(wrapper.text()).toContain('泵组 · 温度')
    expect(wrapper.text()).toContain('泵组 · 流量')
    expect(wrapper.text()).not.toContain('进口')
  })

  /** 验证收窄展示时明确提示当前筛选范围。 */
  it('⚠ 收窄了要说出来，否则一个短短的绑定页看着像别的绑定丢了', () => {
    const wrapper = mountPane([], false, { kind: 'panels', id: 'p1' })

    expect(wrapper.text()).toContain('仅显示选中的信息牌')
  })

  /** 验证点击显示全部后恢复展示所有绑定行。 */
  it('点「显示全部」切回整段孪生', async () => {
    const wrapper = mountPane([], false, { kind: 'panels', id: 'p1' })
    const all = wrapper
      .findAll('button')
      .find((item) => item.text().includes('显示全部'))

    await all?.trigger('click')

    expect(wrapper.text()).toContain('进口')
  })

  /** 验证切换选中对象后重新复位为收窄视图。 */
  it('⚠ 换选中要复位回收窄：收窄才是默认，不是一次性的', async () => {
    const wrapper = mountPane([], false, { kind: 'panels', id: 'p1' })
    await wrapper
      .findAll('button')
      .find((item) => item.text().includes('显示全部'))
      ?.trigger('click')

    await wrapper.setProps({ selection: { kind: 'anchors', id: 'a1' } })

    expect(wrapper.text()).toContain('进口')
    expect(wrapper.text()).not.toContain('泵组 · 温度')
  })

  /** 验证选中不可绑定对象时回退展示全部绑定行。 */
  it('⚠ 选中不取数的东西时退回全部，不是空白一片', () => {
    const wrapper = mountPane([], false, { kind: 'cameras', id: 'whatever' })

    expect(wrapper.text()).toContain('进口')
    expect(wrapper.text()).toContain('泵组 · 温度')
    expect(wrapper.text()).not.toContain('只看选中的')
  })

  /** 验证选中未配置染色的部件时提示暂无可绑定字段。 */
  it('选中没配染色的部件时说它没有可绑的数据', () => {
    const wrapper = mount(TwinBindingPane, {
      props: {
        config: normalizeTwinConfig({ parts: [{ id: 'plain', name: '外壳' }] }),
        bindings: [],
        isDirty: false,
        selection: { kind: 'parts', id: 'plain' },
      },
    })

    expect(wrapper.text()).toContain('暂无可绑定字段')
  })

  /** 验证选中无字段信息牌时提示暂无可绑定字段。 */
  it('选中的信息牌一个字段都没有时，老实说它没有可绑的数据', () => {
    const wrapper = mount(TwinBindingPane, {
      props: {
        config: normalizeTwinConfig({
          panels: [{ id: 'p9', name: '空牌', fields: [] }],
        }),
        bindings: [],
        isDirty: false,
        selection: { kind: 'panels', id: 'p9' },
      },
    })

    expect(wrapper.text()).toContain('暂无可绑定字段')
  })
})
