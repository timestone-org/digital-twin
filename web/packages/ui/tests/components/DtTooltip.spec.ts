/** @fileoverview 验证文字提示组件的显隐交互、无障碍关联与定位方向契约。 */
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { h, nextTick } from 'vue'

import DtTooltip from '../../src/components/DtTooltip/DtTooltip.vue'

/** 文字提示组件的属性类型。 */
type TooltipProps = InstanceType<typeof DtTooltip>['$props']

/**
 * 挂载带默认触发插槽的文字提示组件。
 * @param props 覆盖的提示组件属性。
 */
function mountTooltip(props: Partial<TooltipProps> = {}) {
  return mount(DtTooltip, {
    props: { content: '这里是提示', ...props },
    slots: {
      default: (slot: { describedby: string | undefined }) =>
        h(
          'button',
          { class: 'trigger', 'aria-describedby': slot.describedby },
          '悬停我',
        ),
    },
    attachTo: document.body,
  })
}

/** 查询当前页面展示的文字提示气泡节点。 */
function bubble(): HTMLElement | null {
  return document.querySelector('[role="tooltip"]')
}

afterEach(() => {
  document.body.innerHTML = ''
})

/** 校验文字提示在悬停、聚焦、键盘操作与属性变化下的显隐行为。 */
describe('DtTooltip 显隐', () => {
  /** 验证默认状态下不渲染提示气泡。 */
  it('缺省不显示', () => {
    const wrapper = mountTooltip()
    expect(bubble()).toBeNull()
    wrapper.unmount()
  })

  /** 验证指针移入触发区时显示提示气泡。 */
  it('指针移入时弹出', async () => {
    const wrapper = mountTooltip()
    await wrapper.find('.dt-tooltip').trigger('mouseenter')
    expect(bubble()?.textContent?.trim()).toBe('这里是提示')
    wrapper.unmount()
  })

  /** 验证指针移出触发区时关闭提示气泡。 */
  it('指针移开时收起', async () => {
    const wrapper = mountTooltip()
    await wrapper.find('.dt-tooltip').trigger('mouseenter')
    await wrapper.find('.dt-tooltip').trigger('mouseleave')
    expect(bubble()).toBeNull()
    wrapper.unmount()
  })

  /** 验证键盘聚焦触发区时显示提示气泡。 */
  it('⚠ 键盘聚焦同样弹出：只认 hover 的提示键盘用户永远看不到', async () => {
    const wrapper = mountTooltip()
    await wrapper.find('.dt-tooltip').trigger('focusin')
    expect(bubble()).not.toBeNull()
    wrapper.unmount()
  })

  /** 验证焦点离开触发区时关闭提示气泡。 */
  it('焦点移开时收起', async () => {
    const wrapper = mountTooltip()
    await wrapper.find('.dt-tooltip').trigger('focusin')
    await wrapper.find('.dt-tooltip').trigger('focusout')
    expect(bubble()).toBeNull()
    wrapper.unmount()
  })

  /** 验证提示显示时按 Esc 键关闭并阻止冒泡。 */
  it('⚠ Esc 可关掉，覆盖 WCAG 对悬浮内容的可消除要求', async () => {
    const wrapper = mountTooltip()
    const escaped = vi.fn()
    document.addEventListener('keydown', escaped)
    await wrapper.find('.dt-tooltip').trigger('mouseenter')
    await wrapper.find('.dt-tooltip').trigger('keydown.escape')
    expect(bubble()).toBeNull()
    expect(escaped).not.toHaveBeenCalled()
    document.removeEventListener('keydown', escaped)
    wrapper.unmount()
  })

  /** 验证提示关闭时 Esc 键继续向外冒泡。 */
  it('提示关闭时 Esc 继续交给外层快捷键', async () => {
    const wrapper = mountTooltip()
    const escaped = vi.fn()
    document.addEventListener('keydown', escaped)

    await wrapper.find('.trigger').trigger('keydown.escape')

    expect(escaped).toHaveBeenCalledTimes(1)
    document.removeEventListener('keydown', escaped)
    wrapper.unmount()
  })

  /** 验证无提示内容时 Esc 键继续向外冒泡。 */
  it('没有提示内容时 Esc 同样继续冒泡', async () => {
    const wrapper = mountTooltip({ content: '' })
    const escaped = vi.fn()
    document.addEventListener('keydown', escaped)

    await wrapper.find('.trigger').trigger('keydown.escape')

    expect(escaped).toHaveBeenCalledTimes(1)
    document.removeEventListener('keydown', escaped)
    wrapper.unmount()
  })

  /** 验证禁用状态下悬停不弹出提示。 */
  it('disabled 时不弹', async () => {
    const wrapper = mountTooltip({ disabled: true })
    await wrapper.find('.dt-tooltip').trigger('mouseenter')
    expect(bubble()).toBeNull()
    wrapper.unmount()
  })

  /** 验证内容为空字符串时不弹出提示。 */
  it('内容为空时不弹，不留一个空气泡', async () => {
    const wrapper = mountTooltip({ content: '' })
    await wrapper.find('.dt-tooltip').trigger('mouseenter')
    expect(bubble()).toBeNull()
    wrapper.unmount()
  })

  /** 验证未传入提示内容时不弹出提示。 */
  it('压根没给 content 时同样不弹', async () => {
    const wrapper = mount(DtTooltip, {
      slots: { default: '<button class="trigger">悬停我</button>' },
      attachTo: document.body,
    })
    await wrapper.find('.dt-tooltip').trigger('mouseenter')
    expect(bubble()).toBeNull()
    wrapper.unmount()
  })

  /** 验证点击外部区域不收起当前提示气泡。 */
  it('⚠ 点别处不收起：提示靠移开指针收，外点收会让它在滚动条上一点就消失', async () => {
    const wrapper = mountTooltip()
    await wrapper.find('.dt-tooltip').trigger('mouseenter')
    document.dispatchEvent(new Event('pointerdown'))
    await nextTick()
    expect(bubble()).not.toBeNull()
    wrapper.unmount()
  })

  /** 验证展示期间清空提示内容时立即关闭气泡。 */
  it('⚠ 展开期间内容被清空要立刻收起，否则挂着一句已经作废的话', async () => {
    const wrapper = mountTooltip()
    await wrapper.find('.dt-tooltip').trigger('mouseenter')
    await wrapper.setProps({ content: '' })
    await nextTick()
    expect(bubble()).toBeNull()
    wrapper.unmount()
  })

  /** 验证展示期间进入禁用态时立即关闭气泡。 */
  it('展开期间被禁用同样收起', async () => {
    const wrapper = mountTooltip()
    await wrapper.find('.dt-tooltip').trigger('mouseenter')
    await wrapper.setProps({ disabled: true })
    await nextTick()
    expect(bubble()).toBeNull()
    wrapper.unmount()
  })
})

/** 校验文字提示的语义角色与触发控件描述关联。 */
describe('DtTooltip 无障碍', () => {
  /** 验证触发控件通过描述属性关联当前气泡。 */
  it('真正可聚焦的触发控件经 aria-describedby 指向气泡', async () => {
    const wrapper = mountTooltip()
    await wrapper.find('.dt-tooltip').trigger('mouseenter')
    expect(wrapper.find('.trigger').attributes('aria-describedby')).toBe(
      bubble()?.id,
    )
    wrapper.unmount()
  })

  /** 验证内容为空时不挂载无效描述关联。 */
  it('⚠ 没内容时不挂 describedby：它会指向不存在的节点', () => {
    const wrapper = mountTooltip({ content: '' })
    expect(
      wrapper.find('.trigger').attributes('aria-describedby'),
    ).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证气泡元素暴露 tooltip 语义角色。 */
  it('气泡以 role=tooltip 承载语义', async () => {
    const wrapper = mountTooltip()
    await wrapper.find('.dt-tooltip').trigger('mouseenter')
    expect(bubble()).not.toBeNull()
    wrapper.unmount()
  })

  /** 验证插槽触发内容正常渲染。 */
  it('触发内容照常渲染', () => {
    const wrapper = mountTooltip()
    expect(wrapper.find('.trigger').text()).toBe('悬停我')
    wrapper.unmount()
  })
})

/** 校验文字提示气泡的定位方式与方向样式类。 */
describe('DtTooltip 定位', () => {
  /** 验证气泡使用固定定位样式。 */
  it('气泡定位成 fixed，跨得过 overflow 容器', async () => {
    const wrapper = mountTooltip()
    await wrapper.find('.dt-tooltip').trigger('mouseenter')
    await nextTick()
    expect(bubble()?.getAttribute('style')).toContain('position: fixed')
    wrapper.unmount()
  })

  /** 验证方向属性映射为对应的气泡样式类。 */
  it.each(['top', 'bottom', 'left', 'right'] as const)(
    'side=%s 落到方向类上，供箭头朝对边',
    async (side) => {
      const wrapper = mountTooltip({ side })
      await wrapper.find('.dt-tooltip').trigger('mouseenter')
      await nextTick()
      expect(bubble()?.className).toContain(`dt-tooltip__bubble--${side}`)
      wrapper.unmount()
    },
  )
})
