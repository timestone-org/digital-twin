/** @fileoverview 画布快捷键响应、只读限制与浏览器原生交互避让行为。 */
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'

import { useCanvasShortcuts } from '@/pages/Modeling/Canvas/scripts/useCanvasShortcuts'

/**
 * 构造画布快捷键动作桩对象。
 * @param canEdit 画布是否处于可编辑状态
 */
function actions(canEdit = true) {
  return {
    removeSelected: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    clearSelection: vi.fn(),
    selectAll: vi.fn(),
    copy: vi.fn(),
    paste: vi.fn(),
    duplicate: vi.fn(),
    rename: vi.fn(),
    openConfig: vi.fn(),
    fit: vi.fn(),
    nudge: vi.fn(),
    save: vi.fn(),
    canEdit: () => canEdit,
  }
}

/**
 * 挂载绑定指定快捷键动作的测试宿主组件。
 * @param hooks 画布快捷键动作回调集合
 */
function setup(hooks: ReturnType<typeof actions>) {
  return mount(
    defineComponent({
      /** 注册画布快捷键监听并返回空渲染函数。 */
      setup() {
        useCanvasShortcuts(hooks)
        return () => h('div')
      },
    }),
  )
}

/**
 * 向全局窗口派发一次键盘按下事件。
 * @param key 按键名称
 * @param over 附加键盘事件属性
 */
function press(key: string, over: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, cancelable: true, ...over })
  window.dispatchEvent(event)
  return event
}

/**
 * 在指定标签元素上派发键盘按下事件以模拟输入焦点。
 * @param tag 目标 HTML 标签名
 * @param key 按键名称
 */
function typeIn(tag: string, key: string): void {
  const element = document.createElement(tag)
  document.body.append(element)
  element.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
  )
  element.remove()
}

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/** 验证画布快捷键在不同焦点上下文与编辑权限下的响应行为。 */
describe('画布快捷键', () => {
  /** 验证 Delete 与 Backspace 均触发删除选中项。 */
  it('Delete 与退格都删选中', () => {
    const hooks = actions()
    setup(hooks)

    press('Delete')
    press('Backspace')

    expect(hooks.removeSelected).toHaveBeenCalledTimes(2)
  })

  /** 验证 Ctrl+Z 与 Cmd+Z 均触发撤销。 */
  it('Ctrl+Z 与 Cmd+Z 都撤销——两个平台各认一个', () => {
    const hooks = actions()
    setup(hooks)

    press('z', { ctrlKey: true })
    press('Z', { metaKey: true })

    expect(hooks.undo).toHaveBeenCalledTimes(2)
  })

  /** 验证无修饰键的 z 不触发撤销。 */
  it('单按 z 不撤销，不然打字时会天天误触', () => {
    const hooks = actions()
    setup(hooks)

    press('z')

    expect(hooks.undo).not.toHaveBeenCalled()
  })

  /** 验证 Esc 触发取消选中。 */
  it('Esc 取消选中', () => {
    const hooks = actions()
    setup(hooks)

    press('Escape')

    expect(hooks.clearSelection).toHaveBeenCalledOnce()
  })

  /** 验证输入类控件获焦时退格不触发画布删除。 */
  it.each(['INPUT', 'TEXTAREA', 'SELECT'])(
    '焦点在 %s 上时退格是删字，不是删节点',
    (tag) => {
      const hooks = actions()
      setup(hooks)

      typeIn(tag, 'Backspace')

      expect(hooks.removeSelected).not.toHaveBeenCalled()
    },
  )

  /** 验证下拉触发器获焦时方向键不移动画布节点。 */
  it('下拉触发器获焦时方向键翻选项，不挪节点', () => {
    const hooks = actions()
    setup(hooks)
    const trigger = document.createElement('button')
    trigger.setAttribute('role', 'combobox')
    document.body.append(trigger)

    trigger.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowDown',
        bubbles: true,
        cancelable: true,
      }),
    )

    expect(hooks.nudge).not.toHaveBeenCalled()
  })

  /** 验证弹窗内按钮获焦时不触发画布快捷键且不阻止默认行为。 */
  it.each(['Delete', 'Enter'])(
    '弹窗里的按钮按 %s 归按钮，画布不响应也不拦默认动作',
    (key) => {
      const hooks = actions()
      setup(hooks)
      const dialog = document.createElement('div')
      dialog.setAttribute('role', 'dialog')
      const button = document.createElement('button')
      dialog.append(button)
      document.body.append(dialog)
      const event = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
      })

      button.dispatchEvent(event)

      expect(hooks.removeSelected).not.toHaveBeenCalled()
      expect(hooks.openConfig).not.toHaveBeenCalled()
      expect(event.defaultPrevented).toBe(false)
    },
  )

  /** 验证右键菜单项获焦时不触发画布快捷键且不阻止默认行为。 */
  it.each(['Delete', 'Enter'])(
    '右键菜单项获焦时按 %s 归菜单项，画布不响应也不拦默认动作',
    (key) => {
      const hooks = actions()
      setup(hooks)
      const menu = document.createElement('div')
      menu.setAttribute('role', 'menu')
      const item = document.createElement('button')
      item.setAttribute('role', 'menuitem')
      menu.append(item)
      document.body.append(menu)
      const event = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
      })

      item.dispatchEvent(event)

      expect(hooks.removeSelected).not.toHaveBeenCalled()
      expect(hooks.openConfig).not.toHaveBeenCalled()
      expect(event.defaultPrevented).toBe(false)
    },
  )

  /** 验证富文本编辑区域获焦时不触发画布删除。 */
  it('富文本区域里同样不响应', () => {
    const hooks = actions()
    setup(hooks)
    const element = document.createElement('div')
    Object.defineProperty(element, 'isContentEditable', { value: true })
    document.body.append(element)

    element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }),
    )

    expect(hooks.removeSelected).not.toHaveBeenCalled()
  })

  /** 验证只读模式下屏蔽编辑类快捷键但保留 Esc 取消选中。 */
  it('只读时删不掉也撤不回，但 Esc 照样能取消选中', () => {
    const hooks = actions(false)
    setup(hooks)

    press('Delete')
    press('z', { ctrlKey: true })
    press('Escape')

    expect(hooks.removeSelected).not.toHaveBeenCalled()
    expect(hooks.undo).not.toHaveBeenCalled()
    expect(hooks.clearSelection).toHaveBeenCalledOnce()
  })

  /** 验证被画布消费的按键阻止浏览器默认行为。 */
  it('响应了就吃掉这一下按键，不让浏览器再拿它去后退', () => {
    setup(actions())

    expect(press('Backspace').defaultPrevented).toBe(true)
  })

  /** 验证组件卸载后不再响应画布快捷键。 */
  it('卸载之后不再吃按键', () => {
    const hooks = actions()
    const wrapper = setup(hooks)

    wrapper.unmount()
    press('Delete')

    expect(hooks.removeSelected).not.toHaveBeenCalled()
  })
})

/** 验证快捷键与浏览器原生复制和保存行为的协作边界。 */
describe('和浏览器原生行为不抢', () => {
  /** 验证存在文本选区时复制快捷键让位给浏览器原生复制。 */
  it('页面上划选了一段文字时 Ctrl+C 让给浏览器复制', () => {
    const hooks = actions()
    const wrapper = setup(hooks)
    const text = document.createElement('p')
    text.textContent = '列 xxx 不存在于上游'
    document.body.append(text)
    window.getSelection()?.selectAllChildren(text)

    const event = press('c', { ctrlKey: true })

    expect(hooks.copy).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
    window.getSelection()?.removeAllRanges()
    wrapper.unmount()
  })

  /** 验证无文本选区时复制快捷键触发画布节点复制。 */
  it('没有划选文字时 Ctrl+C 仍复制节点', () => {
    const hooks = actions()
    const wrapper = setup(hooks)
    window.getSelection()?.removeAllRanges()

    press('c', { ctrlKey: true })

    expect(hooks.copy).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

  /** 验证保存快捷键触发工作流保存并阻止浏览器默认保存对话框。 */
  it('Ctrl+S 保存工作流，不弹浏览器的「存网页」', () => {
    const hooks = actions()
    const wrapper = setup(hooks)

    const event = press('s', { metaKey: true })

    expect(hooks.save).toHaveBeenCalledOnce()
    expect(event.defaultPrevented).toBe(true)
    wrapper.unmount()
  })
})
