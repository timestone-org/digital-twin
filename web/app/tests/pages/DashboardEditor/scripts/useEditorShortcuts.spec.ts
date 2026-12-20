/**
 * @fileoverview 编辑器快捷键识别、表单让位规则、页签激活控制与监听生命周期测试。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { WORKSPACE_PAGE_KEY } from '@/features/workspace/context'

import { nudgeStepOf } from '@/pages/DashboardEditor/scripts/shortcutKeys'
import {
  shortcutOf,
  useEditorShortcuts,
  type EditorShortcutHandlers,
} from '@/pages/DashboardEditor/scripts/useEditorShortcuts'

/**
 * 构造测试用键盘按下事件。
 *
 * @param key 按键名称。
 * @param over 需要覆盖的事件属性。
 */
function keyEvent(
  key: string,
  over: Partial<KeyboardEventInit> = {},
): KeyboardEvent {
  return new KeyboardEvent('keydown', { key, bubbles: true, ...over })
}

/** 验证快捷键动作识别、微调步进档位与表单获焦让位规则。 */
describe('按键判定', () => {
  /** 验证撤销、重做、复制、粘贴与再制按键组合识别。 */
  it('编辑五件套：撤销/重做/复制/粘贴/再制', () => {
    expect(shortcutOf(keyEvent('z', { metaKey: true }), false)).toBe('undo')
    expect(
      shortcutOf(keyEvent('z', { metaKey: true, shiftKey: true }), false),
    ).toBe('redo')
    expect(shortcutOf(keyEvent('y', { ctrlKey: true }), false)).toBe('redo')
    expect(shortcutOf(keyEvent('c', { metaKey: true }), false)).toBe('copy')
    expect(shortcutOf(keyEvent('v', { metaKey: true }), false)).toBe('paste')
    expect(shortcutOf(keyEvent('d', { metaKey: true }), false)).toBe(
      'duplicate',
    )
  })

  /** 验证删除、全选、帮助与方向键识别。 */
  it('删除、全选、帮助与方向键', () => {
    expect(shortcutOf(keyEvent('Delete'), false)).toBe('remove')
    expect(shortcutOf(keyEvent('Backspace'), false)).toBe('remove')
    expect(shortcutOf(keyEvent('a', { metaKey: true }), false)).toBe(
      'selectAll',
    )
    expect(shortcutOf(keyEvent('?'), false)).toBe('help')
    expect(shortcutOf(keyEvent('F1'), false)).toBe('help')
    expect(shortcutOf(keyEvent('ArrowLeft'), false)).toBe('nudge')
  })

  /** 验证层序调整快捷键组合识别。 */
  it('层序：⌘] / ⌘[ 逐层挪，加 Shift 一步到顶 / 到底', () => {
    expect(shortcutOf(keyEvent(']', { metaKey: true }), false)).toBe(
      'orderForward',
    )
    expect(shortcutOf(keyEvent('[', { metaKey: true }), false)).toBe(
      'orderBackward',
    )
    expect(
      shortcutOf(keyEvent('}', { metaKey: true, shiftKey: true }), false),
    ).toBe('orderFront')
    expect(
      shortcutOf(keyEvent('{', { metaKey: true, shiftKey: true }), false),
    ).toBe('orderBack')
    expect(shortcutOf(keyEvent(']'), false)).toBeNull()
  })

  /** 验证画布缩放快捷键与 Esc 按键识别。 */
  it('缩放手势与 Esc', () => {
    expect(shortcutOf(keyEvent('+', { metaKey: true }), false)).toBe('zoomStep')
    expect(shortcutOf(keyEvent('=', { metaKey: true }), false)).toBe('zoomStep')
    expect(shortcutOf(keyEvent('-', { metaKey: true }), false)).toBe('zoomStep')
    expect(shortcutOf(keyEvent('0', { metaKey: true }), false)).toBe(
      'zoomReset',
    )
    expect(
      shortcutOf(keyEvent('0', { metaKey: true, shiftKey: true }), false),
    ).toBe('zoomFit')
    expect(shortcutOf(keyEvent('Escape'), false)).toBe('escape')
  })

  /** 验证表单获焦时屏蔽编辑操作但保留保存与缩放快捷键。 */
  it('表单获焦时编辑类让位，⌘S 与缩放保留', () => {
    expect(shortcutOf(keyEvent('z', { metaKey: true }), true)).toBeNull()
    expect(shortcutOf(keyEvent('Delete'), true)).toBeNull()
    expect(shortcutOf(keyEvent('ArrowLeft'), true)).toBeNull()
    expect(shortcutOf(keyEvent('s', { metaKey: true }), true)).toBe('save')
    expect(shortcutOf(keyEvent('0', { metaKey: true }), true)).toBe('zoomReset')
  })

  /** 验证表单获焦时 Esc 不作为画布取消选择动作消费。 */
  it('表单里的 Esc 判定层不吃：只退出输入焦点，不落到清选中', () => {
    expect(shortcutOf(keyEvent('Escape'), true)).toBeNull()
    expect(shortcutOf(keyEvent('Escape'), false)).toBe('escape')
  })

  /** 验证方向键三档微调步进修饰键优先级。 */
  it('方向键三档：默认步进、Alt 精调、Shift 粗调，同按时精调赢', () => {
    expect(nudgeStepOf(keyEvent('ArrowLeft'))).toBe('step')
    expect(nudgeStepOf(keyEvent('ArrowLeft', { altKey: true }))).toBe('fine')
    expect(nudgeStepOf(keyEvent('ArrowLeft', { shiftKey: true }))).toBe(
      'coarse',
    )
    expect(
      nudgeStepOf(keyEvent('ArrowLeft', { altKey: true, shiftKey: true })),
    ).toBe('fine')
  })

  /** 验证带修饰键的删除键与普通字母不被接管。 */
  it('带修饰键的 Delete 与普通字母不接管', () => {
    expect(shortcutOf(keyEvent('Delete', { metaKey: true }), false)).toBeNull()
    expect(shortcutOf(keyEvent('a'), false)).toBeNull()
  })
})

/**
 * 构造记录调用轨迹的快捷键处理器集合。
 *
 * @param calls 用于收集动作记录的数组。
 */
function handlerSpy(calls: string[]): EditorShortcutHandlers {
  return {
    save: () => calls.push('save'),
    undo: () => calls.push('undo'),
    redo: () => calls.push('redo'),
    copy: () => calls.push('copy'),
    paste: () => calls.push('paste'),
    duplicate: () => calls.push('duplicate'),
    remove: () => calls.push('remove'),
    selectAll: () => calls.push('selectAll'),
    escape: () => calls.push('escape'),
    nudge: (dx, dy, step) => calls.push(`nudge:${dx},${dy},${step}`),
    zoomStep: (direction) => calls.push(`zoomStep:${direction}`),
    zoomReset: () => calls.push('zoomReset'),
    zoomFit: () => calls.push('zoomFit'),
    help: () => calls.push('help'),
    orderForward: () => calls.push('orderForward'),
    orderBackward: () => calls.push('orderBackward'),
    orderFront: () => calls.push('orderFront'),
    orderBack: () => calls.push('orderBack'),
  }
}

/** 验证工作区页签非激活时不响应快捷键且重新激活后恢复。 */
it('后台页签不响应快捷键，重新激活后恢复', () => {
  const calls: string[] = []
  const active = ref(true)
  const host = defineComponent({
    /** 注册编辑器快捷键监听。 */
    setup() {
      useEditorShortcuts({ handlers: handlerSpy(calls) })
      return () => h('div')
    },
  })
  const wrapper = mount(host, {
    global: {
      provide: {
        [WORKSPACE_PAGE_KEY]: { key: '/editor', active, cached: true },
      },
    },
  })
  active.value = false
  window.dispatchEvent(keyEvent('s', { metaKey: true }))
  expect(calls).toEqual([])
  active.value = true
  window.dispatchEvent(keyEvent('s', { metaKey: true }))
  expect(calls).toEqual(['save'])
  wrapper.unmount()
})

/** 验证全局快捷键监听的挂载、挂起、表单 Esc 处理与卸载清理。 */
describe('监听的生死与挂起', () => {
  /**
   * 挂载绑定快捷键监听的测试宿主组件。
   *
   * @param suspended 可选的挂起状态判定函数。
   */
  function mountShortcuts(suspended?: () => boolean) {
    const calls: string[] = []
    const host = defineComponent({
      /** 注册编辑器快捷键监听。 */
      setup() {
        useEditorShortcuts({
          handlers: handlerSpy(calls),
          ...(suspended === undefined ? {} : { suspended }),
        })
        return () => h('div')
      },
    })
    return { wrapper: mount(host), calls }
  }

  /** 验证挂载后按键派发对应动作并携带微调档位参数。 */
  it('挂载后按键触发对应动作，方向键带上三档步进标记', () => {
    const { wrapper, calls } = mountShortcuts()

    window.dispatchEvent(keyEvent('z', { metaKey: true }))
    window.dispatchEvent(keyEvent('ArrowRight', { altKey: true }))
    window.dispatchEvent(keyEvent('ArrowDown', { shiftKey: true }))
    window.dispatchEvent(keyEvent('ArrowUp'))
    window.dispatchEvent(keyEvent('-', { metaKey: true }))

    expect(calls).toEqual([
      'undo',
      'nudge:1,0,fine',
      'nudge:0,1,coarse',
      'nudge:0,-1,step',
      'zoomStep:-1',
    ])
    wrapper.unmount()
  })

  /** 验证表单获焦时按下 Esc 仅释放焦点而不触发关闭动作。 */
  it('表单获焦按 Esc：只把焦点收走，不触发 escape 也不 preventDefault', () => {
    const { wrapper, calls } = mountShortcuts()
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    expect(document.activeElement).toBe(input)

    const event = keyEvent('Escape', { cancelable: true })
    window.dispatchEvent(event)

    expect(calls).toEqual([])
    expect(document.activeElement).not.toBe(input)
    expect(event.defaultPrevented).toBe(false)
    input.remove()
    wrapper.unmount()
  })

  /** 验证挂起状态下仅响应 Esc 按键。 */
  it('挂起态只认 Esc', () => {
    const on = ref(true)
    const { wrapper, calls } = mountShortcuts(() => on.value)

    window.dispatchEvent(keyEvent('z', { metaKey: true }))
    window.dispatchEvent(keyEvent('s', { metaKey: true }))
    window.dispatchEvent(keyEvent('Escape'))

    expect(calls).toEqual(['escape'])
    wrapper.unmount()
  })

  /** 验证卸载组件后不再响应键盘事件。 */
  it('卸载之后不再接管按键', () => {
    const { wrapper, calls } = mountShortcuts()
    wrapper.unmount()

    window.dispatchEvent(keyEvent('z', { metaKey: true }))

    expect(calls).toEqual([])
  })
})
