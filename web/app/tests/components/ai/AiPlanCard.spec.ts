/**
 * @fileoverview 执行计划卡片组件测试：验证条目状态展示、进度计数、默认标题、折叠展开及进行中指示。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { AssistantPlan } from '@dt/contracts'

import AiPlanCard from '@/components/ai/AiPlanCard.vue'

/**
 * 构造测试用执行计划对象。
 * @param overrides 需要覆盖的字段
 */
function plan(overrides: Partial<AssistantPlan> = {}): AssistantPlan {
  return {
    title: '绑完整屏',
    state: 'active',
    items: [
      { title: '读画布', status: 'done', note: '' },
      { title: '绑温度槽', status: 'in_progress', note: '' },
      { title: '截图自检', status: 'pending', note: '' },
    ],
    ...overrides,
  }
}

/** 验证计划清单卡片的渲染、计数与折叠行为。 */
describe('计划清单', () => {
  /** 验证所有计划条目均按各自状态渲染。 */
  it('每一项都摆出来，带各自的状态', () => {
    const wrapper = mount(AiPlanCard, { props: { plan: plan() } })
    const items = wrapper.findAll('.ai-plan__item')
    expect(items).toHaveLength(3)
    expect(items[0]?.classes()).toContain('ai-plan__item--done')
    expect(items[1]?.classes()).toContain('ai-plan__item--in_progress')
    expect(items[2]?.classes()).toContain('ai-plan__item--pending')
  })

  /** 验证卡片头部准确统计已完成进度。 */
  it('头部数着完成进度', () => {
    const wrapper = mount(AiPlanCard, { props: { plan: plan() } })
    expect(wrapper.find('.ai-plan__count').text()).toBe('1/3')
  })

  /** 验证失败与跳过状态的条目也计入完成进度。 */
  it('失败与跳过也算走完，计入进度', () => {
    const wrapper = mount(AiPlanCard, {
      props: {
        plan: plan({
          items: [
            { title: 'a', status: 'failed', note: '点位不存在' },
            { title: 'b', status: 'skipped', note: '' },
            { title: 'c', status: 'pending', note: '' },
          ],
        }),
      },
    })
    expect(wrapper.find('.ai-plan__count').text()).toBe('2/3')
    expect(wrapper.find('.ai-plan__item--failed').exists()).toBe(true)
  })

  /** 验证缺失标题时展示默认标题文案。 */
  it('没有标题时用缺省名，不留空头', () => {
    const wrapper = mount(AiPlanCard, { props: { plan: plan({ title: '' }) } })
    expect(wrapper.find('.ai-plan__title').text()).toBe('执行计划')
  })

  /** 验证点击头部可切换清单展开与收起。 */
  it('点头部折起清单，再点展开', async () => {
    const wrapper = mount(AiPlanCard, { props: { plan: plan() } })
    await wrapper.find('.ai-plan__head').trigger('click')
    expect(wrapper.findAll('.ai-plan__item')).toHaveLength(0)
    await wrapper.find('.ai-plan__head').trigger('click')
    expect(wrapper.findAll('.ai-plan__item')).toHaveLength(3)
  })

  /** 验证进行中条目展示加载动画组件。 */
  it('进行中的那一项画的是转圈，不是勾', () => {
    const wrapper = mount(AiPlanCard, { props: { plan: plan() } })
    const running = wrapper.find('.ai-plan__item--in_progress')
    expect(running.findComponent({ name: 'DtSpinner' }).exists()).toBe(true)
  })
})
