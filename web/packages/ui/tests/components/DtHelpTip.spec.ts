/** @fileoverview DtHelpTip 的触发器语义、浮层交互与方向契约测试。 */
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import DtHelpTip from '../../src/components/DtHelpTip/DtHelpTip.vue'

/** 帮助提示组件属性类型。 */
type HelpTipProps = InstanceType<typeof DtHelpTip>['$props']

/**
 * 挂载帮助提示组件。
 * @param props 覆盖默认属性的选项
 */
function mountHelpTip(props: Partial<HelpTipProps> = {}) {
  return mount(DtHelpTip, {
    props: { text: '留空表示不限', ...props },
    attachTo: document.body,
  })
}

/** 获取当前打开的帮助说明对话框元素。 */
function bubble(): HTMLElement | null {
  return document.querySelector('[role="dialog"]')
}

afterEach(() => {
  document.body.innerHTML = ''
})

/** 验证帮助提示组件的开合、语义与方向契约。 */
describe('DtHelpTip', () => {
  /** 验证默认收起且点击触发按钮后展开内容。 */
  it('缺省收起，点问号才展开', async () => {
    const wrapper = mountHelpTip()
    expect(bubble()).toBeNull()
    await wrapper.find('button').trigger('click')
    expect(bubble()?.textContent?.trim()).toBe('留空表示不限')
    wrapper.unmount()
  })

  /** 验证悬停与聚焦提示及点击切换对话框语义。 */
  it('悬停和键盘聚焦能读到说明，点击后只保留可选中文本的对话框', async () => {
    const wrapper = mountHelpTip()
    const trigger = wrapper.get('button')
    await wrapper.get('.dt-tooltip').trigger('mouseenter')
    expect(
      document.querySelector('[role="tooltip"]')?.textContent?.trim(),
    ).toBe('留空表示不限')
    expect(bubble()).toBeNull()
    await trigger.trigger('click')
    expect(document.querySelector('[role="tooltip"]')).toBeNull()
    expect(bubble()).not.toBeNull()
    await trigger.trigger('click')
    await trigger.trigger('focusin')
    expect(document.querySelector('[role="tooltip"]')?.id).toBe(
      trigger.attributes('aria-describedby'),
    )
    await trigger.trigger('keydown.escape')
    expect(document.querySelector('[role="tooltip"]')).toBeNull()
    wrapper.unmount()
  })

  /** 验证再次点击触发按钮收起浮层。 */
  it('再点一次收起', async () => {
    const wrapper = mountHelpTip()
    await wrapper.find('button').trigger('click')
    await wrapper.find('button').trigger('click')
    expect(bubble()).toBeNull()
    wrapper.unmount()
  })

  /** 验证触发按钮具有默认可访问名称。 */
  it('⚠ 问号按钮有缺省可访问名称，不是一个读不出来的图标', () => {
    const wrapper = mountHelpTip()
    expect(wrapper.find('button').attributes('aria-label')).toBe('说明')
    wrapper.unmount()
  })

  /** 验证支持为触发按钮指定自定义可访问名称。 */
  it('同页多个时可以各给各的名称', () => {
    const wrapper = mountHelpTip({ label: '采样周期说明' })
    expect(wrapper.find('button').attributes('aria-label')).toBe('采样周期说明')
    wrapper.unmount()
  })

  /** 验证展开对话框沿用触发按钮名称。 */
  it('展开后的对话框沿用字段说明名称', async () => {
    const wrapper = mountHelpTip({ label: '采样周期说明' })
    await wrapper.find('button').trigger('click')

    expect(bubble()?.getAttribute('aria-label')).toBe('采样周期说明')
    wrapper.unmount()
  })

  /** 验证点击帮助按钮不会冒泡至外层文档点击。 */
  it('点击说明入口不触发外层业务点击', async () => {
    const wrapper = mountHelpTip()
    const clicked = vi.fn()
    document.addEventListener('click', clicked)

    await wrapper.find('button').trigger('click')

    expect(clicked).not.toHaveBeenCalled()
    document.removeEventListener('click', clicked)
    wrapper.unmount()
  })

  /** 验证触发器弹窗类型与展开状态语义同步。 */
  it('触发器标明它会弹出浮层并跟着开合变', async () => {
    const wrapper = mountHelpTip()
    const button = wrapper.find('button')
    expect(button.attributes('aria-haspopup')).toBe('dialog')
    expect(button.attributes('aria-expanded')).toBe('false')
    await button.trigger('click')
    expect(wrapper.find('button').attributes('aria-expanded')).toBe('true')
    wrapper.unmount()
  })

  /** 验证 aria-controls 关联当前打开的浮层标识。 */
  it('aria-controls 指向真正的浮层', async () => {
    const wrapper = mountHelpTip()
    await wrapper.find('button').trigger('click')
    expect(wrapper.find('button').attributes('aria-controls')).toBe(
      bubble()?.id,
    )
    wrapper.unmount()
  })

  /** 验证触发按钮类型为 button 避免表单误提交。 */
  it('type=button：放进表单里不许提交', () => {
    const wrapper = mountHelpTip()
    expect(wrapper.find('button').attributes('type')).toBe('button')
    wrapper.unmount()
  })

  /** 验证按 Escape 键收起说明浮层。 */
  it('Esc 收起', async () => {
    const wrapper = mountHelpTip()
    await wrapper.find('button').trigger('click')
    await wrapper.find('.dt-popover').trigger('keydown.escape')
    expect(bubble()).toBeNull()
    wrapper.unmount()
  })

  /** 验证点击浮层外部收起说明浮层。 */
  it('点外面收起', async () => {
    const wrapper = mountHelpTip()
    await wrapper.find('button').trigger('click')
    document.dispatchEvent(new Event('pointerdown'))
    await nextTick()
    expect(bubble()).toBeNull()
    wrapper.unmount()
  })

  /** 验证各弹出方向值透传至浮层样式。 */
  it.each(['top', 'bottom', 'left', 'right'] as const)(
    'side=%s 透传给浮层',
    async (side) => {
      const wrapper = mountHelpTip({ side })
      await wrapper.find('button').trigger('click')
      await nextTick()
      expect(bubble()?.className).toContain(`dt-popover__panel--${side}`)
      wrapper.unmount()
    },
  )
})
