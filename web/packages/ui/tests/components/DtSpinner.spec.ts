/** @fileoverview 验证加载指示器组件的状态语义、标签文本与尺寸契约。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import DtSpinner from '../../src/components/DtSpinner/DtSpinner.vue'

/** 校验加载指示器的无障碍语义与尺寸展示。 */
describe('DtSpinner', () => {
  /** 验证组件暴露状态播报角色。 */
  it('带 role=status，读屏能感知加载中', () => {
    expect(mount(DtSpinner).attributes('role')).toBe('status')
  })

  /** 验证默认标签文案为加载中。 */
  it('默认标签是「加载中」', () => {
    expect(mount(DtSpinner).text()).toBe('加载中')
  })

  /** 验证自定义标签文案覆盖默认值。 */
  it('label 可覆盖', () => {
    const wrapper = mount(DtSpinner, { props: { label: '正在登录' } })
    expect(wrapper.text()).toBe('正在登录')
  })

  /** 验证尺寸属性应用到加载环样式。 */
  it('size 落到内联尺寸上', () => {
    const wrapper = mount(DtSpinner, { props: { size: 32 } })
    expect(wrapper.find('.dt-spinner__ring').attributes('style')).toContain(
      '32px',
    )
  })

  /** 验证装饰性加载环对辅助技术隐藏。 */
  it('转圈的环对读屏隐藏', () => {
    expect(
      mount(DtSpinner).find('.dt-spinner__ring').attributes('aria-hidden'),
    ).toBe('true')
  })
})
