/** @fileoverview 绑定面板组件契约测试，覆盖空态、槽位渲染、数组增删行、实体行绑定、行名回落、来源切换及筛选折叠。 */
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { BindingPayload, BindingSpec } from '@dt/contracts'
import { DtHelpTip, DtSelect } from '@dt/ui'

import BindingPanel from '@/components/binding/BindingPanel.vue'

vi.mock('@/api/collect', () => ({
  listPoints: () =>
    Promise.resolve({ items: [], page: 1, size: 200, total: 0 }),
  getSource: () => Promise.reject(new Error('未接')),
}))

// 示例标量与数组槽位声明
const SPECS: readonly BindingSpec[] = [
  { key: 'title', label: '标题', dataType: 'string', isRequired: true },
  {
    key: 'rows',
    label: '多行',
    dataType: 'number',
    isArray: true,
    arrayFields: [{ key: 'value', label: '数值', dataType: 'number' }],
  },
]

// 双子槽数组槽位声明示例
const PAIR_SPECS: readonly BindingSpec[] = [
  {
    key: 'rows',
    label: '多行',
    dataType: 'number',
    isArray: true,
    arrayFields: [
      { key: 'value', label: '数值', dataType: 'number' },
      { key: 'unit', label: '单位', dataType: 'string' },
    ],
  },
]

/**
 * 构造一条绑定测试记录。
 * @param over 需要覆盖的绑定字段
 */
function binding(over: Partial<BindingPayload> = {}): BindingPayload {
  return {
    id: 'b1',
    nodeId: 'n1',
    fieldKey: 'title',
    sourceKind: 'static',
    nodeKey: null,
    staticValueJson: null,
    computeJson: null,
    detailJson: null,
    transformJson: null,
    createdAt: '',
    updatedAt: '',
    ...over,
  }
}

/**
 * 构造数组槽指定行的测试绑定记录。
 * @param index 数组行下标
 */
function row(index: number): BindingPayload {
  return binding({ id: `b${index + 2}`, fieldKey: `rows[${index}].value` })
}

/** 空态展示契约。 */
describe('空态', () => {
  /** 验证无槽位声明时展示无需绑定文案。 */
  it('一个槽都没声明时说它不取数，而不是留白', () => {
    const wrapper = mount(BindingPanel, { props: { specs: [], bindings: [] } })

    expect(wrapper.text()).toContain('无需数据绑定')
  })

  /** 验证未筛选时零行数组槽仍展示标题与新增入口。 */
  it('没有筛行时，零行的数组槽照样摆出段头与新增一行', () => {
    const wrapper = mount(BindingPanel, {
      props: { specs: SPECS.slice(1), bindings: [] },
    })

    expect(wrapper.text()).not.toContain('暂无可绑定字段')
    expect(wrapper.text()).toContain('多行')
    expect(
      wrapper
        .findAll('button')
        .some((item) => item.attributes('aria-label') === '新增一行'),
    ).toBe(true)
  })

  /** 验证筛选后无可见行时展示暂无可绑定字段提示。 */
  it('筛行之后一行都不剩时才说暂无可绑定字段', () => {
    const wrapper = mount(BindingPanel, {
      props: {
        specs: SPECS.slice(1),
        bindings: [row(0)],
        visibleRows: { rows: [] },
      },
    })

    expect(wrapper.text()).toContain('暂无可绑定字段')
  })
})

/** 槽位声明渲染与操作契约。 */
describe('槽位由声明摆出', () => {
  /** 验证标量槽展示中文标签并将字段键放入帮助提示。 */
  it('标量槽只显示一个中文名称，稳定键收进按需提示', () => {
    const wrapper = mount(BindingPanel, {
      props: { specs: SPECS.slice(0, 1), bindings: [] },
    })

    expect(wrapper.text()).toContain('标题')
    expect(wrapper.text()).not.toContain('title')
    expect(wrapper.findComponent(DtHelpTip).props()).toMatchObject({
      label: '标题说明',
      text: '字段键：title',
    })
  })

  /** 验证每个槽位独立分组并标识必绑状态。 */
  it('每个槽一段，必绑的标出来', () => {
    const wrapper = mount(BindingPanel, {
      props: { specs: SPECS, bindings: [] },
    })

    expect(wrapper.text()).toContain('标题')
    expect(wrapper.text()).toContain('多行')
    expect(wrapper.text()).toContain('必绑')
  })

  /** 验证数组槽按绑定数据渲染对应行并隐藏内部行键。 */
  it('数组槽按已有绑定的行数摆行，行键是 `槽[行].子槽`', () => {
    const wrapper = mount(BindingPanel, {
      props: { specs: SPECS, bindings: [row(0)] },
    })

    expect(wrapper.text()).not.toContain('rows[0].value')
    expect(
      wrapper
        .findAllComponents(DtHelpTip)
        .some((tip) => tip.props('text') === '字段键：rows[0].value'),
    ).toBe(true)
    expect(wrapper.text()).toContain('第 1 行')
  })

  /** 验证点击未绑定槽位的绑定按钮时抛出槽位键。 */
  it('还没绑的槽给「绑定」按钮，点它抛出槽键', async () => {
    const wrapper = mount(BindingPanel, {
      props: { specs: SPECS, bindings: [] },
    })
    const buttons = wrapper.findAll('button')
    const bind = buttons.find((item) => item.text().includes('绑定'))

    await bind?.trigger('click')

    expect(wrapper.emitted('bind')?.[0]).toEqual(['title'])
  })

  /** 验证已绑定槽位支持触发解除绑定事件。 */
  it('已绑的槽给来源下拉与解绑键', async () => {
    const wrapper = mount(BindingPanel, {
      props: { specs: SPECS, bindings: [binding()] },
    })
    const drop = wrapper
      .findAll('button')
      .find((item) => item.attributes('aria-label') === '解除绑定')

    await drop?.trigger('click')

    expect(wrapper.emitted('drop')?.[0]).toEqual(['title'])
  })
})

/** 数组槽增删行事件契约。 */
describe('数组槽的行', () => {
  /** 验证点击新增一行时抛出对应槽位键。 */
  it('加一行抛 addRow', async () => {
    const wrapper = mount(BindingPanel, {
      props: { specs: SPECS, bindings: [] },
    })
    const add = wrapper
      .findAll('button')
      .find((item) => item.text().includes('新增一行'))

    await add?.trigger('click')

    expect(wrapper.emitted('addRow')?.[0]).toEqual(['rows'])
  })

  /** 验证点击删除行时抛出槽位键与行号。 */
  it('删一行抛 removeRow，带槽键与行号', async () => {
    const wrapper = mount(BindingPanel, {
      props: { specs: SPECS, bindings: [row(0)] },
    })
    const remove = wrapper
      .findAll('button')
      .find((item) => item.attributes('aria-label') === '删除数据行')

    await remove?.trigger('click')

    expect(wrapper.emitted('removeRow')?.[0]).toEqual(['rows', 0])
  })
})

/** 固定实体行数模式契约。 */
describe('行数跟着实体走（rowCounts）', () => {
  /** 验证无绑定记录时仍按实体行数展示行位。 */
  it('一条绑定都没有也照样摆出实体那么多行', () => {
    const wrapper = mount(BindingPanel, {
      props: { specs: SPECS, bindings: [], rowCounts: { rows: 2 } },
    })

    const helps = wrapper
      .findAllComponents(DtHelpTip)
      .map((tip) => tip.props('text'))
    expect(helps).toContain('字段键：rows[0].value')
    expect(helps).toContain('字段键：rows[1].value')
  })

  /** 验证固定行数模式下隐藏新增和正常行的删除按钮。 */
  it('不摆「新增一行」，正常行也不摆删除键', () => {
    const wrapper = mount(BindingPanel, {
      props: { specs: SPECS, bindings: [row(0)], rowCounts: { rows: 1 } },
    })
    const buttons = wrapper.findAll('button')

    expect(buttons.some((item) => item.text().includes('新增一行'))).toBe(false)
    expect(
      buttons.some((item) => item.attributes('aria-label') === '删除数据行'),
    ).toBe(false)
  })

  /** 验证超出实体数的孤行显示提示并支持删除。 */
  it('超出实体数的存量行照样摆出来，标成孤行且能删', async () => {
    const wrapper = mount(BindingPanel, {
      props: {
        specs: SPECS,
        bindings: [row(0), row(1)],
        rowCounts: { rows: 1 },
      },
    })

    expect(wrapper.text()).toContain('没有对应实体')
    const remove = wrapper
      .findAll('button')
      .find((item) => item.attributes('aria-label') === '删除数据行')
    await remove?.trigger('click')

    expect(wrapper.emitted('removeRow')?.[0]).toEqual(['rows', 1])
  })

  /** 验证实体数为零时隐藏新增按钮并展示行内空态。 */
  it('实体数为 0 的槽仍算「跟着实体走」，不摆新增键', () => {
    const wrapper = mount(BindingPanel, {
      props: { specs: SPECS, bindings: [], rowCounts: { rows: 0 } },
    })

    expect(
      wrapper
        .findAll('button')
        .some((item) => item.text().includes('新增一行')),
    ).toBe(false)
    const empty = wrapper.get('.dt-empty--inline')
    expect(empty.text()).toContain('暂无可绑定的数据行')
    expect(empty.find('svg').exists()).toBe(false)
  })
})

/** 数组槽行名与行标识展示契约。 */
describe('数组槽的行名与行 id', () => {
  /** 验证提供行名时显示标题并将实体标识收进帮助提示。 */
  it('给了 rowLabels 就拿它当组标题，并把 id 收进按需提示', () => {
    const wrapper = mount(BindingPanel, {
      props: {
        specs: SPECS,
        bindings: [row(0)],
        rowLabels: { 'rows[0].value': { title: '一号锚点', id: 'p1::temp' } },
      },
    })

    expect(wrapper.text()).toContain('一号锚点')
    expect(wrapper.text()).not.toContain('p1::temp')
    expect(
      wrapper
        .findAllComponents(DtHelpTip)
        .some((tip) => tip.props('text') === '实体标识：p1::temp'),
    ).toBe(true)
    expect(wrapper.text()).not.toContain('第 1 行')
  })

  /** 验证行标识为空字符串时不展示空白标识。 */
  it('id 给成空串时只摆名字，不留一行空标识', () => {
    const wrapper = mount(BindingPanel, {
      props: {
        specs: SPECS,
        bindings: [row(0)],
        rowLabels: { 'rows[0].value': { title: '一号锚点', id: '' } },
      },
    })

    expect(wrapper.findAll('.font-mono')).toHaveLength(0)
  })

  /** 验证未提供行名时回退为默认行序号标题。 */
  it('不给 rowLabels 时还是「第 N 行」', () => {
    const wrapper = mount(BindingPanel, {
      props: { specs: SPECS, bindings: [row(0)] },
    })

    expect(wrapper.text()).toContain('第 1 行')
  })

  /** 验证仅提供部分行名时各行独立回退。 */
  it('只给了一部分行时，逐行各自回落', () => {
    const wrapper = mount(BindingPanel, {
      props: {
        specs: SPECS,
        bindings: [row(0), row(1)],
        rowLabels: { 'rows[0].value': { title: '一号锚点', id: 'a1' } },
      },
    })

    expect(wrapper.text()).toContain('一号锚点')
    expect(wrapper.text()).toContain('第 2 行')
    expect(wrapper.text()).not.toContain('第 1 行')
  })

  /** 验证行名查找键未命中首个子槽时回退默认标题。 */
  it('行名的键是这一行第一个子槽，认错键就回落', () => {
    const wrapper = mount(BindingPanel, {
      props: {
        specs: PAIR_SPECS,
        bindings: [row(0)],
        rowLabels: { 'rows[0].unit': { title: '一号锚点', id: 'a1' } },
      },
    })

    expect(wrapper.text()).toContain('第 1 行')
    expect(wrapper.text()).not.toContain('一号锚点')
  })
})

/** 绑定来源切换契约。 */
describe('换来源', () => {
  /** 验证切换来源类型时清空原来源字段值。 */
  it('把上一种来源的取值一起清掉', async () => {
    const wrapper = mount(BindingPanel, {
      props: {
        specs: SPECS,
        bindings: [binding({ sourceKind: 'opcua', nodeKey: 's1:temp' })],
      },
    })
    wrapper.findComponent(DtSelect).vm.$emit('update:modelValue', 'static')
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('write')?.[0]?.[0]).toMatchObject({
      id: 'b1',
      sourceKind: 'static',
      nodeKey: null,
      computeJson: null,
      detailJson: null,
    })
  })
})

/** 空分组折叠与大列表筛选契约。 */
describe('空分组折叠与大列表筛选', () => {
  const MULTI_SPECS: readonly BindingSpec[] = [
    {
      key: 'anim',
      label: '动画控制',
      dataType: 'number',
      isArray: true,
      arrayFields: [{ key: 'value', label: '值', dataType: 'number' }],
    },
    {
      key: 'fx',
      label: '模型特效',
      dataType: 'number',
      isArray: true,
      arrayFields: [{ key: 'value', label: '值', dataType: 'number' }],
    },
    {
      key: 'panels',
      label: '信息牌字段',
      dataType: 'number',
      isArray: true,
      arrayFields: [{ key: 'value', label: '值', dataType: 'number' }],
    },
  ]

  /** 验证多个空数组槽默认折叠并支持展开查看。 */
  it('存在 ≥ 2 个空钉定数组槽时默认收进底部摘要，点开后完整显示', async () => {
    const wrapper = mount(BindingPanel, {
      props: {
        specs: MULTI_SPECS,
        bindings: [],
        rowCounts: { anim: 0, fx: 0, panels: 1 },
      },
    })

    const toggle = wrapper.get('[data-test="toggle-empty-sections"]')
    expect(toggle.text()).toContain('其他 2 类空槽位（动画控制、模型特效）')
    expect(wrapper.findAll('.dt-empty--inline')).toHaveLength(0)

    await toggle.trigger('click')
    expect(wrapper.findAll('.dt-empty--inline')).toHaveLength(2)
  })

  /** 验证槽位组较多时支持关键词搜索、仅看未绑与清空筛选。 */
  it('槽位组 ≥ 5 时显示搜索与「仅未绑」筛选条，无命中可一键清除', async () => {
    const panelSpec = MULTI_SPECS[2]
    if (panelSpec === undefined) throw new Error('missing panelSpec')
    const wrapper = mount(BindingPanel, {
      props: {
        specs: [panelSpec],
        bindings: [
          binding({
            id: 'b0',
            fieldKey: 'panels[0].value',
            sourceKind: 'opcua',
            nodeKey: 'src:T01',
          }),
        ],
        rowCounts: { panels: 5 },
        rowLabels: {
          'panels[0].value': { title: '冷机温度', id: 'p0' },
          'panels[1].value': { title: '水泵压力', id: 'p1' },
        },
      },
    })

    expect(wrapper.find('[data-test="binding-filter-bar"]').exists()).toBe(true)

    await wrapper.get('[data-test="binding-unbound-only"]').trigger('click')
    expect(wrapper.text()).not.toContain('冷机温度')
    expect(wrapper.text()).toContain('水泵压力')

    await wrapper.get('[data-test="binding-search"]').setValue('水泵')
    expect(wrapper.text()).toContain('水泵压力')

    await wrapper.get('[data-test="binding-search"]').setValue('完全不存在')
    expect(wrapper.find('[data-test="binding-filter-empty"]').exists()).toBe(
      true,
    )
    await wrapper
      .get('[data-test="binding-filter-empty"] button')
      .trigger('click')
    expect(wrapper.text()).toContain('冷机温度')
  })
})
