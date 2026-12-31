/** @fileoverview 验证多选面板的统计展示、对齐分布、显隐尺寸操作及同异类型表单切换。 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'

import MultiSelectPanel from '@/pages/DashboardEditor/components/MultiSelectPanel.vue'

const BatchFormStub = defineComponent({
  name: 'BatchConfigForm',
  emits: ['config', 'preset'],
  template: '<div data-test="batch-form" />',
})

// 演示模块清单
const DEMO: ModuleManifest = {
  type: 'demo',
  displayName: '演示模块',
  category: '演示',
  defaultSize: { width: 100, height: 80 },
  configSchema: [],
  bindings: [],
  component: () => Promise.resolve({ default: {} }),
}

/**
 * 构造测试用节点载荷。
 * @param index 节点序号
 * @param moduleType 节点模块类型
 */
function fakeNode(index: number, moduleType = 'demo'): DashboardNodePayload {
  return {
    id: `n${index + 1}`,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType,
    x: 0,
    y: 0,
    w: 100,
    h: 80,
    zIndex: index,
    isVisible: true,
    configJson: {},
    createdAt: '',
    updatedAt: '',
    bindings: [],
  }
}

/**
 * 挂载多选面板测试组件。
 * @param over 需要覆盖的测试属性
 */
function mountPanel(
  over: Partial<{
    count: number
    nodes: DashboardNodePayload[]
    alignReady: boolean
    distributeReady: boolean
  }> = {},
) {
  const nodes =
    over.nodes ??
    Array.from({ length: over.count ?? 3 }, (_none, index) => fakeNode(index))
  return mount(MultiSelectPanel, {
    props: {
      selectedNodes: nodes,
      primary: nodes[nodes.length - 1] ?? null,
      getManifest: (type: string) => (type === 'demo' ? DEMO : undefined),
      alignReady: over.alignReady ?? true,
      distributeReady: over.distributeReady ?? true,
    },
    global: { stubs: { BatchConfigForm: BatchFormStub } },
  })
}

/** 验证多选面板的数量展示、排布操作与批量状态按钮。 */
describe('多选面板', () => {
  /** 验证面板正确展示已选节点数量。 */
  it('报出已选数量', () => {
    expect(
      mountPanel({ count: 5 }).find('[data-test="multi-count"]').text(),
    ).toContain('5')
  })

  /** 验证六个对齐按钮各自触发对应的对齐事件。 */
  it('六个方向各抛自己的那一档', async () => {
    const wrapper = mountPanel()
    const kinds = ['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom']

    for (const kind of kinds) {
      await wrapper.find(`[data-test="multi-align-${kind}"]`).trigger('click')
    }

    expect(wrapper.emitted('align')?.map(([kind]) => kind)).toEqual(kinds)
  })

  /** 验证两个分布按钮各自触发对应轴向的分布事件。 */
  it('两个轴各抛自己的那一档', async () => {
    const wrapper = mountPanel()

    await wrapper.find('[data-test="multi-distribute-x"]').trigger('click')
    await wrapper.find('[data-test="multi-distribute-y"]').trigger('click')

    expect(wrapper.emitted('distribute')).toEqual([['x'], ['y']])
  })

  /** 验证不可对齐与不可分布时按钮保持渲染但禁用。 */
  it('不同层级时对齐与分布禁用但仍在', async () => {
    const wrapper = mountPanel({ alignReady: false, distributeReady: false })

    expect(
      wrapper.find('[data-test="multi-align-left"]').attributes('disabled'),
    ).toBe('')
    expect(
      wrapper.find('[data-test="multi-distribute-x"]').attributes('disabled'),
    ).toBe('')

    await wrapper.find('[data-test="multi-align-left"]').trigger('click')
    expect(wrapper.emitted('align')).toBeUndefined()
  })

  /** 验证仅分布不可用时不影响对齐按钮状态。 */
  it('分布单独不够数时只禁分布，不连坐对齐', () => {
    const wrapper = mountPanel({ alignReady: true, distributeReady: false })

    expect(
      wrapper.find('[data-test="multi-align-left"]').attributes('disabled'),
    ).toBeUndefined()
    expect(
      wrapper.find('[data-test="multi-distribute-y"]').attributes('disabled'),
    ).toBe('')
  })

  /** 验证点击删除所选按钮抛出批量删除事件。 */
  it('删除所选抛 remove-all', async () => {
    const wrapper = mountPanel()

    await wrapper.find('[data-test="multi-remove"]').trigger('click')

    expect(wrapper.emitted('remove-all')).toHaveLength(1)
  })

  /** 验证全部显示与全部隐藏按钮抛出对应布尔显隐事件。 */
  it('全部显示 / 全部隐藏各抛自己的显隐档', async () => {
    const wrapper = mountPanel()

    await wrapper.find('[data-test="multi-visible-on"]').trigger('click')
    await wrapper.find('[data-test="multi-visible-off"]').trigger('click')

    expect(wrapper.emitted('visible-batch')).toEqual([[true], [false]])
  })

  /** 验证统一尺寸按钮分别抛出等宽、等高与同尺寸事件。 */
  it('统一尺寸三档各抛自己的模式', async () => {
    const wrapper = mountPanel()

    await wrapper.find('[data-test="multi-size-width"]').trigger('click')
    await wrapper.find('[data-test="multi-size-height"]').trigger('click')
    await wrapper.find('[data-test="multi-size-both"]').trigger('click')

    expect(wrapper.emitted('size-batch')).toEqual([
      ['width'],
      ['height'],
      ['both'],
    ])
  })
})

/** 验证按类型统计清单、筛选交互与批量配置表单转发。 */
describe('已选清单与类型', () => {
  /** 验证类型清单按数量汇总并在清单缺失时显示类型原文。 */
  it('按类型报数；清单缺失的类型显示 moduleType 原文', () => {
    const wrapper = mountPanel({
      nodes: [fakeNode(0), fakeNode(1), fakeNode(2, 'gone-type')],
    })

    expect(wrapper.find('[data-test="multi-type-demo"]').text()).toContain(
      '2 × 演示模块',
    )
    expect(wrapper.find('[data-test="multi-type-gone-type"]').text()).toContain(
      '1 × gone-type',
    )
  })

  /** 验证全部节点同类型时显示批量表单且隐藏按类筛选按钮。 */
  it('全同类型出批量表单，不出「只选这一类」', () => {
    const wrapper = mountPanel()

    expect(wrapper.find('[data-test="batch-form"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="multi-select-type-demo"]').exists()).toBe(
      false,
    )
  })

  /** 验证混合类型时隐藏批量表单并支持点击按类筛选节点。 */
  it('混合类型没有批量表单，只有清单与「只选这一类」，点了抛该类的 id 集', async () => {
    const wrapper = mountPanel({
      nodes: [fakeNode(0), fakeNode(1), fakeNode(2, 'other')],
    })

    expect(wrapper.find('[data-test="batch-form"]').exists()).toBe(false)

    await wrapper.find('[data-test="multi-select-type-demo"]').trigger('click')

    expect(wrapper.emitted('select-type')).toEqual([[['n1', 'n2']]])
  })

  /** 验证批量表单触发的配置与预设事件原样向外转发。 */
  it('批量表单的 config 与 preset 原样转出', () => {
    const wrapper = mountPanel()
    const form = wrapper.findComponent(BatchFormStub)

    form.vm.$emit('config', ['title'], '值', true)
    form.vm.$emit('preset', { id: 'p', label: '预', config: {} })

    expect(wrapper.emitted('config')).toEqual([[['title'], '值', true]])
    expect(wrapper.emitted('preset')).toEqual([
      [{ id: 'p', label: '预', config: {} }],
    ])
  })
})
