/** @fileoverview 上下文使用率组件测试：验证未知、估算、压缩前后与高危阈值状态展示。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { AssistantContextUsage } from '@dt/contracts'
import { DtProgress } from '@dt/ui'

import AiContextUsage from '@/components/ai/AiContextUsage.vue'

const usage: AssistantContextUsage = {
  used_tokens: 28000,
  max_tokens: 32768,
  percent: 85,
  is_estimated: true,
  state: 'compressing',
  compression_count: 0,
}

/** 验证上下文进度条在不同用量与状态下的显示。 */
describe('上下文进度', () => {
  /** 验证缺少用量数据时展示占位符且不渲染进度条。 */
  it('未收到数据时不显示虚假的 0%', () => {
    const wrapper = mount(AiContextUsage, { props: { usage: null } })
    expect(wrapper.text()).toContain('上下文 —')
    expect(wrapper.find('[role="progressbar"]').exists()).toBe(false)
  })

  /** 验证估算值、精确值及压缩前后进度与次数标注。 */
  it('显示百分比与估算标记，压缩后进度下降且标注次数', async () => {
    const wrapper = mount(AiContextUsage, { props: { usage } })
    expect(wrapper.text()).toContain('上下文约 85%')
    expect(wrapper.text()).toContain('正在自动压缩')
    expect(wrapper.get('[role="progressbar"]').attributes()).toMatchObject({
      'aria-label': '上下文使用率',
      'aria-valuenow': '85',
    })
    await wrapper.setProps({
      usage: {
        ...usage,
        used_tokens: 8192,
        percent: 25,
        is_estimated: false,
        state: 'compressed',
        compression_count: 2,
      },
    })
    expect(wrapper.text()).toContain('上下文 25%')
    expect(wrapper.text()).toContain('已自动压缩 2 次')
    expect(
      wrapper.get('[role="progressbar"]').attributes('aria-valuenow'),
    ).toBe('25')
    expect(wrapper.attributes('title')).toContain('模型报告用量')
  })

  /** 验证使用率超过阈值时切换为危险态进度条。 */
  it('超过 92% 时切换为危险态进度条提醒', () => {
    const wrapper = mount(AiContextUsage, {
      props: { usage: { ...usage, percent: 95, state: 'ready' } },
    })
    expect(
      wrapper.get('[role="progressbar"]').attributes('aria-valuenow'),
    ).toBe('95')
    expect(wrapper.getComponent(DtProgress).props('intent')).toBe('danger')
  })
})
