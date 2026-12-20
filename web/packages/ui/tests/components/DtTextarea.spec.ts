/** @fileoverview 验证多行文本域组件的受控值、字数统计、自适应高度与外壳契约。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import DtTextarea from '../../src/components/DtTextarea/DtTextarea.vue'

/**
 * 为指定文本域节点模拟内容高度读取值。
 * @param node 目标文本域节点。
 * @param height 模拟的内容高度。
 */
function stubScrollHeight(node: HTMLTextAreaElement, height: number): void {
  Object.defineProperty(node, 'scrollHeight', {
    configurable: true,
    get: () => height,
  })
}

/**
 * 在元素原型上临时模拟内容高度读取值并返回恢复回调。
 * @param height 模拟的内容高度。
 */
function stubPrototypeScrollHeight(height: number): () => void {
  const owner = HTMLElement.prototype
  const original = Object.getOwnPropertyDescriptor(owner, 'scrollHeight')
  Object.defineProperty(owner, 'scrollHeight', {
    configurable: true,
    get: () => height,
  })
  return () => {
    if (original === undefined) Reflect.deleteProperty(owner, 'scrollHeight')
    else Object.defineProperty(owner, 'scrollHeight', original)
  }
}

/** 校验文本域的受控输入值与输入法组合提交行为。 */
describe('DtTextarea 取值', () => {
  /** 验证文本域显示受控属性值。 */
  it('渲染受控值', () => {
    const wrapper = mount(DtTextarea, { props: { modelValue: 'abc' } })
    expect(wrapper.find('textarea').element.value).toBe('abc')
  })

  /** 验证输入内容时派发更新事件。 */
  it('输入时 emit update:modelValue', async () => {
    const wrapper = mount(DtTextarea)
    await wrapper.find('textarea').setValue('x')
    expect(wrapper.emitted('update:modelValue')).toEqual([['x']])
  })

  /** 验证组合输入期间延迟派发并在结束时提交最终值。 */
  it('IME 组合期间不 emit，组合结束才 emit 最终值', async () => {
    const wrapper = mount(DtTextarea)
    const textarea = wrapper.find('textarea')
    await textarea.trigger('compositionstart')
    await textarea.setValue('ni')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    await textarea.trigger('compositionend')
    expect(wrapper.emitted('update:modelValue')).toEqual([['ni']])
  })

  /** 验证未传入值时默认显示空字符串。 */
  it('缺省值是空串，不是 undefined', () => {
    const wrapper = mount(DtTextarea)
    expect(wrapper.find('textarea').element.value).toBe('')
  })
})

/** 校验文本域的字符计数、超限提示与实时播报契约。 */
describe('DtTextarea 字数', () => {
  /** 验证提供长度上限时展示已用字数与上限。 */
  it('给了 maxlength 才显示「已用 / 上限」', () => {
    const wrapper = mount(DtTextarea, {
      props: { modelValue: 'abc', maxlength: 10 },
    })
    expect(wrapper.find('.dt-textarea__count').text()).toBe('3 / 10')
  })

  /** 验证字数统计渲染在输入框容器外部。 */
  it('计数排在输入框外面，不压在原生拖拽把手上', () => {
    const wrapper = mount(DtTextarea, {
      props: { modelValue: 'abc', maxlength: 10 },
    })
    expect(wrapper.find('.dt-textarea .dt-textarea__count').exists()).toBe(
      false,
    )
    expect(wrapper.find('.dt-textarea__count').exists()).toBe(true)
  })

  /** 验证未提供长度上限时不渲染字数统计。 */
  it('没给 maxlength 时不显示计数', () => {
    const wrapper = mount(DtTextarea, { props: { modelValue: 'abc' } })
    expect(wrapper.find('.dt-textarea__count').exists()).toBe(false)
  })

  /** 验证内容超限时显示实际字数并应用超限样式。 */
  it('内容超过上限时照实显示已用数并标成超限', () => {
    const wrapper = mount(DtTextarea, {
      props: { modelValue: 'abcdef', maxlength: 3 },
    })
    const count = wrapper.find('.dt-textarea__count')
    expect(count.text()).toBe('6 / 3')
    expect(count.classes()).toContain('dt-textarea__count--over')
  })

  /** 验证非有限长度上限时不显示字数统计。 */
  it('非有限的 maxlength 不显示计数', () => {
    const wrapper = mount(DtTextarea, {
      props: { modelValue: 'abc', maxlength: Number.NaN },
    })
    expect(wrapper.find('.dt-textarea__count').exists()).toBe(false)
  })

  /** 验证可视计数文本对辅助技术隐藏。 */
  it('计数对读屏隐藏，避免与 live 区读两遍', () => {
    const wrapper = mount(DtTextarea, { props: { maxlength: 10 } })
    expect(wrapper.find('.dt-textarea__count').attributes('aria-hidden')).toBe(
      'true',
    )
  })

  /** 验证接近长度上限时播报剩余可用字数。 */
  it('逼近上限时才播报剩余字数', () => {
    const wrapper = mount(DtTextarea, {
      props: { modelValue: 'abc', maxlength: 10 },
    })
    expect(wrapper.find('.dt-textarea__live').text()).toBe('还剩 7 个字符')
  })

  /** 验证远离长度上限时实时播报区保持为空。 */
  it('离上限还远时 live 区留空，不每敲一下就朗读', () => {
    const wrapper = mount(DtTextarea, {
      props: { modelValue: '', maxlength: 500 },
    })
    expect(wrapper.find('.dt-textarea__live').text()).toBe('')
  })

  /** 验证长度上限属性透传到原生文本域。 */
  it('maxlength 透到原生属性，由浏览器兜住硬上限', () => {
    const wrapper = mount(DtTextarea, { props: { maxlength: 10 } })
    expect(wrapper.find('textarea').attributes('maxlength')).toBe('10')
  })
})

/** 校验文本域自适应高度开关、收缩与样式契约。 */
describe('DtTextarea autosize', () => {
  /** 验证启用自适应高度后挂载即匹配内容高度。 */
  it('挂载即按内容高度撑开', () => {
    const restore = stubPrototypeScrollHeight(88)
    try {
      const wrapper = mount(DtTextarea, {
        props: { autosize: true, modelValue: 'a' },
      })
      expect(wrapper.find('textarea').element.style.height).toBe('88px')
      wrapper.unmount()
    } finally {
      restore()
    }
  })

  /** 验证内容减少后自适应高度能够正确收缩。 */
  it('内容变短时先置 auto 再量，能收回去', async () => {
    const wrapper = mount(DtTextarea, {
      props: { autosize: true, modelValue: 'aaa' },
      attachTo: document.body,
    })
    const node = wrapper.find('textarea').element
    stubScrollHeight(node, 120)
    await wrapper.setProps({ modelValue: 'aaaa' })
    expect(node.style.height).toBe('120px')
    stubScrollHeight(node, 40)
    await wrapper.setProps({ modelValue: 'a' })
    expect(node.style.height).toBe('40px')
    wrapper.unmount()
  })

  /** 验证关闭自适应高度后清除内联高度。 */
  it('关掉 autosize 会清掉行内高度，让 rows 重新说了算', async () => {
    const wrapper = mount(DtTextarea, {
      props: { autosize: true, modelValue: 'a' },
      attachTo: document.body,
    })
    const node = wrapper.find('textarea').element
    stubScrollHeight(node, 120)
    await wrapper.setProps({ modelValue: 'ab' })
    expect(node.style.height).toBe('120px')
    await wrapper.setProps({ autosize: false })
    expect(node.style.height).toBe('')
    wrapper.unmount()
  })

  /** 验证输入内容时立即更新文本域高度。 */
  it('键入时立刻重量高度，不等父组件回写', async () => {
    const wrapper = mount(DtTextarea, {
      props: { autosize: true },
      attachTo: document.body,
    })
    const textarea = wrapper.find('textarea')
    stubScrollHeight(textarea.element, 72)
    await textarea.setValue('多行\n文本')
    expect(textarea.element.style.height).toBe('72px')
    wrapper.unmount()
  })

  /** 验证运行时开启自适应高度后立即同步高度。 */
  it('中途打开 autosize 会立刻按内容量一次高度', async () => {
    const wrapper = mount(DtTextarea, {
      props: { modelValue: 'a' },
      attachTo: document.body,
    })
    const node = wrapper.find('textarea').element
    stubScrollHeight(node, 64)
    await wrapper.setProps({ autosize: true })
    expect(node.style.height).toBe('64px')
    wrapper.unmount()
  })

  /** 验证未开启自适应高度时不修改内联高度。 */
  it('不开 autosize 时不碰高度', async () => {
    const wrapper = mount(DtTextarea, { attachTo: document.body })
    const node = wrapper.find('textarea').element
    stubScrollHeight(node, 120)
    await wrapper.setProps({ modelValue: 'a' })
    expect(node.style.height).toBe('')
    wrapper.unmount()
  })

  /** 验证开启自适应高度时应用对应样式类。 */
  it('开着 autosize 时加修饰类，去掉手动拖拽把手', () => {
    const wrapper = mount(DtTextarea, { props: { autosize: true } })
    expect(wrapper.find('.dt-textarea').classes()).toContain(
      'dt-textarea--autosize',
    )
  })
})

/** 校验文本域标签、提示、错误状态、属性透传与外观样式契约。 */
describe('DtTextarea 外壳', () => {
  /** 验证标签与文本域建立关联。 */
  it('label 与文本域通过 id 关联', () => {
    const wrapper = mount(DtTextarea, { props: { label: '备注' } })
    const id = wrapper.find('textarea').attributes('id')
    expect(wrapper.find('label').attributes('for')).toBe(id)
  })

  /** 验证提示信息与文本域建立描述关联。 */
  it('hint 经 aria-describedby 关联', () => {
    const wrapper = mount(DtTextarea, { props: { hint: '选填' } })
    const described = wrapper.find('textarea').attributes('aria-describedby')
    expect(wrapper.find(`#${described}`).text()).toBe('选填')
  })

  /** 验证错误状态标注无效语义并播报错误文案。 */
  it('error 时标 aria-invalid 并用 role=alert 播报', () => {
    const wrapper = mount(DtTextarea, { props: { error: '不能为空' } })
    expect(wrapper.find('textarea').attributes('aria-invalid')).toBe('true')
    expect(wrapper.find('[role="alert"]').text()).toBe('不能为空')
  })

  /** 验证禁用态设置原生禁用并添加禁用样式类。 */
  it('disabled 时禁用且加修饰类', () => {
    const wrapper = mount(DtTextarea, { props: { disabled: true } })
    expect(wrapper.find('textarea').attributes('disabled')).toBe('')
    expect(wrapper.find('.dt-textarea').classes()).toContain(
      'dt-textarea--disabled',
    )
  })

  /** 验证必填属性透传至原生控件并显示必填标识。 */
  it('required 透到原生属性并标星', () => {
    const wrapper = mount(DtTextarea, {
      props: { label: '备注', required: true },
    })
    expect(wrapper.find('textarea').attributes('required')).toBeDefined()
    expect(wrapper.find('.dt-field__required').exists()).toBe(true)
  })

  /** 验证常规文本域属性经透传落到原生元素。 */
  it('rows / placeholder / readonly 经 $attrs 透传', () => {
    const wrapper = mount(DtTextarea, {
      attrs: { rows: 6, placeholder: '请输入', readonly: true },
    })
    const textarea = wrapper.find('textarea')
    expect(textarea.attributes('rows')).toBe('6')
    expect(textarea.attributes('placeholder')).toBe('请输入')
    expect(textarea.attributes('readonly')).toBeDefined()
  })

  /** 验证尺寸选项映射为对应样式类。 */
  it.each(['sm', 'md', 'lg'] as const)('size=%s 落到档位类上', (size) => {
    const wrapper = mount(DtTextarea, { props: { size } })
    expect(wrapper.find('.dt-textarea').classes()).toContain(
      `dt-textarea--${size}`,
    )
  })

  /** 验证等宽选项应用等宽字体样式类。 */
  it('mono 时加修饰类，供等宽字体对齐缩进', () => {
    const wrapper = mount(DtTextarea, { props: { mono: true } })
    expect(wrapper.find('.dt-textarea').classes()).toContain(
      'dt-textarea--mono',
    )
  })
})
