/** @fileoverview DtColorInput 的取值预览、取色器同步、色板预设与表单外壳契约测试。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { nextTick } from 'vue'

import DtColorInput from '../../../src/components/DtColorInput/DtColorInput.vue'

/** DtColorInput 组件属性类型。 */
type ColorProps = InstanceType<typeof DtColorInput>['$props']

/**
 * 挂载 DtColorInput 组件到文档体供交互断言。
 * @param props 可选的组件属性覆写
 */
function mountColor(props: Partial<ColorProps> = {}) {
  return mount(DtColorInput, {
    props: { modelValue: '#00cefc', ...props },
    attachTo: document.body,
  })
}

/**
 * 获取原生颜色输入元素包装器。
 * @param wrapper 已挂载的组件包装器
 */
function nativePicker<T extends Element = Element>(
  wrapper: ReturnType<typeof mountColor>,
) {
  return wrapper.get<T>('input[type="color"]')
}

/** 验证色值预览、取色器初值与语义胶囊编辑切换行为。 */
describe('DtColorInput 取值', () => {
  /** 验证色块预览使用当前色值。 */
  it('色块按当前值预览', () => {
    const wrapper = mountColor({ modelValue: '#00cefc' })
    expect(wrapper.find('.dt-color__chip').attributes('style')).toContain(
      '#00cefc',
    )
    wrapper.unmount()
  })

  /** 验证裸 CSS 变量名在预览时补全 var() 包裹。 */
  it('裸 token 预览时补成 var()', () => {
    const wrapper = mountColor({ modelValue: '--accent-primary' })
    expect(wrapper.find('.dt-color__chip').attributes('style')).toContain(
      'var(--accent-primary)',
    )
    wrapper.unmount()
  })

  /** 验证空值预览为透明色。 */
  it('空值预览成透明，而不是黑块', () => {
    const wrapper = mountColor({ modelValue: '' })
    expect(wrapper.find('.dt-color__chip').attributes('style')).toContain(
      'transparent',
    )
    wrapper.unmount()
  })

  /** 验证原生取色器初值取解析后的六位十六进制色值。 */
  it('取色器初值取当前值解析出的 hex', () => {
    const wrapper = mountColor({ modelValue: '#abc' })
    expect(nativePicker(wrapper).element).toHaveProperty('value', '#aabbcc')
    wrapper.unmount()
  })

  /** 验证无法解析的色值使取色器回退为黑色。 */
  it('⚠ 解析不出时用中性黑开场，不用主题色冒充当前值', () => {
    const wrapper = mountColor({ modelValue: 'not-a-color' })
    expect(nativePicker(wrapper).element).toHaveProperty('value', '#000000')
    wrapper.unmount()
  })

  /** 验证原生取色器输入后发出选中的十六进制色值。 */
  it('取色器选色后 emit 选中的 hex', async () => {
    const wrapper = mountColor()
    const picker = nativePicker<HTMLInputElement>(wrapper)
    picker.element.value = '#ff0000'
    await picker.trigger('input')
    expect(wrapper.emitted('update:modelValue')).toEqual([['#ff0000']])
    wrapper.unmount()
  })

  /** 验证文本框修改时原样发出用户输入内容。 */
  it('文本框改值直接 emit 原文，不替用户规范化', async () => {
    const wrapper = mountColor({ modelValue: '#00cefc' })
    await wrapper.find('input[type="text"]').setValue('--accent-primary')
    expect(wrapper.emitted('update:modelValue')).toEqual([['--accent-primary']])
    wrapper.unmount()
  })

  /** 验证文本框根据标签生成对应可读名称。 */
  it.each([
    [{ label: '填充色' }, '填充色取值'],
    [{}, '颜色取值'],
  ] as const)('文本框有自己的可读名称 %j', (props, name) => {
    const wrapper = mountColor({ ...props, allowText: true })
    expect(wrapper.get('.dt-color__text input').attributes('aria-label')).toBe(
      name,
    )
    wrapper.unmount()
  })

  /** 验证文本框支持自定义占位提示文本。 */
  it.each([
    [undefined, '#RRGGBB / 变量'],
    ['填入页面品牌色', '填入页面品牌色'],
  ])('占位文本支持页面自定义 %s', (placeholder, expected) => {
    const wrapper = mountColor({ modelValue: '', placeholder })
    expect(wrapper.get('.dt-color__text input').attributes('placeholder')).toBe(
      expected,
    )
    wrapper.unmount()
  })

  /** 验证关闭文本输入时仅保留取色器。 */
  it('allowText=false 时只剩色块', () => {
    const wrapper = mountColor({ allowText: false })
    expect(wrapper.find('input[type="text"]').exists()).toBe(false)
    expect(wrapper.find('input[type="color"]').exists()).toBe(true)
    wrapper.unmount()
  })

  /** 验证主题变量与 color-mix 默认显示语义胶囊且点击后可编辑原值。 */
  it('主题变量与 color-mix 默认显示语义胶囊，点击可切回原值输入框', async () => {
    const raw = 'color-mix(in srgb, var(--accent-primary) 8%, transparent)'
    const wrapper = mountColor({ modelValue: raw, label: '边框色' })
    const pill = wrapper.get('[data-test="color-token-pill"]')

    expect(pill.text()).toContain('主题强调色 · 8%')
    expect(pill.attributes('title')).toContain(raw)
    expect(wrapper.find('input[type="text"]').exists()).toBe(false)

    await pill.trigger('click')
    const input = wrapper.get<HTMLInputElement>('input[type="text"]')
    expect(input.element.value).toBe(raw)

    await input.trigger('blur')
    expect(wrapper.find('[data-test="color-token-pill"]').exists()).toBe(true)
    wrapper.unmount()
  })

  /** 验证禁用状态下点击语义胶囊不会切换为编辑模式。 */
  it('disabled 时点击语义胶囊不进入编辑态', async () => {
    const wrapper = mountColor({
      modelValue: 'var(--accent-primary)',
      disabled: true,
    })
    wrapper
      .get('[data-test="color-token-pill"]')
      .element.dispatchEvent(new Event('click'))
    await nextTick()
    expect(wrapper.find('input[type="text"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

/** 验证色板预设渲染、选择与无障碍属性。 */
describe('DtColorInput 色板', () => {
  const SWATCHES = ['#00cefc', '--state-danger']

  /** 验证未提供色板时不渲染预设区域。 */
  it('不给色板时不渲染那一行', () => {
    const wrapper = mountColor()
    expect(wrapper.find('.dt-color__presets').exists()).toBe(false)
    wrapper.unmount()
  })

  /** 验证空色板数组不渲染预设区域。 */
  it('空数组同样不渲染', () => {
    const wrapper = mountColor({ swatches: [] })
    expect(wrapper.find('.dt-color__presets').exists()).toBe(false)
    wrapper.unmount()
  })

  /** 验证每个预设项渲染为一个按钮。 */
  it('每个预设渲染一个按钮', () => {
    const wrapper = mountColor({ swatches: SWATCHES })
    expect(wrapper.findAll('.dt-color__preset')).toHaveLength(2)
    wrapper.unmount()
  })

  /** 验证点击预设时原样发出预设值。 */
  it('点预设 emit 它的原始规格，token 不被解析成 hex', async () => {
    const wrapper = mountColor({ swatches: SWATCHES })
    await wrapper.findAll('.dt-color__preset')[1]?.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([['--state-danger']])
    wrapper.unmount()
  })

  /** 验证匹配当前值的预设按钮标记 aria-pressed。 */
  it('当前值命中的预设标 aria-pressed', () => {
    const wrapper = mountColor({ modelValue: '#00cefc', swatches: SWATCHES })
    const pressed = wrapper
      .findAll('.dt-color__preset')
      .map((preset) => preset.attributes('aria-pressed'))
    expect(pressed).toEqual(['true', 'false'])
    wrapper.unmount()
  })

  /** 验证预设命中比对忽略首尾空白。 */
  it('比对忽略首尾空白，免得看着一样却不高亮', () => {
    const wrapper = mountColor({ modelValue: ' #00cefc ', swatches: SWATCHES })
    expect(
      wrapper.findAll('.dt-color__preset')[0]?.attributes('aria-pressed'),
    ).toBe('true')
    wrapper.unmount()
  })

  /** 验证每个预设按钮都具备可读名称。 */
  it('每个预设都有可读名称，否则读屏只听得到一串按钮', () => {
    const wrapper = mountColor({ swatches: SWATCHES })
    const labels = wrapper
      .findAll('.dt-color__preset')
      .map((preset) => preset.attributes('aria-label'))
    expect(labels).toEqual(SWATCHES)
    wrapper.unmount()
  })
})

/** 验证禁用状态阻断与表单标签、提示、错误及尺寸契约。 */
describe('DtColorInput 禁用与外壳', () => {
  /** 验证禁用时原生取色器与预设按钮均被禁用。 */
  it('disabled 时取色器与预设都禁用', () => {
    const wrapper = mountColor({ disabled: true, swatches: ['#00cefc'] })
    expect(nativePicker(wrapper).attributes('disabled')).toBe('')
    expect(wrapper.find('.dt-color__preset').attributes('disabled')).toBe('')
    wrapper.unmount()
  })

  /** 验证禁用时程序触发的选色事件不会发出更新。 */
  it('⚠ disabled 时程序派发的选色也不 emit', async () => {
    const wrapper = mountColor({ disabled: true })
    nativePicker(wrapper).element.dispatchEvent(new Event('input'))
    await nextTick()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证禁用时程序触发的预设点击不会发出更新。 */
  it('⚠ disabled 时程序派发的预设点击也不 emit', async () => {
    const wrapper = mountColor({ disabled: true, swatches: ['#00cefc'] })
    wrapper.find('.dt-color__preset').element.dispatchEvent(new Event('click'))
    await nextTick()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证 label 元素通过 for 与取色器 id 关联。 */
  it('label 与取色器通过 id 关联', () => {
    const wrapper = mountColor({ label: '主色' })
    const id = nativePicker(wrapper).attributes('id')
    expect(wrapper.find('label[for]').attributes('for')).toBe(id)
    wrapper.unmount()
  })

  /** 验证无可见标签时取色器仍具有默认可读名称。 */
  it('无 label 时取色器仍有可读名称', () => {
    const wrapper = mountColor()
    expect(nativePicker(wrapper).attributes('aria-label')).toBe('颜色')
    wrapper.unmount()
  })

  /** 验证提示信息通过 aria-describedby 关联。 */
  it('hint 经 aria-describedby 关联', () => {
    const wrapper = mountColor({ hint: '支持 token' })
    const described = nativePicker(wrapper).attributes('aria-describedby')
    expect(wrapper.find(`#${described}`).text()).toBe('支持 token')
    wrapper.unmount()
  })

  /** 验证错误状态标红并使用 alert 角色播报错误信息。 */
  it('error 时色块标红并用 role=alert 播报', () => {
    const wrapper = mountColor({ error: '颜色不合法' })
    expect(wrapper.find('.dt-color__swatch').classes()).toContain(
      'dt-color__swatch--invalid',
    )
    expect(wrapper.find('[role="alert"]').text()).toBe('颜色不合法')
    wrapper.unmount()
  })

  /** 验证各 size 属性映射到对应档位类名。 */
  it.each(['sm', 'md', 'lg'] as const)('size=%s 落到档位类上', (size) => {
    const wrapper = mountColor({ size })
    expect(wrapper.find('.dt-color').classes()).toContain(`dt-color--${size}`)
    wrapper.unmount()
  })
})
