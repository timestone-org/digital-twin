/**
 * @fileoverview 开机事件组合覆盖度侧栏的展示与筛选交互测试。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { CombinationCoverage } from '@dt/contracts'

import CoverageSidebar from '@/pages/Hvac/Startups/components/CoverageSidebar.vue'

/** 生成包含大量长尾组合的测试覆盖度列表。 */
function manyCombinations(): CombinationCoverage[] {
  return Array.from({ length: 31 }, (_, index) => ({
    running_set: [`K${String(index + 1).padStart(2, '0')}`],
    usable_count: index === 0 ? 120 : index,
  }))
}

/**
 * 挂载组合覆盖度侧栏组件并返回测试包装器。
 * @param items 组合覆盖度列表
 * @param selected 当前选中的组合标识
 */
function open(
  items: CombinationCoverage[],
  selected = '',
): ReturnType<typeof mount> {
  return mount(CoverageSidebar, { props: { items, selected } })
}

/** 组合覆盖度侧栏组件测试。 */
describe('CoverageSidebar', () => {
  /** 验证大量组合全部展示并标记低样本组合。 */
  it('三十多个组合一条不少地列出来，样本少的照样看得见', () => {
    const wrapper = open(manyCombinations())
    expect(wrapper.findAll('li > button')).toHaveLength(31)
    expect(wrapper.text()).toContain('样本太少')
  })

  /** 验证进度条最大值取组内最大可用事件数。 */
  it('条形按组内最多的那条取比例，一眼看出谁占了绝大多数', () => {
    const wrapper = open([
      { running_set: ['K01'], usable_count: 100 },
      { running_set: ['K02'], usable_count: 25 },
    ])
    const bars = wrapper.findAll('[role="progressbar"]')
    expect(bars[0]?.attributes('aria-valuenow')).toBe('100')
    expect(bars[0]?.attributes('aria-valuemax')).toBe('100')
    expect(bars[1]?.attributes('aria-valuenow')).toBe('25')
    expect(bars[1]?.attributes('aria-valuemax')).toBe('100')
  })

  /** 验证全为零样本时进度条上限兜底为 1。 */
  it('一条都还没攒到时条形不炸成 NaN——上限至少是 1', () => {
    const wrapper = open([{ running_set: ['K01'], usable_count: 0 }])
    expect(
      wrapper.find('[role="progressbar"]').attributes('aria-valuemax'),
    ).toBe('1')
  })

  /** 验证点击组合条目触发对应筛选值事件。 */
  it('点一条抛出逗号连接的序号串，与工具条那个筛选器同口径', async () => {
    const wrapper = open([{ running_set: ['K02', 'K03'], usable_count: 9 }])
    await wrapper.find('li > button').trigger('click')
    expect(wrapper.emitted('select')).toEqual([['K02,K03']])
  })

  /** 验证再次点击已选中组合时清空筛选条件。 */
  it('再点一次选中的那条就回到「全部组合」', async () => {
    const wrapper = open([{ running_set: ['K01'], usable_count: 9 }], 'K01')
    await wrapper.find('li > button').trigger('click')
    expect(wrapper.emitted('select')).toEqual([['']])
  })

  /** 验证当前选中条目展示选中语义与高亮样式。 */
  it('选中的那条看得出来是选中的', () => {
    const wrapper = open(
      [
        { running_set: ['K01'], usable_count: 9 },
        { running_set: ['K02'], usable_count: 8 },
      ],
      'K02',
    )
    const rows = wrapper.findAll('li > button')
    expect(rows[0]?.attributes('aria-current')).toBeUndefined()
    expect(rows[1]?.attributes('aria-current')).toBe('true')
    expect(rows[1]?.classes()).toContain('bg-accent-primary/10')
  })

  /** 验证无可用事件时展示空状态提示。 */
  it('一条事件都没有时说清是还没抽取，不是空白', () => {
    const wrapper = open([])
    expect(wrapper.text()).toContain('暂无可用事件')
    expect(wrapper.findAll('li > button')).toHaveLength(0)
  })

  /** 验证批次加载中即使列表暂空也不误显示无可用事件空状态。 */
  it('加载中暂未返回覆盖数据时展示加载骨架而非暂无可用事件', () => {
    const wrapper = mount(CoverageSidebar, {
      props: { items: [], selected: '', loading: true },
    })
    expect(wrapper.text()).not.toContain('暂无可用事件')
    expect(wrapper.find('[role="status"]').exists()).toBe(true)
  })

  /** 验证组合列表容器具备独立纵向滚动能力。 */
  it('自己那栏内部滚动，不把右边的事件挤到折叠线以下', () => {
    const list = open(manyCombinations()).find('ul')
    expect(list.classes()).toEqual(
      expect.arrayContaining(['overflow-y-auto', 'min-h-0', 'flex-1']),
    )
  })
})
