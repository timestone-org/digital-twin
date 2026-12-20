/** @fileoverview 验证开关组件的受控切换、禁用保护与无障碍语义契约。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { nextTick } from 'vue'

import DtSwitch from '../../src/components/DtSwitch/DtSwitch.vue'

/** 校验开关组件的交互状态、禁用行为与外观契约。 */
describe('DtSwitch', () => {
  /** 验证开关按钮暴露 switch 角色。 */
  it('以 role=switch 承载语义', () => {
    const wrapper = mount(DtSwitch, { props: { modelValue: false } })
    expect(wrapper.find('button').attributes('role')).toBe('switch')
  })

  /** 验证选中状态同步为无障碍勾选属性。 */
  it.each([
    [true, 'true'],
    [false, 'false'],
  ])('modelValue=%s 时 aria-checked=%s', (modelValue, checked) => {
    const wrapper = mount(DtSwitch, { props: { modelValue } })
    expect(wrapper.find('button').attributes('aria-checked')).toBe(checked)
  })

  /** 验证关闭状态下点击发送开启值。 */
  it('点击 emit 取反后的值', async () => {
    const wrapper = mount(DtSwitch, { props: { modelValue: false } })
    await wrapper.find('button').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[true]])
  })

  /** 验证开启状态下点击发送关闭值。 */
  it('开着时点击 emit false', async () => {
    const wrapper = mount(DtSwitch, { props: { modelValue: true } })
    await wrapper.find('button').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
  })

  /** 验证外部未更新受控值时状态保持不变。 */
  it('自己不持状态：父组件不回写就保持原样', async () => {
    const wrapper = mount(DtSwitch, { props: { modelValue: false } })
    await wrapper.find('button').trigger('click')
    expect(wrapper.find('button').attributes('aria-checked')).toBe('false')
  })

  /** 验证禁用态下点击不触发变更且设置原生禁用。 */
  it('disabled 时点击不 emit，且原生禁用', async () => {
    const wrapper = mount(DtSwitch, {
      props: { modelValue: false, disabled: true },
    })
    await wrapper.find('button').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.find('button').attributes('disabled')).toBe('')
  })

  /** 验证禁用态下程序派发点击也不触发变更。 */
  it('⚠ disabled 时程序派发的 click 也不 emit：原生 disabled 只挡用户点击', async () => {
    const wrapper = mount(DtSwitch, {
      props: { modelValue: false, disabled: true },
    })
    wrapper.find('button').element.dispatchEvent(new Event('click'))
    await nextTick()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证可见标签文本正常渲染。 */
  it('label 渲染在轨道旁', () => {
    const wrapper = mount(DtSwitch, {
      props: { modelValue: false, label: '自动刷新' },
    })
    expect(wrapper.find('.dt-switch__label').text()).toBe('自动刷新')
  })

  /** 验证无可见标签时应用无障碍名称。 */
  it('无可见 label 时由 ariaLabel 命名', () => {
    const wrapper = mount(DtSwitch, {
      props: { modelValue: false, ariaLabel: '自动刷新' },
    })
    expect(wrapper.find('button').attributes('aria-label')).toBe('自动刷新')
  })

  /** 验证开启态应用激活样式类。 */
  it('打开时加 on 修饰类，供轨道点亮', () => {
    const wrapper = mount(DtSwitch, { props: { modelValue: true } })
    expect(wrapper.find('button').classes()).toContain('dt-switch--on')
  })

  /** 验证尺寸选项映射为对应样式类。 */
  it.each(['sm', 'md', 'lg'] as const)('size=%s 落到档位类上', (size) => {
    const wrapper = mount(DtSwitch, { props: { modelValue: false, size } })
    expect(wrapper.find('button').classes()).toContain(`dt-switch--${size}`)
  })

  /** 验证默认尺寸为小号档位。 */
  it('缺省档位是 sm', () => {
    const wrapper = mount(DtSwitch, { props: { modelValue: false } })
    expect(wrapper.find('button').classes()).toContain('dt-switch--sm')
  })

  /** 验证开关按钮类型为普通按钮以避免表单提交。 */
  it('type=button：放进表单里不许提交', () => {
    const wrapper = mount(DtSwitch, { props: { modelValue: false } })
    expect(wrapper.find('button').attributes('type')).toBe('button')
  })

  /** 验证装饰性轨道元素对辅助技术隐藏。 */
  it('轨道对读屏隐藏，名称由按钮本身给', () => {
    const wrapper = mount(DtSwitch, { props: { modelValue: false } })
    expect(wrapper.find('.dt-switch__track').attributes('aria-hidden')).toBe(
      'true',
    )
  })
})
