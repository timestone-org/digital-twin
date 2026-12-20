/**
 * @fileoverview 多选批量摆位面板的契约测试，覆盖显示条件、对齐与等间距操作及无改动抑制。
 */
import { normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dConfig } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import Twin2dArrangePanel from '@/pages/Twin2dEditor/components/Twin2dArrangePanel.vue'
import type { Twin2dPick } from '@/pages/Twin2dEditor/scripts/editorSelection'

// 供批量摆位测试使用的自定义方块样式
const STYLE = { id: 's1', name: '方块', size: { w: 40, h: 20 } }

// 包含三个节点与两个标注的基础测试配置
const CONFIG: Twin2dConfig = normalizeTwin2dConfig({
  canvas: { width: 800, height: 600, grid: 20 },
  styles: [STYLE],
  nodes: [
    { id: 'a', styleId: 's1', x: 100, y: 40 },
    { id: 'b', styleId: 's1', x: 220, y: 90 },
    { id: 'c', styleId: 's1', x: 500, y: 160 },
  ],
  marks: [
    { id: 'm1', kind: 'rect', x: 40, y: 400, w: 60, h: 40 },
    { id: 'm2', kind: 'rect', x: 240, y: 430, w: 60, h: 40 },
  ],
})

// 使用预置库样式节点的测试配置
const BUILTIN_CONFIG: Twin2dConfig = normalizeTwin2dConfig({
  canvas: { width: 800, height: 600, grid: 20 },
  nodes: [
    { id: 'a', styleId: 'heat-exchanger', x: 100, y: 40 },
    { id: 'b', styleId: 'heat-exchanger', x: 300, y: 200 },
  ],
})

/**
 * 构造指定类别与 ID 列表的选择对象。
 * @param kind 实体类别
 * @param ids 选中的实体 ID 列表
 */
function pickOf(kind: Twin2dPick['kind'], ids: readonly string[]): Twin2dPick {
  return { kind, ids }
}

/**
 * 挂载批量摆位面板组件。
 * @param pick 当前多选对象
 * @param config 画布配置
 */
function mountPanel(pick: Twin2dPick | null, config = CONFIG) {
  return mount(Twin2dArrangePanel, { props: { config, pick } })
}

/** 批量摆位面板组件包装器类型。 */
type Wrapper = ReturnType<typeof mountPanel>

/**
 * 获取组件最近一次抛出的新配置，未抛出时报错。
 * @param wrapper 已挂载的组件包装器
 */
function changed(wrapper: Wrapper): Twin2dConfig {
  const events = wrapper.emitted<[Twin2dConfig]>('change') ?? []
  const last = events.at(-1)
  if (last === undefined) throw new Error('一份新配置都没抛')
  return last[0]
}

/**
 * 提取配置中全部节点的横坐标数组。
 * @param config 画布配置
 */
function xs(config: Twin2dConfig): number[] {
  return config.nodes.map((node) => node.x)
}

/** 验证批量摆位面板的显示与适用条件。 */
describe('什么时候摆得动', () => {
  /** 验证无选中时不渲染摆位面板。 */
  it('一个都没选时整块不画', () => {
    expect(mountPanel(null).find('[data-test="arrange-panel"]').exists()).toBe(
      false,
    )
  })

  /** 验证仅选中单个节点时不渲染摆位面板。 */
  it('只选中一个时整块不画', () => {
    const wrapper = mountPanel(pickOf('nodes', ['a']))

    expect(wrapper.find('[data-test="arrange-panel"]').exists()).toBe(false)
  })

  /** 验证选中连线时不渲染摆位面板。 */
  it('选的是连线时整块不画', () => {
    const wrapper = mountPanel(pickOf('edges', ['e1', 'e2']))

    expect(wrapper.find('[data-test="arrange-panel"]').exists()).toBe(false)
  })

  /** 验证多选节点时显示面板并标注数量与类别。 */
  it('选了两个节点就摆得动，且数目与类别都写在面上', () => {
    const wrapper = mountPanel(pickOf('nodes', ['a', 'b']))

    expect(wrapper.find('[data-test="arrange-count"]').text()).toBe(
      '已选 2 个节点',
    )
  })

  /** 验证多选标注时显示面板并标注数量与类别。 */
  it('标注也摆得动，面上说的是标注', () => {
    const wrapper = mountPanel(pickOf('marks', ['m1', 'm2']))

    expect(wrapper.find('[data-test="arrange-count"]').text()).toBe(
      '已选 2 个标注',
    )
  })
})

/** 验证多选节点与标注的对齐操作。 */
describe('对齐', () => {
  /** 验证左对齐将选中节点移至最左边界。 */
  it('左对齐把这一批推到最左那个的左边上', async () => {
    const wrapper = mountPanel(pickOf('nodes', ['a', 'b', 'c']))

    await wrapper.find('[data-test="arrange-align-left"]').trigger('click')

    expect(xs(changed(wrapper))).toEqual([100, 100, 100])
  })

  /** 验证底对齐依据节点自身高度计算顶边位置。 */
  it('底对齐吃的是节点自己的高，不是同一个数', async () => {
    const wrapper = mountPanel(pickOf('nodes', ['a', 'b', 'c']))

    await wrapper.find('[data-test="arrange-align-bottom"]').trigger('click')

    expect(changed(wrapper).nodes.map((node) => node.y)).toEqual([
      160, 160, 160,
    ])
  })

  /** 验证对齐操作仅修改选中节点而不影响未选中节点。 */
  it('只点名选中的那些，没选的一动不动', async () => {
    const wrapper = mountPanel(pickOf('nodes', ['a', 'b']))

    await wrapper.find('[data-test="arrange-align-left"]').trigger('click')

    expect(xs(changed(wrapper))).toEqual([100, 100, 500])
  })

  /** 验证标注按自身外接矩形执行对齐。 */
  it('标注按自己的盒对齐', async () => {
    const wrapper = mountPanel(pickOf('marks', ['m1', 'm2']))

    await wrapper.find('[data-test="arrange-align-top"]').trigger('click')

    expect(changed(wrapper).marks.map((mark) => mark.y)).toEqual([400, 400])
  })

  /** 验证使用预置库样式的节点同样支持对齐。 */
  it('用预置库样式的节点也摆得动', async () => {
    const wrapper = mountPanel(pickOf('nodes', ['a', 'b']), BUILTIN_CONFIG)

    await wrapper.find('[data-test="arrange-align-left"]').trigger('click')

    expect(xs(changed(wrapper))).toEqual([100, 100])
  })

  /** 验证重复执行未引起变化时不发出配置变更事件。 */
  it('已经对齐好了就一个字都不抛', async () => {
    const wrapper = mountPanel(pickOf('nodes', ['a', 'b', 'c']))
    await wrapper.find('[data-test="arrange-align-left"]').trigger('click')
    await wrapper.setProps({ config: changed(wrapper) })
    const before = (wrapper.emitted('change') ?? []).length

    await wrapper.find('[data-test="arrange-align-left"]').trigger('click')

    expect(wrapper.emitted('change')).toHaveLength(before)
  })
})

/** 验证多选节点的等间距分布操作。 */
describe('等间距', () => {
  /** 验证仅选两个节点时等间距按钮禁用且不触发事件。 */
  it('两个时那两枚键禁用，点不出事件', async () => {
    const wrapper = mountPanel(pickOf('nodes', ['a', 'b']))
    const button = wrapper.find('[data-test="arrange-distribute-x"]')

    expect(button.attributes('disabled')).toBeDefined()
    await button.trigger('click')

    expect(wrapper.emitted('change')).toBeUndefined()
  })

  /** 验证三个及以上节点时按等宽间隙重排中间节点。 */
  it('三个时把中间那个摆到缝一样宽的位置上', async () => {
    const wrapper = mountPanel(pickOf('nodes', ['a', 'b', 'c']))

    await wrapper.find('[data-test="arrange-distribute-x"]').trigger('click')

    expect(xs(changed(wrapper))).toEqual([100, 300, 500])
  })
})
