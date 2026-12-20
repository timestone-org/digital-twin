/**
 * @fileoverview 画布右键菜单的开合、动作派发、收起交互、键盘导航与卸载清理测试。
 */
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'

import CanvasContextMenu from '@/pages/DashboardEditor/components/CanvasContextMenu.vue'
import {
  contextMenuGroups,
  type ContextMenuAction,
  type ContextMenuInput,
} from '@/pages/DashboardEditor/scripts/contextMenuItems'
import type { ContextMenuState } from '@/pages/DashboardEditor/scripts/useEditorContextMenu'

/**
 * 构造测试用右键菜单状态。
 *
 * @param nodeId 目标节点标识，空白处右键为 null。
 * @param over 需要覆盖的菜单输入字段。
 */
function stateOf(
  nodeId: string | null,
  over: Partial<ContextMenuInput> = {},
): ContextMenuState {
  return {
    at: { x: 30, y: 40 },
    nodeId,
    groups: contextMenuGroups({
      nodeId,
      isNodeVisible: true,
      canForward: true,
      canBackward: true,
      canCopy: true,
      canPaste: true,
      canSelectAll: true,
      isFitted: false,
      mod: '⌘',
      subEditorLabel: '',
      ...over,
    }),
  }
}

let mounted: { unmount: () => void } | null = null

afterEach(() => {
  mounted?.unmount()
  mounted = null
  document.body.innerHTML = ''
})

/**
 * 挂载右键菜单宿主组件并记录动作回调。
 *
 * @param menu 初始菜单状态。
 */
function mountMenu(menu: ContextMenuState | null) {
  const calls: string[] = []
  const state = ref<ContextMenuState | null>(menu)
  const host = defineComponent({
    /** 渲染右键菜单并收集选择与关闭事件。 */
    setup() {
      return () =>
        h(CanvasContextMenu, {
          menu: state.value,
          onPick: (action: ContextMenuAction) => calls.push(`pick:${action}`),
          onClose: () => calls.push('close'),
        })
    },
  })
  const wrapper = mount(host, { attachTo: document.body })
  mounted = wrapper
  return { wrapper, calls, state }
}

/** 获取当前渲染的菜单根元素。 */
function root(): HTMLElement | null {
  return document.querySelector('.dt-ctxmenu')
}

/** 获取当前菜单中的所有菜单项元素。 */
function items(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
}

/** 提取所有菜单项的可读文本与快捷键组合。 */
function labels(): string[] {
  return items().map((item) =>
    [...item.querySelectorAll('span')]
      .map((span) => (span.textContent ?? '').trim())
      .join(' '),
  )
}

/**
 * 在 window 上派发键盘按下事件。
 *
 * @param key 按键名称。
 * @param shiftKey 是否同时按下 Shift 键。
 */
function press(key: string, shiftKey = false): void {
  window.dispatchEvent(
    new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }),
  )
}

/** 验证右键菜单的渲染、定位、语义属性、分隔线与重叠图层列表。 */
describe('开合', () => {
  /** 验证菜单关闭时不渲染浮层元素。 */
  it('没开着的时候 body 里一个菜单都没有', () => {
    mountMenu(null)

    expect(root()).toBeNull()
  })

  /** 验证菜单开启时定位准确且具备 menu/menuitem 角色与文本。 */
  it('开着时挂在落点上，根是 role=menu，每项是 role=menuitem', () => {
    mountMenu(stateOf('a'))

    expect(root()?.getAttribute('role')).toBe('menu')
    expect(root()?.style.left).toBe('30px')
    expect(root()?.style.top).toBe('40px')
    expect(labels()).toEqual([
      '置顶 ⌘ ⇧ ]',
      '上移一层 ⌘ ]',
      '下移一层 ⌘ [',
      '置底 ⌘ ⇧ [',
      '定位到此节点',
      '复制 ⌘ C',
      '再制 ⌘ D',
      '删除 Delete',
      '隐藏本节点',
      '锁定本节点',
      '选中画布 Esc',
    ])
  })

  /** 验证每个菜单项均包含对应的 aria-label 属性。 */
  it('每一项都有可读文本与 aria-label', () => {
    mountMenu(stateOf(null))

    expect(items().map((item) => item.getAttribute('aria-label'))).toEqual([
      '粘贴',
      '全选',
      '适应窗口',
    ])
  })

  /** 验证菜单分组之间渲染分隔线。 */
  it('组与组之间画分隔线', () => {
    mountMenu(stateOf('a'))

    expect(document.querySelectorAll('[role="separator"]')).toHaveLength(3)
  })

  /** 验证菜单状态置空时卸载浮层。 */
  it('prop 变回 null 就摘掉整个浮层', async () => {
    const { state } = mountMenu(stateOf('a'))

    state.value = null
    await nextTick()

    expect(root()).toBeNull()
  })
  /** 验证传入重叠图层时渲染列表并正确派发悬停与点击事件。 */
  it('传入 overlapping 时顶部渲染重叠图层列表，悬停抛预览节点、点击抛 pick-overlap', async () => {
    const calls: string[] = []
    const wrapper = mount(CanvasContextMenu, {
      props: {
        menu: {
          ...stateOf('a'),
          overlapping: [
            {
              nodeId: 'a',
              label: '顶层卡片',
              isSelected: true,
              isLocked: false,
            },
            {
              nodeId: 'bg',
              label: '3D 底图',
              isSelected: false,
              isLocked: true,
            },
          ],
        },
        onPickOverlap: (id: string) => calls.push(`overlap:${id}`),
        onHoverNode: (id: string | null) => calls.push(`hover:${id ?? 'null'}`),
      },
    })

    const overlapItems = [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-test="ctx-overlap-item"]',
      ),
    ]
    expect(overlapItems).toHaveLength(2)
    expect(overlapItems[0]?.textContent).toContain('顶层卡片')
    expect(overlapItems[1]?.textContent).toContain('已锁定')

    overlapItems[1]?.dispatchEvent(new MouseEvent('mouseenter'))
    overlapItems[1]?.dispatchEvent(new MouseEvent('mouseleave'))
    overlapItems[1]?.click()
    await nextTick()

    expect(calls).toContain('hover:bg')
    expect(calls).toContain('hover:null')
    expect(calls).toContain('overlap:bg')
    wrapper.unmount()
  })
})

/** 验证点击菜单项与禁用项时的事件派发行为。 */
describe('动作', () => {
  /** 验证点击可用菜单项时抛出对应动作。 */
  it('点一项抛出它的动作', () => {
    const { calls } = mountMenu(stateOf('a'))

    items()[5]?.click()

    expect(calls).toEqual(['pick:copy'])
  })

  /** 验证禁用菜单项不可触发动作事件。 */
  it('置灰的项渲染成 disabled，点不出动作', () => {
    const { calls } = mountMenu(stateOf(null, { canPaste: false }))

    const paste = items()[0]
    expect(paste?.hasAttribute('disabled')).toBe(true)
    paste?.click()

    expect(calls).toEqual([])
  })
})

/** 验证触发 Esc、外部点击与滚动时关闭菜单。 */
describe('收起', () => {
  /** 验证按下 Esc 键时抛出关闭事件。 */
  it('Esc 收起', () => {
    const { calls } = mountMenu(stateOf('a'))

    press('Escape')

    expect(calls).toEqual(['close'])
  })

  /** 验证点击菜单外部关闭而点击菜单内部保持打开。 */
  it('点菜单外收起，点菜单里不收起', () => {
    const { calls } = mountMenu(stateOf('a'))

    items()[0]?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    expect(calls).toEqual([])

    document.body.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true }),
    )
    expect(calls).toEqual(['close'])
  })

  /** 验证窗口滚动时抛出关闭事件。 */
  it('画布一滚就收起', () => {
    const { calls } = mountMenu(stateOf('a'))

    window.dispatchEvent(new Event('scroll'))

    expect(calls).toEqual(['close'])
  })
})

/** 验证菜单打开后的焦点初始化、方向键导航与 Tab 循环。 */
describe('键盘可达', () => {
  /** 验证打开时聚焦首项并支持上下方向键切换焦点。 */
  it('开的时候焦点落在第一项，方向键在项间移动', async () => {
    mountMenu(stateOf('a'))
    await nextTick()

    expect(document.activeElement).toBe(items()[0])

    press('ArrowDown')
    expect(document.activeElement).toBe(items()[1])

    press('ArrowUp')
    expect(document.activeElement).toBe(items()[0])
  })

  /** 验证方向键导航跳过禁用的菜单项。 */
  it('置灰的项不进焦点环', async () => {
    mountMenu(stateOf(null, { canSelectAll: false }))
    await nextTick()

    press('ArrowDown')

    expect(document.activeElement).toBe(items()[2])
  })

  /** 验证 Tab 键在菜单内部循环移动焦点。 */
  it('Tab 在菜单里循环，不跑到菜单外', async () => {
    mountMenu(stateOf(null))
    await nextTick()

    press('Tab')
    press('Tab')
    press('Tab')

    expect(root()?.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toBe(items()[0])
  })

  /** 验证 Shift+Tab 键在菜单内部反向循环移动焦点。 */
  it('Shift+Tab 反着走，同样留在菜单里', async () => {
    mountMenu(stateOf(null))
    await nextTick()

    press('Tab', true)

    expect(document.activeElement).toBe(items()[2])
  })
})

/** 验证菜单卸载后清理全部全局事件监听。 */
describe('卸载', () => {
  /** 验证卸载后按键、外部点击与滚动均不再触发事件。 */
  it('卸载之后 Esc / 点击 / 滚动都不再抛事件', () => {
    const { wrapper, calls } = mountMenu(stateOf('a'))
    wrapper.unmount()
    mounted = null

    press('Escape')
    document.body.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true }),
    )
    window.dispatchEvent(new Event('scroll'))

    expect(calls).toEqual([])
  })
})
