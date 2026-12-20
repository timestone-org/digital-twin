/** @fileoverview DtNumberInput 的显示格式、键入落定、步进控制与无障碍契约测试。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { h, nextTick } from 'vue'
import DtHelpTip from '../../../src/components/DtHelpTip/DtHelpTip.vue'

import DtNumberInput from '../../../src/components/DtNumberInput/DtNumberInput.vue'

/** 数字输入框组件属性类型。 */
type NumberProps = InstanceType<typeof DtNumberInput>['$props']

/**
 * 挂载数字输入框组件。
 * @param props 覆盖默认属性的选项
 */
function mountInput(props: Partial<NumberProps> = {}) {
  return mount(DtNumberInput, { props })
}

/**
 * 仅模拟键入文本而不触发提交事件。
 * @param wrapper 已挂载的数字输入框包装器
 * @param text 待填入的文本内容
 */
async function type(
  wrapper: ReturnType<typeof mountInput>,
  text: string,
): Promise<void> {
  const input = wrapper.find('input')
  input.element.value = text
  await input.trigger('input')
}

/**
 * 获取增减步进按钮元素集合。
 * @param wrapper 已挂载的数字输入框包装器
 */
function stepButtons(wrapper: ReturnType<typeof mountInput>) {
  return {
    minus: wrapper.get('[aria-label="减少"]'),
    plus: wrapper.get('[aria-label="增加"]'),
  }
}

/** 验证数字输入框的值显示、精度补位与单位渲染。 */
describe('DtNumberInput 显示', () => {
  /** 验证标签额外说明悬停可看且校验错误正常显示。 */
  it('悬停可查看字段说明，校验错误仍在输入框下方显示', async () => {
    const wrapper = mount(DtNumberInput, {
      props: { label: '窗口宽度', error: '请输入正整数' },
      slots: {
        'label-extra': () =>
          h(DtHelpTip, { label: '窗口宽度说明', text: '包含当前行。' }),
      },
    })
    expect(wrapper.get('[aria-label="窗口宽度说明"]').attributes('type')).toBe(
      'button',
    )
    await wrapper.get('.dt-tooltip').trigger('mouseenter')
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
      '包含当前行。',
    )
    expect(wrapper.get('[role="alert"]').text()).toBe('请输入正整数')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证受控数值渲染到输入框中。 */
  it('渲染受控值', () => {
    const wrapper = mountInput({ modelValue: 42 })
    expect(wrapper.find('input').element.value).toBe('42')
  })

  /** 验证按精度配置补足小数位数。 */
  it('按 precision 补足小数位', () => {
    const wrapper = mountInput({ modelValue: 1.5, range: { precision: 2 } })
    expect(wrapper.find('input').element.value).toBe('1.50')
  })

  /** 验证值为未定义时输入框为空。 */
  it('modelValue 为 undefined 时框里是空的', () => {
    const wrapper = mountInput()
    expect(wrapper.find('input').element.value).toBe('')
  })

  /** 验证数值 0 正常显示而不视为空值。 */
  it('0 照实显示，不被当成空', () => {
    const wrapper = mountInput({ modelValue: 0 })
    expect(wrapper.find('input').element.value).toBe('0')
  })

  /** 验证外部更新受控值时显示同步变化。 */
  it('外部改值时跟着变', async () => {
    const wrapper = mountInput({ modelValue: 1 })
    await wrapper.setProps({ modelValue: 9 })
    expect(wrapper.find('input').element.value).toBe('9')
  })

  /** 验证单位文本渲染在数字右侧。 */
  it('unit 渲染在数字右侧', () => {
    const wrapper = mountInput({ modelValue: 1, unit: 'kW' })
    expect(wrapper.find('.dt-number__unit').text()).toBe('kW')
  })
})

/** 验证键入过程与落定时的数值归一化及回滚契约。 */
describe('DtNumberInput 键入', () => {
  /** 验证键入过程中不触发更新也不截断范围。 */
  it('键入过程中不 emit，也不夹取', async () => {
    const wrapper = mountInput({ modelValue: 5, range: { min: 3 } })
    await type(wrapper, '1')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.find('input').element.value).toBe('1')
  })

  /** 验证失焦或提交落定时夹取范围并触发更新。 */
  it('落定时归一并 emit', async () => {
    const wrapper = mountInput({ modelValue: 5, range: { min: 3 } })
    await type(wrapper, '1')
    await wrapper.find('input').trigger('change')
    expect(wrapper.emitted('update:modelValue')).toEqual([[3]])
  })

  /** 验证清空输入并落定时抛出 undefined。 */
  it('清空落定为 undefined', async () => {
    const wrapper = mountInput({ modelValue: 5 })
    await type(wrapper, '')
    await wrapper.find('input').trigger('change')
    expect(wrapper.emitted('update:modelValue')).toEqual([[undefined]])
  })

  /** 验证仅输入空白字符落定时视为空值。 */
  it('只有空白的输入也算清空', async () => {
    const wrapper = mountInput({ modelValue: 5 })
    await type(wrapper, '   ')
    await wrapper.find('input').trigger('change')
    expect(wrapper.emitted('update:modelValue')).toEqual([[undefined]])
  })

  /** 验证非法文本落定时回滚至上一有效值。 */
  it('键入解析不出的文本时回滚到上一个合法值，不清空', async () => {
    const wrapper = mountInput({ modelValue: 5 })
    await type(wrapper, 'abc')
    await wrapper.find('input').trigger('change')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.find('input').element.value).toBe('5')
  })

  /** 验证父组件未接纳新值时显示回滚至受控值。 */
  it('父组件拒绝回写时，显示回滚到 modelValue', async () => {
    const wrapper = mountInput({ modelValue: 5 })
    await type(wrapper, '8')
    await wrapper.find('input').trigger('change')
    await nextTick()
    expect(wrapper.find('input').element.value).toBe('5')
  })
})

/** 验证增减按钮与方向键步进及边界禁用契约。 */
describe('DtNumberInput 步进', () => {
  /** 验证点击加号按步长递增。 */
  it('加号按 step 递增', async () => {
    const wrapper = mountInput({ modelValue: 5, range: { step: 3 } })
    await stepButtons(wrapper).plus.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[8]])
  })

  /** 验证点击减号按步长递减。 */
  it('减号按 step 递减', async () => {
    const wrapper = mountInput({ modelValue: 5, range: { step: 3 } })
    await stepButtons(wrapper).minus.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[2]])
  })

  /** 验证上下方向键执行对应步进操作。 */
  it.each([
    ['up', 6],
    ['down', 4],
  ] as const)('方向键 %s 同样步进', async (key, expected) => {
    const wrapper = mountInput({ modelValue: 5 })
    await wrapper.find('input').trigger(`keydown.${key}`)
    expect(wrapper.emitted('update:modelValue')).toEqual([[expected]])
  })

  /** 验证步进基准使用当前尚未落定的输入文本。 */
  it('步进基准取当前尚未落定的文本，不取过期的 modelValue', async () => {
    const wrapper = mountInput({ modelValue: 5 })
    await type(wrapper, '10')
    await stepButtons(wrapper).plus.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[11]])
  })

  /** 验证空值且存在下限时从下限开始步进。 */
  it('空框从下限起步', async () => {
    const wrapper = mountInput({ range: { min: 4 } })
    await stepButtons(wrapper).plus.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[5]])
  })

  /** 验证空值且无下限时从零开始步进。 */
  it('空框且无下限时从 0 起步', async () => {
    const wrapper = mountInput()
    await stepButtons(wrapper).plus.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[1]])
  })

  /** 验证步进结果不超过配置上限。 */
  it('步进结果被夹在上限内', async () => {
    const wrapper = mountInput({ modelValue: 99, range: { max: 99.5 } })
    await stepButtons(wrapper).plus.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[99.5]])
  })

  /** 验证达到上限时禁用增加按钮。 */
  it('到达上限后加号禁用', () => {
    const wrapper = mountInput({ modelValue: 10, range: { max: 10 } })
    expect(stepButtons(wrapper).plus.attributes('disabled')).toBe('')
  })

  /** 验证达到下限时禁用减少按钮。 */
  it('到达下限后减号禁用', () => {
    const wrapper = mountInput({ modelValue: 0, range: { min: 0 } })
    expect(stepButtons(wrapper).minus.attributes('disabled')).toBe('')
  })

  /** 验证未设置上下限时两个步进按钮均可用。 */
  it('没有上下限时两个键都可用', () => {
    const wrapper = mountInput({ modelValue: 0 })
    const { minus, plus } = stepButtons(wrapper)
    expect(minus.attributes('disabled')).toBeUndefined()
    expect(plus.attributes('disabled')).toBeUndefined()
  })

  /** 验证关闭 steppers 时不渲染步进按钮。 */
  it('steppers=false 时不渲染步进键', () => {
    const wrapper = mountInput({ modelValue: 1, steppers: false })
    expect(wrapper.find('[aria-label="增加"]').exists()).toBe(false)
  })

  /** 验证禁用状态下点击步进按钮不触发更新。 */
  it('禁用时点步进键不 emit', async () => {
    const wrapper = mountInput({ modelValue: 5, disabled: true })
    await stepButtons(wrapper).plus.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证步进按钮不参与 Tab 焦点顺序。 */
  it('⚠ 步进键不进 Tab 序：否则每个数字输入都要按三下才跳得过去', () => {
    const wrapper = mountInput({ modelValue: 1 })
    expect(stepButtons(wrapper).plus.attributes('tabindex')).toBe('-1')
  })

  /** 验证只读状态下同时禁用步进按钮。 */
  it('⚠ readonly 时步进键一并禁用：原生 readonly 只挡键入，挡不住步进', () => {
    const wrapper = mount(DtNumberInput, {
      props: { modelValue: 5 },
      attrs: { readonly: true },
    })
    const { minus, plus } = stepButtons(wrapper)
    expect(minus.attributes('disabled')).toBe('')
    expect(plus.attributes('disabled')).toBe('')
  })

  /** 验证只读状态下方向键不会修改数值。 */
  it('⚠ readonly 时方向键也改不动值', async () => {
    const wrapper = mount(DtNumberInput, {
      props: { modelValue: 5 },
      attrs: { readonly: true },
    })
    await wrapper.find('input').trigger('keydown.up')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })
})

/** 验证数字输入框的无障碍语义、属性透传与尺寸档位。 */
describe('DtNumberInput 无障碍与外壳', () => {
  /** 验证输入框具备 spinbutton 语义角色。 */
  it('以 role=spinbutton 承载语义', () => {
    const wrapper = mountInput({ modelValue: 1 })
    expect(wrapper.find('input').attributes('role')).toBe('spinbutton')
  })

  /** 验证当前值与上下限同步至 aria-value 系列属性。 */
  it('当前值与上下限落到 aria-value* 上', () => {
    const wrapper = mountInput({
      modelValue: 5,
      range: { min: 0, max: 10 },
    })
    const input = wrapper.find('input')
    expect(input.attributes('aria-valuenow')).toBe('5')
    expect(input.attributes('aria-valuemin')).toBe('0')
    expect(input.attributes('aria-valuemax')).toBe('10')
  })

  /** 验证标签通过 id 关联输入框。 */
  it('label 与输入框通过 id 关联', () => {
    const wrapper = mountInput({ label: '采样周期' })
    const id = wrapper.find('input').attributes('id')
    expect(wrapper.find('label').attributes('for')).toBe(id)
  })

  /** 验证提示文案通过 aria-describedby 关联输入框。 */
  it('hint 经 aria-describedby 关联', () => {
    const wrapper = mountInput({ hint: '单位秒' })
    const described = wrapper.find('input').attributes('aria-describedby')
    expect(wrapper.find(`#${described}`).text()).toBe('单位秒')
  })

  /** 验证错误状态标记无效属性并以 alert 角色播报。 */
  it('error 时标 aria-invalid 并用 role=alert 播报', () => {
    const wrapper = mountInput({ error: '超出量程' })
    expect(wrapper.find('input').attributes('aria-invalid')).toBe('true')
    expect(wrapper.find('[role="alert"]').text()).toBe('超出量程')
  })

  /** 验证必填属性透传并显示星号标记。 */
  it('required 透到原生属性并标星', () => {
    const wrapper = mountInput({ label: '周期', required: true })
    expect(wrapper.find('input').attributes('required')).toBeDefined()
    expect(wrapper.find('.dt-field__required').exists()).toBe(true)
  })

  /** 验证禁用状态同步原生属性与修饰类。 */
  it('disabled 时禁用输入且加修饰类', () => {
    const wrapper = mountInput({ modelValue: 1, disabled: true })
    expect(wrapper.find('input').attributes('disabled')).toBe('')
    expect(wrapper.find('.dt-number').classes()).toContain(
      'dt-number--disabled',
    )
  })

  /** 验证占位符透传至内部原生输入框。 */
  it('placeholder 经 $attrs 落到 input 而不是外层', () => {
    const wrapper = mount(DtNumberInput, { attrs: { placeholder: '不限' } })
    expect(wrapper.find('input').attributes('placeholder')).toBe('不限')
  })

  /** 验证不同尺寸档位应用对应样式类。 */
  it.each(['sm', 'md', 'lg'] as const)('size=%s 落到档位类上', (size) => {
    const wrapper = mountInput({ modelValue: 1, size })
    expect(wrapper.find('.dt-number').classes()).toContain(`dt-number--${size}`)
  })
})
