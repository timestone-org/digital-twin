/**
 * @fileoverview 右键菜单条目生成与禁用状态测试。
 */
import { describe, expect, it } from 'vitest'

import {
  contextMenuGroups,
  type ContextMenuInput,
} from '@/pages/DashboardEditor/scripts/contextMenuItems'

/**
 * 构造菜单计算输入对象。
 *
 * @param over 需要覆盖的输入字段。
 */
function input(over: Partial<ContextMenuInput> = {}): ContextMenuInput {
  return {
    nodeId: 'a',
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
  }
}

/**
 * 提取生成后的所有菜单项文案。
 *
 * @param over 需要覆盖的输入字段。
 */
function labels(over: Partial<ContextMenuInput> = {}): string[] {
  return contextMenuGroups(input(over)).flatMap((group) =>
    group.items.map((item) => item.label),
  )
}

/**
 * 按动作标识查找对应的菜单项。
 *
 * @param action 动作标识。
 * @param over 需要覆盖的输入字段。
 */
function entryOf(action: string, over: Partial<ContextMenuInput> = {}) {
  return contextMenuGroups(input(over))
    .flatMap((group) => group.items)
    .find((item) => item.action === action)
}

/** 验证不同右键落点下的菜单分组、文案、快捷键提示与危险标记。 */
describe('条目表', () => {
  /** 验证节点右键时返回完整的分组与菜单项顺序。 */
  it('落在节点上：层序自成一组，再是定位/复制/再制/删除，显隐锁定与选中画布各自成组', () => {
    expect(labels()).toEqual([
      '置顶',
      '上移一层',
      '下移一层',
      '置底',
      '定位到此节点',
      '复制',
      '再制',
      '删除',
      '隐藏本节点',
      '锁定本节点',
      '选中画布',
    ])
    expect(contextMenuGroups(input())).toHaveLength(4)
  })

  /** 验证空白处右键时仅返回画布操作与适应窗口分组。 */
  it('落在空白处：粘贴全选，适应窗口单独一组', () => {
    expect(labels({ nodeId: null })).toEqual(['粘贴', '全选', '适应窗口'])
    expect(contextMenuGroups(input({ nodeId: null }))).toHaveLength(2)
  })

  /** 验证快捷键提示跟随平台修饰键变化且无快捷键项返回空字符串。 */
  it('快捷键提示跟着平台的修饰键走，没绑快捷键的给空串', () => {
    expect(entryOf('copy')?.keys).toBe('⌘ C')
    expect(entryOf('paste', { nodeId: null, mod: 'Ctrl' })?.keys).toBe('Ctrl V')
    expect(entryOf('forward')?.keys).toBe('⌘ ]')
    expect(entryOf('front')?.keys).toBe('⌘ ⇧ ]')
    expect(entryOf('center')?.keys).toBe('')
    expect(entryOf('select-canvas')?.keys).toBe('Esc')
    expect(entryOf('select-canvas')?.disabled).toBe(false)
    expect(entryOf('select-canvas')?.danger).toBe(false)
  })

  /** 验证删除动作标记为危险操作。 */
  it('删除是危险动作', () => {
    expect(entryOf('remove')?.danger).toBe(true)
    expect(entryOf('copy')?.danger).toBe(false)
  })
})

/** 验证各项菜单操作在不同可用状态下的禁用与文案切换。 */
describe('置灰', () => {
  /** 验证位于最顶层时置顶与上移菜单项均禁用。 */
  it('已经在这一层最上面时，置顶与上移一起置灰', () => {
    expect(entryOf('forward', { canForward: false })?.disabled).toBe(true)
    expect(entryOf('front', { canForward: false })?.disabled).toBe(true)
    expect(entryOf('back', { canForward: false })?.disabled).toBe(false)
  })

  /** 验证位于最底层时置底与下移菜单项均禁用。 */
  it('已经在最下面时，置底与下移一起置灰', () => {
    expect(entryOf('backward', { canBackward: false })?.disabled).toBe(true)
    expect(entryOf('back', { canBackward: false })?.disabled).toBe(true)
    expect(entryOf('front', { canBackward: false })?.disabled).toBe(false)
  })

  /** 验证不可复制时复制与再制菜单项均禁用。 */
  it('选中集里没有可复制的根时复制与再制一起置灰', () => {
    expect(entryOf('copy')?.disabled).toBe(false)
    expect(entryOf('copy', { canCopy: false })?.disabled).toBe(true)
    expect(entryOf('duplicate')?.disabled).toBe(false)
    expect(entryOf('duplicate', { canCopy: false })?.disabled).toBe(true)
  })

  /** 验证剪贴板为空时粘贴菜单项禁用。 */
  it('剪贴板空时粘贴置灰', () => {
    const blank = { nodeId: null }
    expect(entryOf('paste', blank)?.disabled).toBe(false)
    expect(entryOf('paste', { ...blank, canPaste: false })?.disabled).toBe(true)
  })

  /** 验证没有可选节点时全选菜单项禁用。 */
  it('一个顶层节点都没有时全选置灰', () => {
    const blank = { nodeId: null }
    expect(entryOf('select-all', blank)?.disabled).toBe(false)
    expect(
      entryOf('select-all', { ...blank, canSelectAll: false })?.disabled,
    ).toBe(true)
  })

  /** 验证已处于适应窗口状态时适应窗口菜单项禁用。 */
  it('已经在适应窗口档时适应窗口置灰', () => {
    const blank = { nodeId: null }
    expect(entryOf('fit', blank)?.disabled).toBe(false)
    expect(entryOf('fit', { ...blank, isFitted: true })?.disabled).toBe(true)
  })

  /** 验证锁定菜单项按节点当前锁定状态双向切换文案且保持可用。 */
  it('锁定是双向开关：已锁定的节点给「解锁本节点」且不置灰', () => {
    expect(entryOf('toggle-lock')?.label).toBe('锁定本节点')
    expect(entryOf('toggle-lock')?.disabled).toBe(false)
    expect(entryOf('toggle-lock', { isNodeLocked: true })?.label).toBe(
      '解锁本节点',
    )
    expect(entryOf('toggle-lock', { isNodeLocked: true })?.disabled).toBe(false)
  })

  /** 验证显隐菜单项按节点当前可见状态双向切换文案且保持可用。 */
  it('显隐是双向开关：已隐藏的节点给「显示本节点」且不置灰', () => {
    expect(entryOf('hide')?.label).toBe('隐藏本节点')
    expect(entryOf('hide')?.disabled).toBe(false)
    const hidden = entryOf('hide', { isNodeVisible: false })
    expect(hidden?.label).toBe('显示本节点')
    expect(hidden?.disabled).toBe(false)
  })
})

/** 验证子编辑器菜单入口的展示条件与分组顺序。 */
describe('子编辑器入口', () => {
  /** 验证仅当节点声明子编辑器时展示入口并使用声明文案。 */
  it('清单声明了子编辑器才摆这一条，且用声明里的文案', () => {
    const groups = contextMenuGroups(
      input({ nodeId: 'n1', subEditorLabel: '自定义卡片' }),
    )
    const entry = groups
      .flatMap((group) => group.items)
      .find((one) => one.action === 'customize')

    expect(entry?.label).toBe('自定义卡片…')
  })

  /** 验证未声明子编辑器时不展示入口。 */
  it('没声明的模块一条都不摆', () => {
    const groups = contextMenuGroups(input({ nodeId: 'n1' }))

    expect(
      groups.flatMap((group) => group.items).map((one) => one.action),
    ).not.toContain('customize')
  })

  /** 验证空白处右键不展示子编辑器入口。 */
  it('空白处右键不摆它', () => {
    const groups = contextMenuGroups(
      input({ nodeId: null, subEditorLabel: '自定义卡片' }),
    )

    expect(
      groups.flatMap((group) => group.items).map((one) => one.action),
    ).not.toContain('customize')
  })

  /** 验证子编辑器入口独立成组并位于层序与画布动作之间。 */
  it('排在层序之后、画布动作之前，与「在画布上摆弄它」分开成组', () => {
    const groups = contextMenuGroups(
      input({ nodeId: 'n1', subEditorLabel: '自定义卡片' }),
    )

    expect(groups.map((group) => group.key)).toEqual([
      'node-order',
      'node-sub-editor',
      'node',
      'node-visibility',
      'node-canvas',
    ])
  })
})
