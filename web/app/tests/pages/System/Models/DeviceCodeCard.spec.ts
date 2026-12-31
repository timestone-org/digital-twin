/** @fileoverview 设备码登录确认卡片组件的行为测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { LlmDeviceLoginStart } from '@dt/contracts'

import DeviceCodeCard from '@/pages/System/Models/components/DeviceCodeCard.vue'

/**
 * 构造待确认的设备码登录信息。
 * @param over 需要覆盖的字段
 */
function pending(over: Partial<LlmDeviceLoginStart> = {}): LlmDeviceLoginStart {
  return {
    ref: 'r1',
    user_code: 'ABCD-1234',
    verification_uri: 'https://example.test/activate',
    interval_s: 5,
    expires_in_s: 125,
    ...over,
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

/** 测试设备码确认卡片组件。 */
describe('设备码那一屏', () => {
  /** 验证卡片展示用户码与验证链接。 */
  it('用户码与验证地址都摆出来', () => {
    const wrapper = mount(DeviceCodeCard, { props: { pending: pending() } })
    expect(wrapper.get('.device-code__code').text()).toBe('ABCD-1234')
    expect(wrapper.get('a').attributes('href')).toBe(
      'https://example.test/activate',
    )
  })

  /** 验证验证链接包含 noopener 属性。 */
  it('外链带 noopener——不带的话新页拿得到我们的 window', () => {
    const wrapper = mount(DeviceCodeCard, { props: { pending: pending() } })
    expect(wrapper.get('a').attributes('rel')).toContain('noopener')
  })

  /** 验证倒计时按秒递减并在归零后停止。 */
  it('倒计时一秒一格，走到零就停住', async () => {
    const wrapper = mount(DeviceCodeCard, {
      props: { pending: pending({ expires_in_s: 62 }) },
    })
    expect(wrapper.text()).toContain('1:02')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(wrapper.text()).toContain('0:59')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(wrapper.text()).toContain('0:00')
  })

  /** 验证更新登录信息时倒计时同步重置。 */
  it('换一次登录时倒计时跟着换，不停在上一次的秒数上', async () => {
    const wrapper = mount(DeviceCodeCard, {
      props: { pending: pending({ expires_in_s: 30 }) },
    })
    await wrapper.setProps({ pending: pending({ expires_in_s: 600 }) })
    expect(wrapper.text()).toContain('10:00')
  })

  /** 验证点击取消按钮向外发出取消事件。 */
  it('取消把事交回给上面', async () => {
    const wrapper = mount(DeviceCodeCard, { props: { pending: pending() } })
    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('cancel')).toHaveLength(1)
  })

  /** 验证组件卸载时清理倒计时定时器。 */
  it('卸载之后定时器不再走', () => {
    const spy = vi.spyOn(globalThis, 'clearInterval')
    const wrapper = mount(DeviceCodeCard, { props: { pending: pending() } })
    wrapper.unmount()
    expect(spy).toHaveBeenCalled()
  })
})
