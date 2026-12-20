/**
 * @fileoverview 按服务组合评估指标表的行选中、取消选中与无样本禁用行为测试。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { SetMetricsRow } from '@/features/hvac/modelView'
import SetMetricsTable from '@/pages/Hvac/ModelDetail/components/SetMetricsTable.vue'

/**
 * 构造服务组合评估行测试数据。
 * @param set 组合键名
 * @param over 需要覆盖的行字段
 */
function rowOf(set: string, over: Partial<SetMetricsRow> = {}): SetMetricsRow {
  return {
    id: set,
    set,
    count: '非零 12 / 零 3',
    r2: '0.91',
    mse: '0.16 分钟²',
    r2Class: 'text-state-success',
    mae: '0.4',
    coverage: '92%',
    width: '1.2',
    zeroHit: '98%',
    hotHit: '95%',
    reliabilityLabel: '可靠',
    reliabilityIntent: 'success',
    hasSamples: true,
    ...over,
  }
}

/**
 * 挂载服务组合评估表组件。
 * @param rows 表格行数据列表
 * @param selected 当前选中的组合键
 */
function mountTable(rows: SetMetricsRow[], selected = '') {
  return mount(SetMetricsTable, { props: { rows, selected } })
}

/**
 * 获取表格内全部组合操作按钮。
 * @param wrapper 已挂载的组件包装器
 */
function setButtons(wrapper: ReturnType<typeof mountTable>) {
  return wrapper.findAll('td button')
}

/** 行选中交互相关测试。 */
describe('行选中', () => {
  /** 验证仅选中行标记当前状态属性。 */
  it('选中的那行标 aria-current，未选中的不落属性', () => {
    const wrapper = mountTable([rowOf('K01'), rowOf('K02')], 'K02')
    const buttons = setButtons(wrapper)

    expect(buttons[0]?.attributes('aria-current')).toBeUndefined()
    expect(buttons[1]?.attributes('aria-current')).toBe('true')
  })

  /** 验证点击行触发对应组合的选择事件。 */
  it('点一行抛出组合键，写回折外总览那一个筛选器', async () => {
    const wrapper = mountTable([rowOf('K01,K02')])

    await setButtons(wrapper)[0]?.trigger('click')

    expect(wrapper.emitted('select')).toEqual([['K01,K02']])
  })

  /** 验证再次点击选中行触发空字符串以取消筛选。 */
  it('再点选中的那行抛空串，回到「全部组合」', async () => {
    const wrapper = mountTable([rowOf('K01')], 'K01')

    await setButtons(wrapper)[0]?.trigger('click')

    expect(wrapper.emitted('select')).toEqual([['']])
  })
})

/** 无样本组合展示与禁用相关测试。 */
describe('无样本的组合', () => {
  /** 验证无样本组合展示但禁用并给出原因提示。 */
  it('照样列出来，但行键禁用、说明原因', () => {
    const wrapper = mountTable([rowOf('K09', { hasSamples: false })])
    const button = setButtons(wrapper)[0]

    expect(button?.text()).toContain('K09')
    expect(button?.attributes('disabled')).toBeDefined()
    expect(button?.attributes('title')).toContain('暂无可用事件')
  })

  /** 验证点击禁用的无样本行不会触发选择事件。 */
  it('禁用行点了不抛 select', async () => {
    const wrapper = mountTable([rowOf('K09', { hasSamples: false })])

    await setButtons(wrapper)[0]?.trigger('click')

    expect(wrapper.emitted('select')).toBeUndefined()
  })
})
