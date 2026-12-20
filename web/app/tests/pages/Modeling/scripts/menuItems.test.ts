/** @fileoverview 验证右键菜单条目显隐、禁用状态与视口位置约束。 */
import { describe, expect, it } from 'vitest'

import type {
  MenuAction,
  MenuInput,
} from '@/pages/Modeling/Canvas/scripts/menuItems'
import { groupsFor } from '@/pages/Modeling/Canvas/scripts/menuItems'
import {
  clampMenu,
  menuHeightOf,
} from '@/pages/Modeling/Canvas/scripts/menuPosition'

/**
 * 构造菜单计算所需的默认上下文。
 * @param over 覆盖默认字段的上下文属性
 */
function input(over: Partial<MenuInput> = {}): MenuInput {
  return {
    nodeId: null,
    edgeId: null,
    selectedCount: 0,
    hasIncoming: false,
    hasResult: false,
    canPaste: false,
    hasNodes: true,
    isReadonly: false,
    mod: '⌘',
    ...over,
  }
}

/**
 * 获取当前上下文下展示的全部菜单动作标识。
 * @param over 覆盖默认字段的上下文属性
 */
function actionsIn(over: Partial<MenuInput> = {}): MenuAction[] {
  return groupsFor(input(over)).flatMap((group) =>
    group.items.map((item) => item.action),
  )
}

/**
 * 查找当前上下文下指定动作对应的菜单项。
 * @param action 目标菜单动作标识
 * @param over 覆盖默认字段的上下文属性
 */
function entryOf(action: MenuAction, over: Partial<MenuInput> = {}) {
  return groupsFor(input(over))
    .flatMap((group) => group.items)
    .find((item) => item.action === action)
}

/** 验证右键菜单在不同上下文下展示的条目集合。 */
describe('该摆哪些条目', () => {
  /** 验证空白区域右键不展示参数与结果入口。 */
  it('落在空白处时没有「参数」「结果」', () => {
    expect(actionsIn()).not.toContain('config')
    expect(actionsIn()).not.toContain('result')
  })

  /** 验证节点右键展示参数入口。 */
  it('落在节点上时才有「参数」', () => {
    expect(actionsIn({ nodeId: 'n1' })).toContain('config')
  })

  /** 验证选中节点不足两张时不展示对齐分组。 */
  it('选中不足两张时整组对齐都不出现', () => {
    expect(actionsIn({ selectedCount: 1 })).not.toContain('align:left')
  })

  /** 验证两张时展示对齐且等距需三张才可用。 */
  it('选中两张就摆出对齐，等距要三张才亮', () => {
    expect(actionsIn({ selectedCount: 2 })).toContain('align:left')
    expect(entryOf('spread:x', { selectedCount: 2 })?.disabled).toBe(true)
    expect(entryOf('spread:x', { selectedCount: 3 })?.disabled).toBe(false)
  })

  /** 验证只读状态下隐藏对齐与删除条目。 */
  it('只读时对齐与删除整组都不出现', () => {
    const actions = actionsIn({ selectedCount: 3, isReadonly: true })

    expect(actions).not.toContain('align:left')
    expect(actions).not.toContain('remove')
  })

  /** 验证连线右键的删除文案指明删除对象为连线。 */
  it('落在线上时删的是那条线，文案也说出来', () => {
    expect(entryOf('remove', { edgeId: 'e1' })?.label).toContain('线')
  })

  /** 验证无选中且未命中连线时不展示删除条目。 */
  it('什么都没选中、也没落在线上时不摆删除', () => {
    expect(actionsIn()).not.toContain('remove')
  })
})

/** 验证菜单项的禁用条件、快捷键提示与危险样式。 */
describe('置灰', () => {
  /** 验证只读状态下参数菜单项保持可点击。 */
  it('只读时「参数」仍点得开，弹窗只读', () => {
    expect(
      entryOf('config', { nodeId: 'n1', isReadonly: true })?.disabled,
    ).toBe(false)
  })

  /** 验证剪贴板为空时禁用粘贴条目。 */
  it('剪贴板空着时「粘贴」点不动', () => {
    expect(entryOf('paste')?.disabled).toBe(true)
    expect(entryOf('paste', { canPaste: true })?.disabled).toBe(false)
  })

  /** 验证未选中对象时禁用复制条目。 */
  it('没选中东西时「复制」点不动', () => {
    expect(entryOf('copy')?.disabled).toBe(true)
    expect(entryOf('copy', { selectedCount: 1 })?.disabled).toBe(false)
  })

  /** 验证节点无入边时禁用断开条目。 */
  it('没有接进来的线时「断开」点不动', () => {
    expect(entryOf('disconnect', { nodeId: 'n1' })?.disabled).toBe(true)
    expect(
      entryOf('disconnect', { nodeId: 'n1', hasIncoming: true })?.disabled,
    ).toBe(false)
  })

  /** 验证无运行结果时禁用结果条目。 */
  it('没有结果时「结果」点不动', () => {
    expect(entryOf('result', { nodeId: 'n1' })?.disabled).toBe(true)
  })

  /** 验证空图状态下禁用全选、自动布局与适应视图。 */
  it('空图时「全选」「一键整理」「适应视图」都点不动', () => {
    for (const action of ['select-all', 'auto-layout', 'fit'] as const) {
      expect(entryOf(action, { hasNodes: false })?.disabled).toBe(true)
    }
  })

  /** 验证快捷键文案随平台修饰键参数变化。 */
  it('快捷键提示跟着平台走', () => {
    expect(entryOf('copy', { selectedCount: 1 })?.keys).toBe('⌘C')
    expect(entryOf('copy', { selectedCount: 1, mod: 'Ctrl' })?.keys).toBe(
      'CtrlC',
    )
  })

  /** 验证删除菜单项标记为危险样式。 */
  it('删除是危险色', () => {
    expect(entryOf('remove', { selectedCount: 1 })?.danger).toBe(true)
  })
})

/** 验证菜单坐标夹紧与高度估算逻辑。 */
describe('菜单落点', () => {
  /** 验证靠近视口右下角时菜单坐标向内收束。 */
  it('贴右下角时往回收，不被顶出视口', () => {
    const at = clampMenu(
      { x: 1900, y: 1000 },
      { width: 1920, height: 1080 },
      { items: 5, groups: 2 },
    )

    expect(at.x).toBeLessThan(1900)
    expect(at.y).toBeLessThan(1000)
  })

  /** 验证视口小于菜单尺寸时坐标不出现负值。 */
  it('视口比菜单还小时也不会跑到负坐标去', () => {
    const at = clampMenu(
      { x: 10, y: 10 },
      { width: 200, height: 200 },
      { items: 20, groups: 5 },
    )

    expect(at.x).toBeGreaterThanOrEqual(0)
    expect(at.y).toBeGreaterThanOrEqual(0)
  })

  /** 验证菜单估算高度随条目与分组数量增加而增长。 */
  it('高度按当前条目数算，条目少时不多让', () => {
    expect(menuHeightOf(3, 1)).toBeLessThan(menuHeightOf(20, 5))
  })
})
