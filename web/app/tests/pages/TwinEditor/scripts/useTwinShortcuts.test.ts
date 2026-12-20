/** @fileoverview 3D 孪生编辑器的键盘手势：与另外两个编辑器同一套键位，表单里让位。 */
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'

import {
  twinShortcutOf,
  useTwinShortcuts,
} from '@/pages/TwinEditor/scripts/useTwinShortcuts'

/**
 * 构造可取消的键盘按下测试事件。
 * @param init 键盘事件初始化参数
 */
function key(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent('keydown', { cancelable: true, ...init })
}

/** 测试快捷键映射规则。 */
describe('twinShortcutOf', () => {
  /** 验证组合键正确映射为保存、撤销与重做。 */
  it('⌘/Ctrl 的 S、Z、⇧Z、Y 分别是保存、撤销、重做', () => {
    expect(twinShortcutOf(key({ key: 's', metaKey: true }), false)).toBe('save')
    expect(twinShortcutOf(key({ key: 'z', ctrlKey: true }), false)).toBe('undo')
    expect(
      twinShortcutOf(key({ key: 'Z', metaKey: true, shiftKey: true }), false),
    ).toBe('redo')
    expect(twinShortcutOf(key({ key: 'y', ctrlKey: true }), false)).toBe('redo')
  })

  /** 验证删除键与退格键映射为删除选中项。 */
  it('Delete 与退格删除选中', () => {
    expect(twinShortcutOf(key({ key: 'Delete' }), false)).toBe('remove')
    expect(twinShortcutOf(key({ key: 'Backspace' }), false)).toBe('remove')
  })

  /** 验证表单获焦时仅保留保存快捷键。 */
  it('表单获焦时只接管保存', () => {
    expect(twinShortcutOf(key({ key: 's', metaKey: true }), true)).toBe('save')
    expect(twinShortcutOf(key({ key: 'z', metaKey: true }), true)).toBeNull()
    expect(twinShortcutOf(key({ key: 'Backspace' }), true)).toBeNull()
  })

  /** 验证未定义按键不触发任何快捷键动作。 */
  it('别的键不触发', () => {
    expect(twinShortcutOf(key({ key: 'a' }), false)).toBeNull()
    expect(twinShortcutOf(key({ key: 's' }), false)).toBeNull()
  })
})

/** 测试快捷键监听挂载、让位与卸载行为。 */
describe('useTwinShortcuts', () => {
  const handlers = {
    save: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    remove: vi.fn(),
  }
  let suspended = false

  afterEach(() => {
    for (const fn of Object.values(handlers)) fn.mockReset()
    suspended = false
    document.body.innerHTML = ''
  })

  /** 挂载绑定快捷键监听的测试宿主组件。 */
  function mountHost() {
    return mount(
      defineComponent({
        /** 初始化测试宿主组件。 */
        setup() {
          useTwinShortcuts({ handlers, suspended: () => suspended })
          return () => h('div')
        },
      }),
      { attachTo: document.body },
    )
  }

  /** 验证触发快捷键时调用对应回调并阻止默认行为。 */
  it('按下即落到对应动作，并拦下浏览器的缺省行为', () => {
    const wrapper = mountHost()
    const event = key({ key: 's', metaKey: true })

    window.dispatchEvent(event)

    expect(handlers.save).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)
    wrapper.unmount()
  })

  /** 验证输入框获焦时撤销与删除不触发编辑动作。 */
  it('焦点在输入框里时撤销与删除让位', () => {
    const wrapper = mountHost()
    const input = document.createElement('input')
    document.body.append(input)
    input.focus()

    window.dispatchEvent(key({ key: 'z', metaKey: true }))
    window.dispatchEvent(key({ key: 'Backspace' }))

    expect(handlers.undo).not.toHaveBeenCalled()
    expect(handlers.remove).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  /** 验证挂起状态下忽略所有快捷键。 */
  it('让位期间一个键都不接', () => {
    const wrapper = mountHost()
    suspended = true

    window.dispatchEvent(key({ key: 'Delete' }))

    expect(handlers.remove).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  /** 验证组件卸载后不再响应快捷键事件。 */
  it('卸载后不再接键', () => {
    const wrapper = mountHost()
    wrapper.unmount()

    window.dispatchEvent(key({ key: 'z', metaKey: true }))

    expect(handlers.undo).not.toHaveBeenCalled()
  })
})
