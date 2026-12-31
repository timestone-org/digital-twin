/** @fileoverview 单个 DtRadio 组件的选中语义、交互事件、禁用态与键盘聚焦契约测试。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import DtRadio from '../../../src/components/DtRadio/DtRadio.vue'

const base = { value: 'a', checked: false }

/** 验证单个 DtRadio 的语义属性、事件派发、禁用态与样式类名。 */
describe('DtRadio', () => {
  /** 验证根节点使用 radio 角色。 */
  it('以 role=radio 承载语义', () => {
    const wrapper = mount(DtRadio, { props: base })
    expect(wrapper.attributes('role')).toBe('radio')
  })

  /** 验证选中状态正确同步到 aria-checked 属性。 */
  it.each([
    [true, 'true'],
    [false, 'false'],
  ])('checked=%s 时 aria-checked=%s', (checked, expected) => {
    const wrapper = mount(DtRadio, { props: { ...base, checked } })
    expect(wrapper.attributes('aria-checked')).toBe(expected)
  })

  /** 验证点击单选项会发出自身 value。 */
  it('点击 emit 自己的 value', async () => {
    const wrapper = mount(DtRadio, { props: base })
    await wrapper.trigger('click')
    expect(wrapper.emitted('select')).toEqual([['a']])
  })

  /** 验证按下空格或回车键会触发选中事件。 */
  it.each(['space', 'enter'])('%s 键同样选中', async (key) => {
    const wrapper = mount(DtRadio, { props: base })
    await wrapper.trigger(`keydown.${key}`)
    expect(wrapper.emitted('select')).toEqual([['a']])
  })

  /** 验证已选中项再次点击仍会向上发出 select 事件。 */
  it('已选中的再点一次仍照实 emit，由组去判重', async () => {
    const wrapper = mount(DtRadio, { props: { ...base, checked: true } })
    await wrapper.trigger('click')
    expect(wrapper.emitted('select')).toEqual([['a']])
  })

  /** 验证禁用状态下点击与按键均不触发选中事件。 */
  it('disabled 时点击与按键都不 emit', async () => {
    const wrapper = mount(DtRadio, { props: { ...base, disabled: true } })
    await wrapper.trigger('click')
    await wrapper.trigger('keydown.space')
    expect(wrapper.emitted('select')).toBeUndefined()
  })

  /** 验证禁用状态下移出 Tab 顺序并标记 aria-disabled。 */
  it('disabled 时退出 Tab 序并标 aria-disabled', () => {
    const wrapper = mount(DtRadio, {
      props: { ...base, disabled: true, tabindex: 0 },
    })
    expect(wrapper.attributes('tabindex')).toBe('-1')
    expect(wrapper.attributes('aria-disabled')).toBe('true')
  })

  /** 验证可用状态下 tabindex 沿用外部传入值。 */
  it('可用时 tabindex 由组下发', () => {
    const wrapper = mount(DtRadio, { props: { ...base, tabindex: -1 } })
    expect(wrapper.attributes('tabindex')).toBe('-1')
  })

  /** 验证传入 label 时正确渲染标签文本。 */
  it('label 渲染在圆点右侧', () => {
    const wrapper = mount(DtRadio, { props: { ...base, label: '按天' } })
    expect(wrapper.find('.dt-radio__label').text()).toBe('按天')
  })

  /** 验证未传入 label 时不渲染标签节点。 */
  it('无 label 时不留空的文字节点', () => {
    const wrapper = mount(DtRadio, { props: base })
    expect(wrapper.find('.dt-radio__label').exists()).toBe(false)
  })

  /** 验证单选圆点对辅助技术隐藏。 */
  it('圆点对读屏隐藏，名称由 label 给', () => {
    const wrapper = mount(DtRadio, { props: { ...base, label: '按天' } })
    expect(wrapper.find('.dt-radio__dot').attributes('aria-hidden')).toBe(
      'true',
    )
  })

  /** 验证不同尺寸档位对应正确的修饰类名。 */
  it.each(['sm', 'md', 'lg'] as const)('size=%s 落到档位类上', (size) => {
    const wrapper = mount(DtRadio, { props: { ...base, size } })
    expect(wrapper.classes()).toContain(`dt-radio--${size}`)
  })

  /** 验证选中状态添加对应修饰类名。 */
  it('选中时加修饰类，供圆心撑开', () => {
    const wrapper = mount(DtRadio, { props: { ...base, checked: true } })
    expect(wrapper.classes()).toContain('dt-radio--checked')
  })

  /** 验证根节点支持通过编程方式获取焦点。 */
  it('根节点可编程聚焦，供组做方向键导航', () => {
    const wrapper = mount(DtRadio, { props: base, attachTo: document.body })
    const node = wrapper.get<HTMLDivElement>('div').element
    node.focus()
    expect(document.activeElement).toBe(node)
    wrapper.unmount()
  })
})
