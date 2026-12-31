/**
 * @fileoverview 2D 孪生绑定面板契约测试，覆盖实体绑定行映射、事件透传、未保存提示与选中过滤。
 */
import type { BindingPayload } from '@dt/contracts'
import { normalizeTwin2dConfig } from '@dt/twin2d'
import { DtHelpTip } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import BindingPanel from '@/components/binding/BindingPanel.vue'
import Twin2dBindingPane from '@/pages/Twin2dEditor/components/Twin2dBindingPane.vue'
import { TWIN_2D_SELECT_CANVAS } from '@/pages/Twin2dEditor/scripts/types'
import type { Twin2dSelection } from '@/pages/Twin2dEditor/scripts/types'

// 包含有槽位节点、无槽位节点、连线与标注的测试配置
const CONFIG = normalizeTwin2dConfig({
  nodes: [
    { id: 'n1', styleId: 'water-tank', x: 100, y: 100, label: '一号水箱' },
    { id: 'n2', styleId: 'heat-exchanger', x: 300, y: 100 },
  ],
  edges: [
    {
      id: 'e1',
      styleId: 'water',
      from: { nodeId: 'n1', portId: '' },
      to: { nodeId: 'n2', portId: '' },
    },
  ],
  marks: [{ id: 'm1', kind: 'text', x: 0, y: 0, text: '注' }],
})

/**
 * 构造指定字段键的测试绑定记录。
 * @param fieldKey 绑定字段键
 */
function binding(fieldKey: string): BindingPayload {
  return {
    id: fieldKey,
    nodeId: 'host',
    fieldKey,
    sourceKind: 'opcua',
    nodeKey: null,
    staticValueJson: null,
    computeJson: null,
    transformJson: null,
    detailJson: null,
    createdAt: '2026-08-20T00:00:00Z',
    updatedAt: '2026-08-20T00:00:00Z',
  }
}

/**
 * 挂载绑定面板组件。
 * @param selection 当前画布选中对象
 * @param bindings 现有绑定列表
 * @param isDirty 文档是否有未保存改动
 */
function mountPane(
  selection: Twin2dSelection = TWIN_2D_SELECT_CANVAS,
  bindings: BindingPayload[] = [],
  isDirty = false,
) {
  return mount(Twin2dBindingPane, {
    props: { config: CONFIG, bindings, isDirty, selection },
  })
}

/**
 * 按包含的文案查找面板内的按钮。
 * @param wrapper 已挂载的组件包装器
 * @param text 按钮文案关键字
 */
function buttonOf(wrapper: ReturnType<typeof mountPane>, text: string) {
  return wrapper.findAll('button').find((item) => item.text().includes(text))
}

/** 验证绑定行与画布实体一一对应且不允许手工增删正常行。 */
describe('行跟着实体走', () => {
  /** 验证无绑定记录时仍按实体生成对应数据行。 */
  it('一条绑定都没有也把每个实体摆成一行', () => {
    const text = mountPane().text()

    expect(text).toContain('一号水箱 · 当前温度')
    expect(text).toContain('一号水箱 · 液位')
    expect(text).toContain('一号水箱 → n2')
  })

  /** 验证每一行展示与大纲一致的实体标识。 */
  it('每一行标着与大纲一致的 id', () => {
    const wrapper = mountPane()
    const details = wrapper
      .findAllComponents(DtHelpTip)
      .map((item) => String(item.props('text')))

    expect(details).toContain('实体标识：n1')
    expect(details).toContain('实体标识：e1')
  })

  /** 验证不提供手工新增行及正常行删除按钮。 */
  it('不摆「新增一行」，也不摆正常行的删除键', () => {
    const wrapper = mountPane(TWIN_2D_SELECT_CANVAS, [
      binding('nodeValues[0].value'),
    ])

    expect(buttonOf(wrapper, '新增一行')).toBeUndefined()
    expect(
      wrapper
        .findAll('button')
        .some((item) => item.attributes('aria-label') === '删除数据行'),
    ).toBe(false)
  })

  /** 验证无对应实体的孤立绑定行仍可展示并允许删除。 */
  it('喂不到任何实体的那一行摆出来并且能删', async () => {
    const wrapper = mountPane(TWIN_2D_SELECT_CANVAS, [
      binding('nodeValues[2].value'),
    ])
    const remove = wrapper
      .findAll('button')
      .find((item) => item.attributes('aria-label') === '删除数据行')

    await remove?.trigger('click')

    expect(wrapper.text()).toContain('没有对应实体')
    expect(wrapper.emitted('removeRow')?.[0]).toEqual(['nodeValues', 2])
  })
})

/** 验证绑定面板内部操作事件原样向上抛出。 */
describe('转发', () => {
  /** 验证点击绑定按钮时抛出对应字段键。 */
  it('点「绑定」抛出这一行的槽键', async () => {
    const wrapper = mountPane()

    await buttonOf(wrapper, '绑定')?.trigger('click')

    expect(wrapper.emitted('bind')?.[0]).toEqual(['nodeValues[0].value'])
  })

  /** 验证点击选择点位按钮时抛出对应字段键。 */
  it('点「挑点位」抛出这一行的槽键', async () => {
    const wrapper = mountPane(TWIN_2D_SELECT_CANVAS, [
      binding('nodeValues[0].value'),
    ])

    await buttonOf(wrapper, '选择点位')?.trigger('click')

    expect(wrapper.emitted('pick')?.[0]).toEqual(['nodeValues[0].value'])
  })

  /** 验证点击解除绑定按钮时抛出对应字段键。 */
  it('点解绑抛出这一行的槽键', async () => {
    const wrapper = mountPane(TWIN_2D_SELECT_CANVAS, [
      binding('nodeValues[0].value'),
    ])
    const drop = wrapper
      .findAll('button')
      .find((item) => item.attributes('aria-label') === '解除绑定')

    await drop?.trigger('click')

    expect(wrapper.emitted('drop')?.[0]).toEqual(['nodeValues[0].value'])
  })

  /** 验证子面板写回绑定记录时原样上抛。 */
  it('面板写回一条绑定就原样上抛', () => {
    const wrapper = mountPane()
    const written = binding('nodeValues[0].value')

    wrapper.findComponent(BindingPanel).vm.$emit('write', written)

    expect(wrapper.emitted('write')?.[0]).toEqual([written])
  })
})

/** 验证文档存在未保存改动时的提示显示。 */
describe('没保存的提醒', () => {
  /** 验证有未保存改动时展示保存后生效提示。 */
  it('有未保存改动时说明推送要等保存', () => {
    expect(mountPane(TWIN_2D_SELECT_CANVAS, [], true).text()).toContain(
      '保存后生效',
    )
  })

  /** 验证文档干净时不展示未保存提示。 */
  it('干净时不摆这条提醒', () => {
    expect(mountPane().text()).not.toContain('保存后生效')
  })
})

/** 验证选中单个节点或连线时默认过滤至该实体绑定项。 */
describe('只看选中的那一个', () => {
  /** 验证选中节点时仅显示该节点的读数与状态绑定行。 */
  it('选中一个节点，只摆这个节点的读数行与状态行', () => {
    const text = mountPane({ kind: 'nodes', id: 'n1' }).text()

    expect(text).toContain('一号水箱 · 当前温度')
    expect(text).toContain('节点状态')
    expect(text).not.toContain('连线读数')
  })

  /** 验证选中连线时仅显示连线绑定区域。 */
  it('选中一条连线，只摆连线那一段', () => {
    const text = mountPane({ kind: 'edges', id: 'e1' }).text()

    expect(text).toContain('一号水箱 → n2')
    expect(text).not.toContain('节点读数')
  })

  /** 验证处于过滤态时明确提示当前仅展示选中实体。 */
  it('收窄了要说出来，否则一个短短的绑定页看着像别的绑定丢了', () => {
    expect(mountPane({ kind: 'nodes', id: 'n1' }).text()).toContain(
      '只看选中的节点',
    )
  })

  /** 验证点击显示全部后恢复展示整张图绑定行。 */
  it('点「显示全部」切回整张图', async () => {
    const wrapper = mountPane({ kind: 'nodes', id: 'n1' })

    await buttonOf(wrapper, '显示全部')?.trigger('click')

    expect(wrapper.text()).toContain('一号水箱 → n2')
  })

  /** 验证切换选中实体后重新恢复默认过滤态。 */
  it('换选中要复位回收窄：收窄才是默认，不是一次性的', async () => {
    const wrapper = mountPane({ kind: 'nodes', id: 'n1' })
    await buttonOf(wrapper, '显示全部')?.trigger('click')

    await wrapper.setProps({ selection: { kind: 'edges', id: 'e1' } })

    expect(wrapper.text()).toContain('一号水箱 → n2')
    expect(wrapper.text()).not.toContain('节点读数')
  })

  /** 验证选中标注时回退展示全部绑定项。 */
  it('选中标注这类不取数的东西时退回全部，不是空白一片', () => {
    const text = mountPane({ kind: 'marks', id: 'm1' }).text()

    expect(text).toContain('一号水箱 · 当前温度')
    expect(text).toContain('一号水箱 → n2')
    expect(text).not.toContain('只看选中的')
  })

  /** 验证选中画布时展示整张图绑定项且不提示过滤。 */
  it('选中画布时摆的是整张图的绑定', () => {
    expect(mountPane().text()).not.toContain('只看选中的')
  })

  /** 验证选中已不存在的节点时展示暂无可绑定字段提示。 */
  it('选中一个已经不在图上的节点时说它没有可绑的数据', () => {
    expect(mountPane({ kind: 'nodes', id: 'gone' }).text()).toContain(
      '暂无可绑定字段',
    )
  })
})

/** 验证选中无读数槽节点时的引导文案显示。 */
describe('选中的节点没有读数行', () => {
  /** 验证无读数槽节点提示如何启用传感器读数行。 */
  it('说清怎么让读数行出来', () => {
    const wrapper = mountPane({ kind: 'nodes', id: 'n2' })

    expect(wrapper.get('[data-test="binding-no-readings"]').text()).toContain(
      '传感器',
    )
  })

  /** 验证存在读数槽的节点不显示该引导提示。 */
  it('有读数行的节点不出这句', () => {
    const wrapper = mountPane({ kind: 'nodes', id: 'n1' })

    expect(wrapper.find('[data-test="binding-no-readings"]').exists()).toBe(
      false,
    )
  })
})
