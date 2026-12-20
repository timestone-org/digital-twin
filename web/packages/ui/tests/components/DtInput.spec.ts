/** @fileoverview DtInput 的受控值、组合输入、插槽与无障碍契约测试。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import DtInput from '../../src/components/DtInput/DtInput.vue'

/** 验证输入框的受控输入、键盘事件、属性与无障碍契约。 */
describe('DtInput', () => {
  /** 验证受控值渲染到原生输入框。 */
  it('渲染受控值', () => {
    const wrapper = mount(DtInput, { props: { modelValue: 'abc' } })
    expect(wrapper.find('input').element.value).toBe('abc')
  })

  /** 验证输入变更触发 update:modelValue 事件。 */
  it('输入时 emit update:modelValue', async () => {
    const wrapper = mount(DtInput)
    await wrapper.find('input').setValue('x')
    expect(wrapper.emitted('update:modelValue')).toEqual([['x']])
  })

  /** 验证输入法组合期间暂缓更新并在结束时提交最终值。 */
  it('IME 组合期间不 emit，组合结束才 emit 最终值', async () => {
    const wrapper = mount(DtInput)
    const input = wrapper.find('input')
    await input.trigger('compositionstart')
    await input.setValue('ni')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    await input.trigger('compositionend')
    expect(wrapper.emitted('update:modelValue')).toEqual([['ni']])
  })

  /** 验证按下回车触发 enter 事件。 */
  it('回车时 emit enter', async () => {
    const wrapper = mount(DtInput)
    await wrapper.find('input').trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('enter')).toHaveLength(1)
  })

  /** 验证组合输入期间按回车不触发 enter 事件。 */
  it('组合输入中的回车不算提交', async () => {
    const wrapper = mount(DtInput)
    await wrapper.find('input').trigger('compositionstart')
    await wrapper.find('input').trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('enter')).toBeUndefined()
  })

  /** 验证按键抬起触发 keystate 事件。 */
  it('按键会 emit keystate，供上层判大写锁定', async () => {
    const wrapper = mount(DtInput)
    await wrapper.find('input').trigger('keyup')
    expect(wrapper.emitted('keystate')).toHaveLength(1)
  })

  /** 验证标签通过 id 与输入框正确关联。 */
  it('label 与输入框通过 id 关联', () => {
    const wrapper = mount(DtInput, { props: { label: '用户名' } })
    const id = wrapper.find('input').attributes('id')
    expect(wrapper.find('label').attributes('for')).toBe(id)
  })

  /** 验证提示文案通过 aria-describedby 关联输入框。 */
  it('hint 经 aria-describedby 关联', () => {
    const wrapper = mount(DtInput, { props: { hint: '至少 10 位' } })
    const described = wrapper.find('input').attributes('aria-describedby')
    expect(wrapper.find(`#${described}`).text()).toBe('至少 10 位')
  })

  /** 验证错误状态标记无效属性并使用 alert 角色播报。 */
  it('error 时标 aria-invalid，并用 role=alert 播报', () => {
    const wrapper = mount(DtInput, { props: { error: '不能为空' } })
    expect(wrapper.find('input').attributes('aria-invalid')).toBe('true')
    expect(wrapper.find('[role="alert"]').text()).toBe('不能为空')
  })

  /** 验证错误与提示共存时仅展示错误且描述引用有效。 */
  it('error 与 hint 同传时只渲染 error，describedby 不指向未渲染节点', () => {
    const wrapper = mount(DtInput, {
      props: { error: '不能为空', hint: '提示' },
    })
    expect(wrapper.text()).not.toContain('提示')
    const described = wrapper.find('input').attributes('aria-describedby')
    expect(wrapper.find(`#${described}`).exists()).toBe(true)
  })

  /** 验证必填属性透传并展示必填星号标记。 */
  it('required 透到原生属性并标星', () => {
    const wrapper = mount(DtInput, {
      props: { label: '用户名', required: true },
    })
    expect(wrapper.find('input').attributes('required')).toBeDefined()
    expect(wrapper.find('.dt-field__required').exists()).toBe(true)
  })

  /** 验证不同输入类型透传至原生属性。 */
  it.each(['text', 'password', 'email'] as const)(
    'type=%s 透到原生属性',
    (type) => {
      const wrapper = mount(DtInput, { props: { type } })
      expect(wrapper.find('input').attributes('type')).toBe(type)
    },
  )

  /** 验证各尺寸档位应用对应样式类。 */
  it.each(['sm', 'md', 'lg'] as const)('size=%s 落到档位类上', (size) => {
    const wrapper = mount(DtInput, { props: { size } })
    expect(wrapper.find('.dt-input').classes()).toContain(`dt-input--${size}`)
  })

  /** 验证禁用状态同步原生属性与修饰类。 */
  it('disabled 时禁用且加修饰类', () => {
    const wrapper = mount(DtInput, { props: { disabled: true } })
    expect(wrapper.find('input').attributes('disabled')).toBe('')
    expect(wrapper.find('.dt-input').classes()).toContain('dt-input--disabled')
  })

  /** 验证常用原生表单属性逐项透传。 */
  it('placeholder / name / autocomplete 逐个透传', () => {
    const wrapper = mount(DtInput, {
      props: { placeholder: '请输入', name: 'username', autocomplete: 'off' },
    })
    const input = wrapper.find('input')
    expect(input.attributes('placeholder')).toBe('请输入')
    expect(input.attributes('name')).toBe('username')
    expect(input.attributes('autocomplete')).toBe('off')
  })

  /** 验证前后置插槽内容正常渲染。 */
  it('leading 与 trailing 槽都渲染', () => {
    const wrapper = mount(DtInput, {
      slots: { leading: '<i class="lead" />', trailing: '<i class="tail" />' },
    })
    expect(wrapper.find('.lead').exists()).toBe(true)
    expect(wrapper.find('.tail').exists()).toBe(true)
  })
})
