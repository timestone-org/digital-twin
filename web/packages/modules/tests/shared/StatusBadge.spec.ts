/** @fileoverview 验证设备状态徽标组件各状态的样式修饰类、默认文案、受控空文案与装饰圆点语义。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import StatusBadge from '../../src/shared/StatusBadge.vue'
import { DEVICE_STATUSES, STATUS_LABEL } from '../../src/shared/status'

/** 验证设备状态徽标渲染契约。 */
describe('设备状态徽标', () => {
  /** 验证每种状态渲染对应的修饰类与默认文案。 */
  it('每一档都有自己的修饰类与默认文案', () => {
    for (const status of DEVICE_STATUSES) {
      const wrapper = mount(StatusBadge, { props: { status } })

      expect(wrapper.classes()).toContain(`dt-status-badge--${status}`)
      expect(wrapper.text()).toBe(STATUS_LABEL[status])
    }
  })

  /** 验证 unknown 状态的默认文案为无数据。 */
  it('无数据这一档说的是「无数据」', () => {
    const wrapper = mount(StatusBadge, { props: { status: 'unknown' } })

    expect(wrapper.text()).toBe('无数据')
  })

  /** 验证传入自定义 label 时优先展示该文案。 */
  it('传了 label 就用 label', () => {
    const wrapper = mount(StatusBadge, {
      props: { status: 'alarm', label: '超温停机' },
    })

    expect(wrapper.text()).toBe('超温停机')
    expect(wrapper.classes()).toContain('dt-status-badge--alarm')
  })

  /** 验证传入空字符串 label 时保留空文案而不回落默认文案。 */
  it('label 传空串就是空文案，不回落成状态名', () => {
    const wrapper = mount(StatusBadge, {
      props: { status: 'running', label: '' },
    })

    expect(wrapper.get('.dt-status-badge__label').text()).toBe('')
    expect(wrapper.classes()).toContain('dt-status-badge--running')
  })

  /** 验证装饰圆点对读屏隐藏。 */
  it('圆点是纯装饰，读屏跳过', () => {
    const wrapper = mount(StatusBadge, { props: { status: 'running' } })

    expect(wrapper.get('.dt-status-badge__dot').attributes('aria-hidden')).toBe(
      'true',
    )
  })
})
