/**
 * @fileoverview 大纲操作菜单测试，验证行、段与夹头菜单项及可用性规则。
 */
import { describe, expect, it } from 'vitest'

import {
  OUTLINE_FOLDER_MENU,
  ROW_MENU_INTO_PREFIX,
  outlineRowMenu,
  outlineSectionMenu,
} from '@/pages/TwinEditor/scripts/outlineMenus'
import type { OutlineRowMenuContext } from '@/pages/TwinEditor/scripts/outlineMenus'

/**
 * 构造行菜单测试上下文。
 * @param over 需覆盖的菜单上下文属性
 */
function context(
  over: Partial<OutlineRowMenuContext> = {},
): OutlineRowMenuContext {
  return {
    searching: false,
    canMoveUp: true,
    canMoveDown: true,
    folders: [],
    folderId: null,
    ...over,
  }
}

/** 验证大纲行菜单项组成与禁用状态规则。 */
describe('行菜单', () => {
  /** 验证未归夹散行在无夹时的默认菜单项顺序。 */
  it('散行无夹时是上移/下移/复制/新建夹并移入/删除', () => {
    expect(outlineRowMenu(context()).map((item) => item.value)).toEqual([
      'move-up',
      'move-down',
      'duplicate',
      'folder-new',
      'remove',
    ])
  })

  /** 验证首行禁用上移且不禁用下移。 */
  it('头一行禁上移、末一行禁下移', () => {
    const menu = outlineRowMenu(context({ canMoveUp: false }))

    expect(menu.find((item) => item.value === 'move-up')?.disabled).toBe(true)
    expect(menu.find((item) => item.value === 'move-down')?.disabled).toBe(
      false,
    )
  })

  /** 验证搜索态下禁用上移与下移并提示原因。 */
  it('搜索态上移下移都禁用，文案点明「搜索中不能重排」', () => {
    const menu = outlineRowMenu(context({ searching: true }))
    const moves = menu.filter((item) => item.value.startsWith('move-'))

    expect(moves).toHaveLength(2)
    for (const item of moves) {
      expect(item.disabled).toBe(true)
      expect(item.label).toContain('（搜索中不能重排）')
    }
  })

  /** 验证搜索态下仍允许复制与删除。 */
  it('搜索态不禁复制与删除', () => {
    const menu = outlineRowMenu(context({ searching: true }))

    expect(menu.find((item) => item.value === 'duplicate')?.disabled).not.toBe(
      true,
    )
    expect(menu.find((item) => item.value === 'remove')?.disabled).not.toBe(
      true,
    )
  })

  /** 验证每个可选文件夹生成对应的移入菜单项。 */
  it('每个夹出一条「移入」，值是前缀加夹 id', () => {
    const menu = outlineRowMenu(
      context({
        folders: [
          { id: 'f1', label: '温度组' },
          { id: 'f2', label: '备用组' },
        ],
      }),
    )
    const into = menu.filter((item) =>
      item.value.startsWith(ROW_MENU_INTO_PREFIX),
    )

    expect(into.map((item) => item.value)).toEqual([
      `${ROW_MENU_INTO_PREFIX}f1`,
      `${ROW_MENU_INTO_PREFIX}f2`,
    ])
    expect(into[0]?.label).toBe('移入「温度组」')
  })

  /** 验证已归夹行排除当前夹的移入项并提供移出项。 */
  it('行已在的那个夹不再列「移入」，但给「移出文件夹」', () => {
    const menu = outlineRowMenu(
      context({
        folders: [
          { id: 'f1', label: '温度组' },
          { id: 'f2', label: '备用组' },
        ],
        folderId: 'f1',
      }),
    )

    expect(menu.map((item) => item.value)).toContain(
      `${ROW_MENU_INTO_PREFIX}f2`,
    )
    expect(menu.map((item) => item.value)).not.toContain(
      `${ROW_MENU_INTO_PREFIX}f1`,
    )
    expect(menu.map((item) => item.value)).toContain('folder-out')
  })

  /** 验证未归夹散行不包含移出文件夹菜单项。 */
  it('散行没有「移出文件夹」', () => {
    expect(outlineRowMenu(context()).map((item) => item.value)).not.toContain(
      'folder-out',
    )
  })

  /** 验证删除菜单项标记为危险操作。 */
  it('删除标成危险项', () => {
    expect(
      outlineRowMenu(context()).find((item) => item.value === 'remove')?.danger,
    ).toBe(true)
  })
})

/** 验证大纲分组菜单项组成规则。 */
describe('段菜单', () => {
  /** 验证部件分组菜单包含新增、批量建与新建文件夹。 */
  it('parts 段把新增与批量建并进菜单', () => {
    expect(
      outlineSectionMenu('parts', '部件').map((item) => item.value),
    ).toEqual(['add', 'bulk-add', 'folder-new'])
  })

  /** 验证部件分组新增项文案包含分组标题。 */
  it('parts 的新增项带段标题', () => {
    expect(
      outlineSectionMenu('parts', '部件').find((item) => item.value === 'add')
        ?.label,
    ).toBe('新增部件')
  })

  /** 验证非部件分组菜单仅包含新建文件夹。 */
  it('其余段只有新建文件夹', () => {
    expect(
      outlineSectionMenu('anchors', '锚点').map((item) => item.value),
    ).toEqual(['folder-new'])
  })
})

/** 验证文件夹标题菜单项组成与危险标记。 */
describe('夹头菜单', () => {
  /** 验证夹头菜单仅含重命名与标记为危险项的删除。 */
  it('只有重命名与删除两项，删除是危险项', () => {
    expect(OUTLINE_FOLDER_MENU.map((item) => item.value)).toEqual([
      'rename',
      'remove',
    ])
    expect(OUTLINE_FOLDER_MENU[1]?.danger).toBe(true)
  })

  /** 验证删除文案说明会保留文件夹内对象。 */
  it('删除的文案写明不删里面的实体', () => {
    expect(OUTLINE_FOLDER_MENU[1]?.label).toContain('保留其中的对象')
  })
})
