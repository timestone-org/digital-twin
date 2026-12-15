/** @fileoverview 右键菜单浮层：画布滚轮缩放时收起，不留在原处指着别的卡片。 */
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'

import CanvasMenu from '@/pages/Modeling/Canvas/components/CanvasMenu.vue'

const MENU = {
  at: { x: 20, y: 20 },
  groups: [
    {
      key: 'open',
      items: [
        {
          action: 'config' as const,
          label: '参数',
          keys: 'Enter',
          disabled: false,
          danger: false,
        },
        {
          action: 'duplicate' as const,
          label: '复制',
          keys: '⌘D',
          disabled: false,
          danger: false,
        },
      ],
    },
    {
      key: 'danger',
      items: [
        {
          action: 'remove' as const,
          label: '删除',
          keys: 'Del',
          disabled: false,
          danger: true,
        },
      ],
    },
  ],
}

afterEach(() => {
  document.body.innerHTML = ''
})

it('滚轮缩放画布时收起', () => {
  const wrapper = mount(CanvasMenu, {
    props: { menu: MENU },
    attachTo: document.body,
  })

  window.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }))

  expect(wrapper.emitted('close')).toHaveLength(1)
  wrapper.unmount()
})

it('键盘上下/Tab 循环聚焦、Esc 收起、点菜单内保留且点击条目触发 pick、点菜单外收起', async () => {
  const wrapper = mount(CanvasMenu, {
    props: { menu: MENU },
    attachTo: document.body,
  })
  await nextTick()

  const buttons = [
    ...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
  ]
  expect(buttons).toHaveLength(3)
  expect(document.activeElement).toBe(buttons[0])

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
  expect(document.activeElement).toBe(buttons[1])

  window.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true }),
  )
  expect(document.activeElement).toBe(buttons[0])

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }))
  expect(document.activeElement).toBe(buttons[2])

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
  expect(wrapper.emitted('close')).toBeUndefined()

  buttons[0]?.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  expect(wrapper.emitted('close')).toBeUndefined()

  buttons[0]?.click()
  expect(wrapper.emitted('pick')).toEqual([['config']])

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  expect(wrapper.emitted('close')).toHaveLength(2)

  await wrapper.setProps({ menu: null })
  expect(document.body.querySelector('[role="menu"]')).toBeNull()
  wrapper.unmount()
})
