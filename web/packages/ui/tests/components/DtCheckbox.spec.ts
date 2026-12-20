/** @fileoverview DtCheckbox 勾选框的三态显示、可访问名称与交互契约测试。 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import DtCheckbox from '../../src/components/DtCheckbox/DtCheckbox.vue'

/** 验证勾选框未选、已选与半选三种显示状态。 */
describe('三态', () => {
  /** 验证默认未勾选时选中与半选均为 false。 */
  it('未勾时既不选中也不半选', () => {
    const el = mount(DtCheckbox, { props: { modelValue: false } }).find(
      'input',
    ).element
    expect([el.checked, el.indeterminate]).toEqual([false, false])
  })

  /** 验证 modelValue 为 true 时处于选中状态。 */
  it('勾上时选中', () => {
    const wrapper = mount(DtCheckbox, { props: { modelValue: true } })
    expect(wrapper.find('input').element.checked).toBe(true)
  })

  /** 验证半选状态同步到原生输入元素的 DOM 属性。 */
  it('⚠ 半选落在 DOM 属性上，不是 HTML attribute', () => {
    const wrapper = mount(DtCheckbox, {
      props: { modelValue: false, indeterminate: true },
    })
    expect(wrapper.find('input').element.indeterminate).toBe(true)
  })

  /** 验证半选状态随 indeterminate 属性更新。 */
  it('半选态跟着 prop 变', async () => {
    const wrapper = mount(DtCheckbox, {
      props: { modelValue: false, indeterminate: true },
    })
    await wrapper.setProps({ indeterminate: false })
    expect(wrapper.find('input').element.indeterminate).toBe(false)
  })
})

/** 验证勾选框的可见标签与 aria-label 绑定位置。 */
describe('可访问名称', () => {
  /** 验证传入 label 时渲染可见文本。 */
  it('有可见 label 时渲染出来', () => {
    const wrapper = mount(DtCheckbox, {
      props: { modelValue: false, label: '归档' },
    })
    expect(wrapper.text()).toContain('归档')
  })

  /** 验证 ariaLabel 绑定到原生输入元素。 */
  it('⚠ ariaLabel 落在 input 上——挂到外层 label 上等于没给它名字', () => {
    const wrapper = mount(DtCheckbox, {
      props: { modelValue: false, ariaLabel: '全选这一层' },
    })
    expect(wrapper.find('input').attributes('aria-label')).toBe('全选这一层')
  })
})

/** 验证勾选框的交互事件发射与禁用行为。 */
describe('交互', () => {
  /** 验证切换勾选框时发出新的布尔值。 */
  it('点一下抛出新的布尔值', async () => {
    const wrapper = mount(DtCheckbox, { props: { modelValue: false } })
    await wrapper.find('input').setValue(true)
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([true])
  })

  /** 验证禁用属性透传到原生输入元素。 */
  it('禁用时点不动', () => {
    const wrapper = mount(DtCheckbox, {
      props: { modelValue: false, disabled: true },
    })
    expect(wrapper.find('input').element.disabled).toBe(true)
  })

  /** 验证半选态点击后发出 true。 */
  it('⚠ 半选时点下去抛 true——半选不是第三种「值」，它只是显示态', async () => {
    const wrapper = mount(DtCheckbox, {
      props: { modelValue: false, indeterminate: true },
    })
    await wrapper.find('input').setValue(true)
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([true])
  })
})
