/**
 * @fileoverview 验证编辑器快捷键的表单让位判定、按键映射、方向键步长与监听器生命周期契约。
 */
import { normalizeTwin2dConfig } from '@dt/twin2d'
import type { Pt, Twin2dConfig } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h, shallowRef } from 'vue'
import type { ShallowRef } from 'vue'

import { updateNode } from '@/pages/Twin2dEditor/scripts/nodeOps'
import {
  isTwin2dFormFocused,
  twin2dNudgeOf,
  twin2dNudgeStep,
  twin2dShortcutOf,
  useTwin2dShortcuts,
} from '@/pages/Twin2dEditor/scripts/shortcuts'
import type { Twin2dShortcutHandlers } from '@/pages/Twin2dEditor/scripts/shortcuts'

/** 构造包含单个节点的最小测试文档。 */
function makeConfig(): Twin2dConfig {
  return normalizeTwin2dConfig({
    canvas: { grid: 20 },
    styles: [{ id: 'sty', size: { w: 40, h: 20 } }],
    nodes: [{ id: 'a', styleId: 'sty', x: 100, y: 100 }],
  })
}

/**
 * 构造可取消的键盘按下事件。
 * @param key 按键值
 * @param mods 修饰键选项
 */
function keyEvent(key: string, mods: Partial<KeyboardEventInit> = {}) {
  return new KeyboardEvent('keydown', { key, cancelable: true, ...mods })
}

/**
 * 创建可聚焦元素挂载至文档并使其获得焦点。
 * @param tag 标签名
 * @param attrs 元素属性映射
 */
function focusOn(tag: string, attrs: Record<string, string> = {}): HTMLElement {
  const element = document.createElement(tag)
  for (const [name, value] of Object.entries(attrs)) {
    element.setAttribute(name, value)
  }
  element.setAttribute('tabindex', '0')
  document.body.appendChild(element)
  element.focus()
  return element
}

/**
 * 创建带指定 ARIA 角色的容器并聚焦其内部按钮。
 * @param role 容器 ARIA 角色
 */
function focusInside(role: string): HTMLElement {
  const shell = document.createElement('div')
  shell.setAttribute('role', role)
  const inner = document.createElement('button')
  shell.appendChild(inner)
  document.body.appendChild(shell)
  inner.focus()
  return inner
}

/** 快捷键动作与画布配置的测试记录器。 */
interface Recorder {
  actions: string[]
  config: ShallowRef<Twin2dConfig>
}

/**
 * 构造将快捷键动作写入记录器的回调集合。
 * @param rec 测试记录器
 */
function handlersOf(rec: Recorder): Twin2dShortcutHandlers {
  /**
   * 生成向记录器追加指定动作名的回调。
   * @param name 动作名称
   */
  const note = (name: string) => () => {
    rec.actions.push(name)
  }
  return {
    save: note('save'),
    undo: note('undo'),
    redo: note('redo'),
    copy: note('copy'),
    cut: note('cut'),
    paste: note('paste'),
    duplicate: note('duplicate'),
    remove: note('remove'),
    selectAll: note('selectAll'),
    escape: note('escape'),
    nudge: (at: Pt) => {
      const node = rec.config.value.nodes[0]
      if (node === undefined) return
      rec.config.value = updateNode(rec.config.value, node.id, {
        x: node.x + at.x,
        y: node.y + at.y,
      })
    },
  }
}

// 已挂载且需在用例结束后卸载的快捷键宿主列表
const mounted: { unmount: () => void }[] = []

/**
 * 挂载绑定了编辑器快捷键的测试组件。
 * @param suspended 判断快捷键是否挂起的回调
 */
function mountShortcuts(suspended?: () => boolean) {
  const rec: Recorder = {
    actions: [],
    config: shallowRef(makeConfig()),
  }
  const wrapper = mount(
    defineComponent({
      /** 注册编辑器快捷键并渲染占位节点。 */
      setup() {
        useTwin2dShortcuts({
          handlers: handlersOf(rec),
          grid: () => rec.config.value.canvas.grid,
          ...(suspended === undefined ? {} : { suspended }),
        })
        return () => h('div')
      },
    }),
  )
  mounted.push(wrapper)
  return { rec, wrapper }
}

/**
 * 读取记录器中首个节点的当前位置。
 * @param rec 测试记录器
 */
function nodeAt(rec: Recorder): Pt {
  const node = rec.config.value.nodes[0]
  return { x: node?.x ?? Number.NaN, y: node?.y ?? Number.NaN }
}

afterEach(() => {
  while (mounted.length > 0) mounted.pop()?.unmount()
  while (document.body.firstChild !== null) {
    document.body.removeChild(document.body.firstChild)
  }
})

/** 验证表单获焦判定按最近可交互祖先执行。 */
describe('让位判定按最近可交互祖先', () => {
  /** 验证下拉触发器获焦时判定为表单获焦。 */
  it('焦点在下拉触发器上时算表单获焦', () => {
    focusOn('button', { role: 'combobox' })

    expect(isTwin2dFormFocused()).toBe(true)
  })

  /** 验证列表框子元素获焦时判定为表单获焦。 */
  it('焦点落在列表框里的选项上时算表单获焦', () => {
    focusInside('listbox')

    expect(isTwin2dFormFocused()).toBe(true)
  })

  /** 验证弹窗内元素获焦时判定为表单获焦。 */
  it('焦点落在弹窗里的按钮上时算表单获焦', () => {
    focusInside('dialog')

    expect(isTwin2dFormFocused()).toBe(true)
  })

  /** 验证原生输入框获焦时判定为表单获焦。 */
  it('焦点在输入框里时算表单获焦', () => {
    focusOn('input')

    expect(isTwin2dFormFocused()).toBe(true)
  })

  /** 验证可编辑区域获焦时判定为表单获焦。 */
  it('焦点在可编辑区域里时算表单获焦', () => {
    focusOn('div', { contenteditable: 'true' })

    expect(isTwin2dFormFocused()).toBe(true)
  })

  /** 验证显式禁用编辑属性的元素不算表单获焦。 */
  it('把 contenteditable 关掉的元素不算表单获焦', () => {
    focusOn('div', { contenteditable: 'false' })

    expect(isTwin2dFormFocused()).toBe(false)
  })

  /** 验证画布容器获焦时不判定为表单获焦。 */
  it('焦点在画布上时不算表单获焦', () => {
    focusOn('div', { 'data-test': 'canvas' })

    expect(isTwin2dFormFocused()).toBe(false)
  })

  /** 验证无元素获焦时不判定为表单获焦。 */
  it('一个元素都没获焦时不算表单获焦', () => {
    expect(isTwin2dFormFocused()).toBe(false)
  })
})

/** 验证键盘事件到快捷键动作的映射规则。 */
describe('按键判定', () => {
  /** 验证表单获焦时仍响应保存快捷键。 */
  it('保存键连表单里也接管', () => {
    expect(twin2dShortcutOf(keyEvent('s', { metaKey: true }), true)).toBe(
      'save',
    )
    expect(twin2dShortcutOf(keyEvent('S', { ctrlKey: true }), true)).toBe(
      'save',
    )
  })

  /** 验证表单获焦时编辑与导航快捷键均返回 null。 */
  it('表单获焦时编辑类手势一律让位', () => {
    const keys = ['z', 'c', 'x', 'v', 'd', 'a']
    const actions = keys.map((key) =>
      twin2dShortcutOf(keyEvent(key, { metaKey: true }), true),
    )

    expect(actions).toEqual([null, null, null, null, null, null])
    expect(twin2dShortcutOf(keyEvent('Delete'), true)).toBeNull()
    expect(twin2dShortcutOf(keyEvent('ArrowUp'), true)).toBeNull()
    expect(twin2dShortcutOf(keyEvent('1'), true)).toBeNull()
  })

  /** 验证撤销与重做快捷键组合各自映射正确动作。 */
  it('撤销与重做的三种写法各归各的', () => {
    expect(twin2dShortcutOf(keyEvent('z', { metaKey: true }), false)).toBe(
      'undo',
    )
    expect(
      twin2dShortcutOf(keyEvent('z', { metaKey: true, shiftKey: true }), false),
    ).toBe('redo')
    expect(twin2dShortcutOf(keyEvent('y', { ctrlKey: true }), false)).toBe(
      'redo',
    )
  })

  /** 验证常用编辑快捷键各自映射正确动作。 */
  it('复制剪切粘贴再制全选各归各的键', () => {
    const pairs: readonly [string, string][] = [
      ['c', 'copy'],
      ['x', 'cut'],
      ['v', 'paste'],
      ['d', 'duplicate'],
      ['a', 'selectAll'],
    ]
    const got = pairs.map(([key]) =>
      twin2dShortcutOf(keyEvent(key, { ctrlKey: true }), false),
    )

    expect(got).toEqual(pairs.map(([, action]) => action))
  })

  /** 验证 Delete 与 Backspace 均映射为删除动作。 */
  it('Delete 与退格都是删除', () => {
    expect(twin2dShortcutOf(keyEvent('Delete'), false)).toBe('remove')
    expect(twin2dShortcutOf(keyEvent('Backspace'), false)).toBe('remove')
  })

  /** 验证 Escape 仅在非表单聚焦时映射为退出动作。 */
  it('画布上的退出键收手势，表单里的不吃', () => {
    expect(twin2dShortcutOf(keyEvent('Escape'), false)).toBe('escape')
    expect(twin2dShortcutOf(keyEvent('Escape'), true)).toBeNull()
  })

  /** 验证数字键不绑定任何快捷键动作。 */
  it('数字键不触发任何动作', () => {
    for (const key of ['1', '3', '6']) {
      expect(twin2dShortcutOf(keyEvent(key), false)).toBeNull()
    }
  })

  /** 验证未登记按键不触发任何动作。 */
  it('认不出的键不触发任何动作', () => {
    expect(twin2dShortcutOf(keyEvent('F9'), false)).toBeNull()
    expect(twin2dShortcutOf(keyEvent('q', { metaKey: true }), false)).toBeNull()
  })
})

/** 验证方向键微调位移与步长规则。 */
describe('方向键步长', () => {
  /** 验证默认方向键按画布栅格步长移动。 */
  it('缺省按这张图的栅格走一格', () => {
    expect(twin2dNudgeOf(keyEvent('ArrowRight'), 20)).toEqual({ x: 20, y: 0 })
    expect(twin2dNudgeOf(keyEvent('ArrowLeft'), 20)).toEqual({ x: -20, y: 0 })
    expect(twin2dNudgeOf(keyEvent('ArrowUp'), 20)).toEqual({ x: 0, y: -20 })
    expect(twin2dNudgeOf(keyEvent('ArrowDown'), 20)).toEqual({ x: 0, y: 20 })
  })

  /** 验证 Alt 精调为 1px 且 Shift 放大至十倍栅格。 */
  it('按住 Alt 走 1 px，按住 Shift 走十格', () => {
    expect(twin2dNudgeStep(keyEvent('ArrowRight', { altKey: true }), 20)).toBe(
      1,
    )
    expect(
      twin2dNudgeStep(keyEvent('ArrowRight', { shiftKey: true }), 20),
    ).toBe(200)
  })

  /** 验证同时按下 Alt 与 Shift 时精调优先。 */
  it('Alt 与 Shift 同按时精调优先', () => {
    const event = keyEvent('ArrowRight', { altKey: true, shiftKey: true })

    expect(twin2dNudgeStep(event, 20)).toBe(1)
  })

  /** 验证非法栅格值回退到默认步长。 */
  it('栅格取不到正数时回缺省栅格', () => {
    const event = keyEvent('ArrowRight')

    expect(twin2dNudgeStep(event, 0)).toBe(20)
    expect(twin2dNudgeStep(event, Number.NaN)).toBe(20)
    expect(twin2dNudgeStep(event, -5)).toBe(20)
  })

  /** 验证非方向键返回 null 位移。 */
  it('不是方向键时算不出位移', () => {
    expect(twin2dNudgeOf(keyEvent('Delete'), 20)).toBeNull()
  })
})

/** 验证挂载组合式函数后的完整交互与清理行为。 */
describe('装上之后的实际行为', () => {
  /** 验证画布获焦时方向键会移动节点。 */
  it('焦点在画布上时方向键真把节点挪了一格', () => {
    const { rec } = mountShortcuts()
    focusOn('div', { 'data-test': 'canvas' })

    window.dispatchEvent(keyEvent('ArrowRight'))

    expect(isTwin2dFormFocused()).toBe(false)
    expect(nodeAt(rec)).toEqual({ x: 120, y: 100 })
  })

  /** 验证下拉触发器获焦时方向键不移动节点。 */
  it('焦点在下拉触发器上时方向键一步不挪节点', () => {
    const { rec } = mountShortcuts()
    focusOn('button', { role: 'combobox' })

    window.dispatchEvent(keyEvent('ArrowRight'))
    window.dispatchEvent(keyEvent('ArrowDown'))

    expect(isTwin2dFormFocused()).toBe(true)
    expect(nodeAt(rec)).toEqual({ x: 100, y: 100 })
  })

  /** 验证弹窗内按钮获焦时方向键不移动节点。 */
  it('焦点落在弹窗里的按钮上时方向键一步不挪节点', () => {
    const { rec } = mountShortcuts()
    focusInside('dialog')

    window.dispatchEvent(keyEvent('ArrowUp'))

    expect(nodeAt(rec)).toEqual({ x: 100, y: 100 })
  })

  /** 验证按住 Alt 时方向键以 1px 步长移动节点。 */
  it('按住 Alt 时方向键走 1 px', () => {
    const { rec } = mountShortcuts()
    focusOn('div', { 'data-test': 'canvas' })

    window.dispatchEvent(keyEvent('ArrowDown', { altKey: true }))

    expect(nodeAt(rec)).toEqual({ x: 100, y: 101 })
  })

  /** 验证数字键不被拦截默认行为且不触发动作。 */
  it('数字键不被吞掉', () => {
    const { rec } = mountShortcuts()
    const event = keyEvent('3')

    window.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(false)
    expect(rec.actions).toEqual([])
  })

  /** 验证复制与粘贴快捷键分别触发一次对应动作。 */
  it('复制粘贴各触发一次', () => {
    const { rec } = mountShortcuts()

    window.dispatchEvent(keyEvent('c', { metaKey: true }))
    window.dispatchEvent(keyEvent('v', { metaKey: true }))

    expect(rec.actions).toEqual(['copy', 'paste'])
  })

  /** 验证仅已接管按键阻止浏览器默认行为。 */
  it('接住的键要挡掉浏览器默认动作，没接住的不挡', () => {
    mountShortcuts()
    const taken = keyEvent('z', { metaKey: true })
    const free = keyEvent('F9')

    window.dispatchEvent(taken)
    window.dispatchEvent(free)

    expect(taken.defaultPrevented).toBe(true)
    expect(free.defaultPrevented).toBe(false)
  })

  /** 验证挂起状态下仅响应退出键。 */
  it('覆盖层打开时只剩退出键', () => {
    const { rec } = mountShortcuts(() => true)

    window.dispatchEvent(keyEvent('c', { metaKey: true }))
    window.dispatchEvent(keyEvent('ArrowRight'))
    window.dispatchEvent(keyEvent('Escape'))

    expect(rec.actions).toEqual(['escape'])
    expect(nodeAt(rec)).toEqual({ x: 100, y: 100 })
  })

  /** 验证输入框获焦时按下 Escape 仅移出焦点而不触发退出动作。 */
  it('表单里的退出键只把焦点收走，不动选中', () => {
    const { rec } = mountShortcuts()
    const field = focusOn('input')

    window.dispatchEvent(keyEvent('Escape'))

    expect(document.activeElement).not.toBe(field)
    expect(rec.actions).toEqual([])
  })

  /** 验证组件卸载后不再响应全局键盘事件。 */
  it('卸载之后 window 上不再有这副监听', () => {
    const { rec, wrapper } = mountShortcuts()

    mounted.pop()
    wrapper.unmount()
    window.dispatchEvent(keyEvent('c', { metaKey: true }))
    window.dispatchEvent(keyEvent('ArrowRight'))

    expect(rec.actions).toEqual([])
    expect(nodeAt(rec)).toEqual({ x: 100, y: 100 })
  })
})
