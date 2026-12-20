/** @fileoverview DtPopover 的开合、关闭路径、对话框名称、焦点归还与受控行为契约测试。 */
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import DtPopover from '../../../src/components/DtPopover/DtPopover.vue'

// 默认触发器插槽模板
const TRIGGER = `<template #default="{ toggle, isOpen, panelId }">
  <button class="trigger" :aria-expanded="isOpen" :aria-controls="panelId" @click="toggle">开</button>
</template>`
// 浮层内容插槽模板
const CONTENT = `<template #content="{ close }">
  <button class="inside" @click="close">面板里的按钮</button>
</template>`

/** DtPopover 组件属性类型。 */
type PopoverProps = InstanceType<typeof DtPopover>['$props']

/**
 * 挂载 DtPopover 测试实例。
 * @param props 覆盖默认组件属性的配置
 * @param content 面板内容插槽模板
 */
function mountPopover(props: Partial<PopoverProps> = {}, content = CONTENT) {
  return mount(DtPopover, {
    props,
    slots: { default: TRIGGER, content },
    attachTo: document.body,
  })
}

/** 获取当前渲染的浮层对话框节点。 */
function panel(): HTMLElement | null {
  return document.querySelector('[role="dialog"]')
}

/** 获取面板内部的测试按钮节点。 */
function inside(): HTMLElement | null {
  return document.querySelector('.inside')
}

/** 模拟在浮层外部触发按下事件。 */
function clickOutside(): void {
  document.dispatchEvent(new Event('pointerdown'))
}

/**
 * 在指定元素上派发 Esc 键盘事件。
 * @param node 接收按键事件的目标元素
 */
function pressEscapeOn(node: Element | null): void {
  node?.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  )
}

afterEach(() => {
  document.body.innerHTML = ''
})

/** 验证 DtPopover 的展开收起状态与挂载容器行为。 */
describe('DtPopover 开合', () => {
  /** 验证初始状态下浮层默认收起。 */
  it('缺省是收起的', () => {
    const wrapper = mountPopover()
    expect(panel()).toBeNull()
    wrapper.unmount()
  })

  /** 验证点击触发器后展开浮层。 */
  it('点触发器展开', async () => {
    const wrapper = mountPopover()
    await wrapper.find('.trigger').trigger('click')
    expect(panel()).not.toBeNull()
    wrapper.unmount()
  })

  /** 验证再次点击触发器后收起浮层。 */
  it('再点一次收起', async () => {
    const wrapper = mountPopover()
    await wrapper.find('.trigger').trigger('click')
    await wrapper.find('.trigger').trigger('click')
    expect(panel()).toBeNull()
    wrapper.unmount()
  })

  /** 验证禁用状态下点击触发器不会展开浮层。 */
  it('disabled 时点不开', async () => {
    const wrapper = mountPopover({ disabled: true })
    await wrapper.find('.trigger').trigger('click')
    expect(panel()).toBeNull()
    wrapper.unmount()
  })

  /** 验证触发器插槽能够读取最新展开状态。 */
  it('触发器插槽拿得到开合状态，供自己标 aria-expanded', async () => {
    const wrapper = mountPopover()
    expect(wrapper.find('.trigger').attributes('aria-expanded')).toBe('false')
    await wrapper.find('.trigger').trigger('click')
    expect(wrapper.find('.trigger').attributes('aria-expanded')).toBe('true')
    wrapper.unmount()
  })

  /** 验证触发器插槽获取的面板 id 与浮层一致。 */
  it('触发器插槽拿得到面板 id，供自己标 aria-controls', async () => {
    const wrapper = mountPopover()
    await wrapper.find('.trigger').trigger('click')
    expect(wrapper.find('.trigger').attributes('aria-controls')).toBe(
      panel()?.id,
    )
    wrapper.unmount()
  })

  /** 验证浮层面板设置固定定位与层级样式。 */
  it('面板定位成 fixed 并挂上层级，不被宿主的堆叠上下文压住', async () => {
    const wrapper = mountPopover()
    await wrapper.find('.trigger').trigger('click')
    await nextTick()
    const style = panel()?.getAttribute('style') ?? ''
    expect(style).toContain('position: fixed')
    expect(style).toContain('z-index')
    wrapper.unmount()
  })

  /** 验证浮层默认挂载到 document.body。 */
  it('缺省挂到 body 上，跨得过任何 overflow 容器', async () => {
    const wrapper = mountPopover()
    await wrapper.find('.trigger').trigger('click')
    expect(panel()?.parentElement).toBe(document.body)
    wrapper.unmount()
  })

  /** 验证位于弹窗内的浮层挂载到对应弹窗面板内。 */
  it('⚠ 在弹窗里要挂进弹窗面板：挂 body 会跑出焦点陷阱，读屏也读不到', async () => {
    const modal = document.createElement('div')
    modal.className = 'dt-modal__panel'
    document.body.appendChild(modal)
    const wrapper = mount(DtPopover, {
      slots: { default: TRIGGER, content: CONTENT },
      attachTo: modal,
    })
    await wrapper.find('.trigger').trigger('click')
    expect(modal.contains(panel())).toBe(true)
    wrapper.unmount()
  })
})

/** 验证 DtPopover 的各种关闭交互路径与事件边界。 */
describe('DtPopover 关闭路径', () => {
  /** 验证在面板内按下 Esc 会收起浮层。 */
  it('面板上按 Esc 收起', async () => {
    const wrapper = mountPopover()
    await wrapper.find('.trigger').trigger('click')
    pressEscapeOn(panel())
    await nextTick()
    expect(panel()).toBeNull()
    wrapper.unmount()
  })

  /** 验证在触发器上按下 Esc 会收起浮层。 */
  it('触发器上按 Esc 也收起', async () => {
    const wrapper = mountPopover()
    await wrapper.find('.trigger').trigger('click')
    await wrapper.find('.dt-popover').trigger('keydown.escape')
    expect(panel()).toBeNull()
    wrapper.unmount()
  })

  /** 验证点击浮层外部区域会收起浮层。 */
  it('点外面收起', async () => {
    const wrapper = mountPopover()
    await wrapper.find('.trigger').trigger('click')
    clickOutside()
    await nextTick()
    expect(panel()).toBeNull()
    wrapper.unmount()
  })

  /** 验证点击面板自身不会触发外部关闭。 */
  it('⚠ 点面板自己不算点外面：它 teleport 出去了，不在触发器子树里', async () => {
    const wrapper = mountPopover()
    await wrapper.find('.trigger').trigger('click')
    panel()?.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await nextTick()
    expect(panel()).not.toBeNull()
    wrapper.unmount()
  })

  /** 验证内容插槽调用 close 回调可以收起浮层。 */
  it('内容插槽拿得到 close，面板里的按钮能自己关掉它', async () => {
    const wrapper = mountPopover()
    await wrapper.find('.trigger').trigger('click')
    inside()?.click()
    await nextTick()
    expect(panel()).toBeNull()
    wrapper.unmount()
  })

  /** 验证已收起状态重复按下 Esc 不会重复抛出关闭事件。 */
  it('收起后不再重复 emit', async () => {
    const wrapper = mountPopover()
    await wrapper.find('.trigger').trigger('click')
    await wrapper.find('.dt-popover').trigger('keydown.escape')
    await wrapper.find('.dt-popover').trigger('keydown.escape')
    expect(wrapper.emitted('update:open')).toEqual([[true], [false]])
    wrapper.unmount()
  })

  /** 验证浮层收起时 Esc 事件会继续向上层传递。 */
  it('收起状态的 Esc 继续交给外层快捷键', async () => {
    const wrapper = mountPopover()
    const escaped = vi.fn()
    document.addEventListener('keydown', escaped)

    await wrapper.find('.trigger').trigger('keydown.escape')

    expect(escaped).toHaveBeenCalledTimes(1)
    document.removeEventListener('keydown', escaped)
    wrapper.unmount()
  })
})

/** 验证浮层对话框的可访问名称属性。 */
describe('DtPopover 对话框名称', () => {
  /** 验证 panelLabel 属性映射为对话框 aria-label。 */
  it('panelLabel 成为面板的可访问名称', async () => {
    const wrapper = mountPopover({ panelLabel: '采样周期说明' })
    await wrapper.find('.trigger').trigger('click')

    expect(panel()?.getAttribute('aria-label')).toBe('采样周期说明')
    wrapper.unmount()
  })
})

/** 验证浮层开合过程中的焦点转移与归还行为。 */
describe('DtPopover 焦点', () => {
  /** 验证展开后焦点移入面板内首个可聚焦元素。 */
  it('展开后焦点进面板里第一个可聚焦元素', async () => {
    const wrapper = mountPopover()
    await wrapper.find('.trigger').trigger('click')
    await nextTick()
    expect(document.activeElement).toBe(inside())
    wrapper.unmount()
  })

  /** 验证按 Esc 收起后焦点归还到触发器。 */
  it('⚠ 收起后焦点还给触发器，否则会掉回 body 从头 Tab', async () => {
    const wrapper = mountPopover()
    const trigger = wrapper.find<HTMLButtonElement>('.trigger').element
    trigger.focus()
    await wrapper.find('.trigger').trigger('click')
    await nextTick()
    await wrapper.find('.dt-popover').trigger('keydown.escape')
    expect(document.activeElement).toBe(trigger)
    wrapper.unmount()
  })

  /** 验证点击外部收起后焦点归还到触发器。 */
  it('点外面收起同样归还焦点', async () => {
    const wrapper = mountPopover()
    const trigger = wrapper.find<HTMLButtonElement>('.trigger').element
    trigger.focus()
    await wrapper.find('.trigger').trigger('click')
    await nextTick()
    clickOutside()
    await nextTick()
    expect(document.activeElement).toBe(trigger)
    wrapper.unmount()
  })

  /** 验证面板内无其他可聚焦元素时焦点落在面板本身。 */
  it('面板里没有可聚焦元素时焦点落在面板上', async () => {
    const wrapper = mountPopover({}, '<p>只有一段字</p>')
    await wrapper.find('.trigger').trigger('click')
    await nextTick()
    expect(document.activeElement).toBe(panel())
    wrapper.unmount()
  })
})

/** 验证受控 open 模式下的状态同步与焦点归还。 */
describe('DtPopover 受控', () => {
  /** 验证受控模式下点击触发器仅发出更新事件而不自行展开。 */
  it('传了 open 就以它为准，自己不再持状态', async () => {
    const wrapper = mountPopover({ open: false })
    await wrapper.find('.trigger').trigger('click')
    expect(panel()).toBeNull()
    expect(wrapper.emitted('update:open')).toEqual([[true]])
    wrapper.unmount()
  })

  /** 验证外部更新 open 为 true 后浮层展开。 */
  it('父组件回写后才真正展开', async () => {
    const wrapper = mountPopover({ open: false })
    await wrapper.setProps({ open: true })
    expect(panel()).not.toBeNull()
    wrapper.unmount()
  })

  /** 验证受控模式下点击外部仅发出关闭请求而不自行收起。 */
  it('⚠ 受控下点外面只发请求，不自己收起', async () => {
    const wrapper = mountPopover({ open: true })
    await nextTick()
    clickOutside()
    await nextTick()
    expect(wrapper.emitted('update:open')).toEqual([[false]])
    expect(panel()).not.toBeNull()
    wrapper.unmount()
  })

  /** 验证受控模式由展开变为关闭时同样归还焦点。 */
  it('受控回写关闭时同样归还焦点', async () => {
    const wrapper = mountPopover({ open: false })
    const trigger = wrapper.find<HTMLButtonElement>('.trigger').element
    trigger.focus()
    await wrapper.setProps({ open: true })
    await nextTick()
    await wrapper.setProps({ open: false })
    expect(document.activeElement).toBe(trigger)
    wrapper.unmount()
  })
})
