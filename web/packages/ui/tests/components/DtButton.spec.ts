/** @fileoverview DtButton 的属性、插槽、开关语义与微型档位契约测试。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import DtButton from '../../src/components/DtButton/DtButton.vue'

/** 验证 DtButton 的基础属性、状态与插槽行为。 */
describe('DtButton', () => {
  /** 验证默认渲染的按钮类型、样式档位与文本内容。 */
  it('默认渲染 solid / primary / sm 的 button', () => {
    const wrapper = mount(DtButton, { slots: { default: '确定' } })
    const button = wrapper.find('button')
    expect(button.attributes('type')).toBe('button')
    expect(button.classes()).toContain('dt-btn--solid')
    expect(button.classes()).toContain('dt-btn--sm')
    expect(button.text()).toBe('确定')
  })

  /** 验证各 variant 属性生成对应的修饰类。 */
  it.each(['solid', 'soft', 'ghost', 'outline'] as const)(
    'variant=%s 落到修饰类上',
    (variant) => {
      const wrapper = mount(DtButton, { props: { variant } })
      expect(wrapper.find('button').classes()).toContain(`dt-btn--${variant}`)
    },
  )

  /** 验证各 size 属性生成对应的尺寸类。 */
  it.each(['sm', 'md', 'lg'] as const)('size=%s 落到档位类上', (size) => {
    const wrapper = mount(DtButton, { props: { size } })
    expect(wrapper.find('button').classes()).toContain(`dt-btn--${size}`)
  })

  /** 验证 intent 属性切换局部强调色变量。 */
  it('intent 换掉局部强调色变量', () => {
    const wrapper = mount(DtButton, { props: { intent: 'danger' } })
    expect(wrapper.find('button').attributes('style')).toContain(
      '--state-danger',
    )
  })

  /** 验证危险语义绑定独立的实心底色与文字颜色变量。 */
  it('危险按钮分别绑定实心底、实心底文字和表面文字', () => {
    const wrapper = mount(DtButton, { props: { intent: 'danger' } })
    const { style } = wrapper.get('button').element
    expect(style.getPropertyValue('--_a')).toBe('var(--state-danger)')
    expect(style.getPropertyValue('--_on')).toBe('var(--text-on-emphasis)')
    expect(style.getPropertyValue('--_foreground')).toBe(
      'var(--state-danger-on-surface)',
    )
  })

  /** 验证 neutral 与彩色语义的染色三元组绑定规则。 */
  it('neutral 的染色三元组取主题强调色，彩色 intent 取自身强调色', () => {
    const neutral = mount(DtButton, {
      props: { variant: 'outline', intent: 'neutral' },
    })
    expect(neutral.find('button').attributes('style')).toContain(
      '--_tint-rgb: var(--accent-primary-rgb)',
    )

    const danger = mount(DtButton, {
      props: { variant: 'outline', intent: 'danger' },
    })
    expect(danger.find('button').attributes('style')).toContain(
      '--_tint-rgb: var(--state-danger-rgb)',
    )
  })

  /** 验证 type 属性透传至原生按钮元素。 */
  it('type=submit 透到原生属性上', () => {
    const wrapper = mount(DtButton, { props: { type: 'submit' } })
    expect(wrapper.find('button').attributes('type')).toBe('submit')
  })

  /** 验证 block 属性添加满宽样式类。 */
  it('block 加满宽类', () => {
    const wrapper = mount(DtButton, { props: { block: true } })
    expect(wrapper.find('button').classes()).toContain('dt-btn--block')
  })

  /** 验证禁用状态阻断点击事件触发。 */
  it('disabled 时禁用且不 emit click', async () => {
    const wrapper = mount(DtButton, { props: { disabled: true } })
    await wrapper.find('button').trigger('click')
    expect(wrapper.find('button').attributes('disabled')).toBe('')
    expect(wrapper.emitted('click')).toBeUndefined()
  })

  /** 验证加载状态禁用交互、显示指示器并标记 aria-busy。 */
  it('loading 时自动禁用、出 spinner、标 aria-busy', async () => {
    const wrapper = mount(DtButton, { props: { loading: true } })
    await wrapper.find('button').trigger('click')
    expect(wrapper.find('.dt-btn__spinner').exists()).toBe(true)
    expect(wrapper.find('button').attributes('aria-busy')).toBe('true')
    expect(wrapper.emitted('click')).toBeUndefined()
  })

  /** 验证可用状态下点击触发 click 事件。 */
  it('可用时点击会 emit click', async () => {
    const wrapper = mount(DtButton)
    await wrapper.find('button').trigger('click')
    expect(wrapper.emitted('click')).toHaveLength(1)
  })

  /** 验证前后置图标属性各自渲染对应图标。 */
  it('icon 与 iconRight 各渲染一个图标', () => {
    const wrapper = mount(DtButton, {
      props: { icon: 'user', iconRight: 'arrow-right' },
      slots: { default: '走' },
    })
    expect(wrapper.findAll('svg')).toHaveLength(2)
  })

  /** 验证 leading 插槽覆盖 icon 属性。 */
  it('leading 槽存在时压过 icon prop，不出现两个前置元素', () => {
    const wrapper = mount(DtButton, {
      props: { icon: 'user' },
      slots: { default: '走', leading: '<i class="mine" />' },
    })
    expect(wrapper.find('.mine').exists()).toBe(true)
    expect(wrapper.findAll('svg')).toHaveLength(0)
  })

  /** 验证 trailing 插槽内容正常渲染。 */
  it('trailing 槽渲染在末尾', () => {
    const wrapper = mount(DtButton, {
      slots: { default: '走', trailing: '<i class="tail" />' },
    })
    expect(wrapper.find('.tail').exists()).toBe(true)
  })

  /** 验证纯图标按钮启用正方形图标模式类名。 */
  it('无文字内容时压成正方形图标键', () => {
    const wrapper = mount(DtButton, { props: { icon: 'user' } })
    expect(wrapper.find('button').classes()).toContain('dt-btn--icon-only')
  })

  /** 验证 aria-label 属性透传至按钮元素。 */
  it('aria-label 经 attrs 透传到根 button，图标键才有可访问名称', () => {
    const wrapper = mount(DtButton, {
      props: { icon: 'user' },
      attrs: { 'aria-label': '当前用户' },
    })
    expect(wrapper.find('button').attributes('aria-label')).toBe('当前用户')
  })

  /** 验证加载状态隐藏前后置图标。 */
  it('loading 时不渲染前后置图标，避免与 spinner 并排', () => {
    const wrapper = mount(DtButton, {
      props: { icon: 'user', iconRight: 'arrow-right', loading: true },
    })
    expect(wrapper.findAll('svg')).toHaveLength(0)
  })
})

/** 验证按钮开关语义 pressed 的外观与无障碍契约。 */
describe('开关语义（pressed）', () => {
  /** 验证 pressed 为 true 时呈现按下态样式与属性。 */
  it('pressed=true 是按下态：soft 外观 + primary 强调 + aria-pressed=true', () => {
    const wrapper = mount(DtButton, { props: { pressed: true } })
    const button = wrapper.find('button')
    expect(button.classes()).toContain('dt-btn--soft')
    expect(button.attributes('style')).toContain('--accent-primary')
    expect(button.attributes('aria-pressed')).toBe('true')
  })

  /** 验证 pressed 为 false 时呈现弹起态样式与属性。 */
  it('pressed=false 是弹起态：ghost 外观 + neutral 强调 + aria-pressed=false', () => {
    const wrapper = mount(DtButton, { props: { pressed: false } })
    const button = wrapper.find('button')
    expect(button.classes()).toContain('dt-btn--ghost')
    expect(button.attributes('style')).toContain('--text-secondary')
    expect(button.attributes('aria-pressed')).toBe('false')
  })

  /** 验证指定 pressed 时忽略显式 variant 与 intent 属性。 */
  it('pressed 存在时显式传入的 variant 与 intent 被完全忽略', () => {
    const on = mount(DtButton, {
      props: { pressed: true, variant: 'outline', intent: 'danger' },
    }).find('button')
    expect(on.classes()).toContain('dt-btn--soft')
    expect(on.classes()).not.toContain('dt-btn--outline')
    expect(on.attributes('style')).toContain('--accent-primary')
    expect(on.attributes('style')).not.toContain('--state-danger')

    const off = mount(DtButton, {
      props: { pressed: false, variant: 'solid', intent: 'danger' },
    }).find('button')
    expect(off.classes()).toContain('dt-btn--ghost')
    expect(off.classes()).not.toContain('dt-btn--solid')
    expect(off.attributes('style')).toContain('--text-secondary')
    expect(off.attributes('style')).not.toContain('--state-danger')
  })

  /** 验证未传 pressed 时不设置 aria-pressed 且保留外观配置。 */
  it('不传 pressed 时不落 aria-pressed，外观仍由 variant/intent 决定', () => {
    const button = mount(DtButton, {
      props: { variant: 'outline', intent: 'danger' },
    }).find('button')
    expect(button.attributes('aria-pressed')).toBeUndefined()
    expect(button.classes()).toContain('dt-btn--outline')
    expect(button.attributes('style')).toContain('--state-danger')
  })

  /** 验证开关态按钮点击仍正常触发 click 事件。 */
  it('pressed 态点击照常 emit click，交给上层翻转状态', async () => {
    const wrapper = mount(DtButton, { props: { pressed: true } })
    await wrapper.find('button').trigger('click')
    expect(wrapper.emitted('click')).toHaveLength(1)
  })
})

/** 验证微型 xs 档位按钮的样式、交互与键盘可达性。 */
describe('xs 档', () => {
  /** 验证 xs 档位同时保留基类与档位修饰类。 */
  it('size=xs 落 dt-btn--xs 且保留 dt-btn 基类（焦点环挂在基类上）', () => {
    const button = mount(DtButton, {
      props: { size: 'xs', icon: 'trash' },
    }).find('button')
    expect(button.classes()).toContain('dt-btn')
    expect(button.classes()).toContain('dt-btn--xs')
  })

  /** 验证 xs 档位内嵌图标尺寸为 12px。 */
  it('xs 的内嵌图标压到 12px', () => {
    const svg = mount(DtButton, { props: { size: 'xs', icon: 'trash' } }).find(
      'svg',
    )
    expect(svg.attributes('width')).toBe('12')
    expect(svg.attributes('height')).toBe('12')
  })

  /** 验证无文字的 xs 按钮标记为纯图标模式。 */
  it('无文字时压成正方形图标键', () => {
    const button = mount(DtButton, {
      props: { size: 'xs', icon: 'trash' },
    }).find('button')
    expect(button.classes()).toContain('dt-btn--icon-only')
  })

  /** 验证带文字的 xs 按钮不标记为纯图标模式。 */
  it('带文字时不认作 icon-only，宽度让给文字', () => {
    const button = mount(DtButton, {
      props: { size: 'xs', icon: 'trash' },
      slots: { default: '反转方向' },
    }).find('button')

    expect(button.classes()).toContain('dt-btn--xs')
    expect(button.classes()).not.toContain('dt-btn--icon-only')
    expect(button.text()).toBe('反转方向')
  })

  /** 验证 xs 档位在禁用状态下阻断点击事件。 */
  it('xs 也吃 disabled：禁用且不 emit click', async () => {
    const wrapper = mount(DtButton, {
      props: { size: 'xs', icon: 'trash', disabled: true },
    })
    await wrapper.find('button').trigger('click')
    expect(wrapper.find('button').attributes('disabled')).toBe('')
    expect(wrapper.emitted('click')).toBeUndefined()
  })

  /** 验证 xs 档位按钮支持键盘聚焦且无负 tabindex。 */
  it('xs 键键盘可达：原生 button 不带负 tabindex，focus 拿得到焦点', () => {
    const wrapper = mount(DtButton, {
      props: { size: 'xs', icon: 'trash' },
      attachTo: document.body,
    })
    const element = wrapper.find('button').element
    expect(element.getAttribute('tabindex')).toBeNull()
    element.focus()
    expect(document.activeElement).toBe(element)
    wrapper.unmount()
  })

  /** 验证 xs 与 pressed 组合可正确表达按压态。 */
  it('xs 与 pressed 组合：微型键也能表达按压态', () => {
    const button = mount(DtButton, {
      props: { size: 'xs', icon: 'eye', pressed: true },
    }).find('button')
    expect(button.classes()).toContain('dt-btn--xs')
    expect(button.classes()).toContain('dt-btn--soft')
    expect(button.attributes('aria-pressed')).toBe('true')
  })
})
