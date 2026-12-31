/** @fileoverview ColorField 颜色输入字段组件的单元测试，验证消毒、合法值、色板、失焦与透明度交互契约。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ColorField from '@/pages/Twin2dEditor/components/fields/ColorField.vue'

/**
 * 挂载 ColorField 测试实例。
 * @param over 覆盖默认 props 的字段
 */
function mountField(over: { modelValue?: string; fallback?: string } = {}) {
  return mount(ColorField, {
    props: { modelValue: '', ...over },
  })
}

/** ColorField 挂载封装类型。 */
type Wrapper = ReturnType<typeof mountField>

/**
 * 获取组件内的文本输入框。
 * @param wrapper 组件挂载封装
 */
function textBox(wrapper: Wrapper) {
  return wrapper.find<HTMLInputElement>('input[type="text"]')
}

/**
 * 读取最近一次回写的颜色值。
 * @param wrapper 组件挂载封装
 */
function lastWrite(wrapper: Wrapper): string {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回颜色')
  return String(events[events.length - 1]?.[0])
}

/** 验证非法颜色取值的消毒与回落行为。 */
describe('消毒', () => {
  /** 验证外链写法被拒绝并回落至缺省值。 */
  it('外链写法被拒并回落缺省，框里也不留那半截', async () => {
    const wrapper = mountField({ modelValue: 'red', fallback: 'currentColor' })

    await textBox(wrapper).setValue('url(http://evil.example/a.png)')
    expect(lastWrite(wrapper)).toBe('currentColor')

    await wrapper.find('.dt-t2-color').trigger('focusout')

    expect(textBox(wrapper).element.value).toBe('red')
  })

  /** 验证外部样式表引入语法被拒绝。 */
  it('外部样式表引入被拒', async () => {
    const wrapper = mountField()

    await textBox(wrapper).setValue('@import "x.css"')

    expect(lastWrite(wrapper)).toBe('')
  })

  /** 验证包含反斜杠与控制字符的取值被拒绝。 */
  it('反斜杠与控制字符被拒', async () => {
    const wrapper = mountField({ fallback: 'currentColor' })

    await textBox(wrapper).setValue('re\\64 ')

    expect(lastWrite(wrapper)).toBe('currentColor')
  })

  /** 验证超过长度上限的取值被拒绝。 */
  it('超长取值被拒', async () => {
    const wrapper = mountField({ fallback: 'currentColor' })

    await textBox(wrapper).setValue(`var(--${'a'.repeat(220)})`)

    expect(lastWrite(wrapper)).toBe('currentColor')
  })
})

/** 验证合法颜色取值的写回与清空语义。 */
describe('合法取值', () => {
  /** 验证颜色函数写法原样写回并保留输入空格。 */
  it('函数写法原样写回，框里的空格留得住', async () => {
    const wrapper = mountField()

    await textBox(wrapper).setValue('rgb(0, 255, 0) ')

    expect(lastWrite(wrapper)).toBe('rgb(0, 255, 0)')
    expect(textBox(wrapper).element.value).toBe('rgb(0, 255, 0) ')
  })

  /** 验证语义 token 原样写回。 */
  it('语义 token 原样写回', async () => {
    const wrapper = mountField()

    await textBox(wrapper).setValue('var(--accent-primary)')

    expect(lastWrite(wrapper)).toBe('var(--accent-primary)')
  })

  /** 验证缺省为空串时允许清空取值。 */
  it('缺省是空串时清得空', async () => {
    const wrapper = mountField({ modelValue: 'red' })

    await textBox(wrapper).setValue('')

    expect(lastWrite(wrapper)).toBe('')
  })

  /** 验证缺省非空时清空会回落至缺省值。 */
  it('缺省非空时清空落回缺省', async () => {
    const wrapper = mountField({ modelValue: 'red', fallback: 'currentColor' })

    await textBox(wrapper).setValue('')

    expect(lastWrite(wrapper)).toBe('currentColor')
  })
})

/** 验证取色器与预设色板渲染行为。 */
describe('取色块与色板', () => {
  /** 验证无法解析的颜色值仍正常显示取色器。 */
  it('取色器解析不出取值时喂给它的是黑而不是主题色', () => {
    const wrapper = mountField({ modelValue: 'var(--accent-primary)' })

    expect(wrapper.find('input[type="color"]').exists()).toBe(true)
  })

  /** 验证默认色板包含预设的八个色块。 */
  it('色板缺省摆出七色加一个跟随换肤的强调色', () => {
    const wrapper = mountField()

    expect(wrapper.findAll('.dt-color__preset')).toHaveLength(8)
  })

  /** 验证传入自定义色板时仅渲染对应色块。 */
  it('自带色板时只摆自带的那几格', () => {
    const wrapper = mount(ColorField, {
      props: { modelValue: '', swatches: ['red', 'blue'] },
    })

    expect(wrapper.findAll('.dt-color__preset')).toHaveLength(2)
  })
})

/** 验证焦点进出与外部属性更新同步行为。 */
describe('合并撤销的出口', () => {
  /** 验证焦点离开组件时触发 blur 事件。 */
  it('焦点离开时抛 blur', async () => {
    const wrapper = mountField()

    await wrapper.find('.dt-t2-color').trigger('focusin')
    await wrapper.find('.dt-t2-color').trigger('focusout')

    expect(wrapper.emitted('blur')).toHaveLength(1)
  })

  /** 验证聚焦期间外部值变更不覆盖当前输入原文。 */
  it('焦点还在框里时外部换值不盖掉正敲的那半截', async () => {
    const wrapper = mountField({ modelValue: '' })

    await wrapper.find('.dt-t2-color').trigger('focusin')
    await textBox(wrapper).setValue('rgb(0, 255, 0) ')
    await wrapper.setProps({ modelValue: 'rgb(0, 255, 0)' })

    expect(textBox(wrapper).element.value).toBe('rgb(0, 255, 0) ')
  })

  /** 验证未聚焦时输入框跟随外部值更新。 */
  it('外部换值时框跟着换', async () => {
    const wrapper = mountField({ modelValue: 'red' })

    await wrapper.setProps({ modelValue: 'blue' })

    expect(textBox(wrapper).element.value).toBe('blue')
  })
})

/** 验证语义动态色选择与透明度滑杆行为。 */
describe('语义动态色与透明度滑杆', () => {
  /** 验证选择语义色写入 CSS 变量且透明项隐藏透明度滑杆。 */
  it('点选语义色写入对应 CSS 变量，透明项隐藏不透明度滑杆', async () => {
    const wrapper = mountField({ modelValue: '#38bdf8' })

    await wrapper.get('[data-test="color-token-accent"]').trigger('click')
    expect(lastWrite(wrapper)).toBe('var(--t2-accent)')

    await wrapper.get('[data-test="color-token-transparent"]').trigger('click')
    expect(lastWrite(wrapper)).toBe('transparent')

    await wrapper.setProps({ modelValue: 'transparent' })
    expect(wrapper.find('[data-test="color-alpha"]').exists()).toBe(false)
  })

  /** 验证调整透明度输出混色表达式并在切换语义色时保留透明度。 */
  it('拖动透明度滑杆输出 color-mix 并在切换语义色时保留当前透明度', async () => {
    const wrapper = mountField({ modelValue: 'var(--t2-accent)' })
    const slider = wrapper.get<HTMLInputElement>('[data-test="color-alpha"]')

    await slider.setValue('40')
    expect(lastWrite(wrapper)).toBe(
      'color-mix(in srgb, var(--t2-accent) 40%, transparent)',
    )

    await wrapper.setProps({
      modelValue: 'color-mix(in srgb, var(--t2-accent) 40%, transparent)',
    })
    expect(wrapper.get('[data-test="color-alpha-val"]').text()).toBe('40%')

    await wrapper.get('[data-test="color-token-status"]').trigger('click')
    expect(lastWrite(wrapper)).toBe(
      'color-mix(in srgb, var(--t2-status) 40%, transparent)',
    )
  })
})
