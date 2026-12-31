/**
 * @fileoverview 验证大屏卡片动作与权限码映射及更多操作菜单配置的完整性。
 */
import { describe, expect, it } from 'vitest'
import { PERMISSION_CODES } from '@dt/contracts'
import { ICONS } from '@dt/ui'

import {
  CARD_ACTIONS,
  CARD_ACTION_CODES,
  CARD_MENU,
  toCardMenuAction,
} from '@/pages/Home/scripts/cardActions'

const KNOWN_CODES: readonly string[] = Object.values(PERMISSION_CODES) // 已发布的全部权限码

/** 卡片动作与权限码映射契约。 */
describe('动作 × 权限码', () => {
  /** 验证全部动作均存在权限映射条目。 */
  it('九个动作各有一条映射', () => {
    expect(Object.keys(CARD_ACTION_CODES).sort()).toEqual(
      [...CARD_ACTIONS].sort(),
    )
  })

  /** 验证映射中的权限码均为已发布权限码。 */
  it('映射里的码都是已发布的权限码', () => {
    for (const codes of Object.values(CARD_ACTION_CODES)) {
      for (const code of codes) expect(KNOWN_CODES).toContain(code)
    }
  })

  /** 验证预览动作无需额外权限码。 */
  it('预览不设门禁——卡片能被看见就意味着能预览', () => {
    expect(CARD_ACTION_CODES.preview).toEqual([])
  })

  /** 验证管理类动作均要求管理权限。 */
  it('删除、发布、复制、另存为模板都要 manage', () => {
    for (const action of [
      'delete',
      'share',
      'duplicate',
      'save-as-template',
    ] as const) {
      expect(CARD_ACTION_CODES[action]).toContain(
        PERMISSION_CODES.dashboardManage,
      )
    }
  })

  /** 验证自检与导出仅要求查看权限。 */
  it('自检与导出只要读权限', () => {
    expect(CARD_ACTION_CODES.validate).toEqual([PERMISSION_CODES.dashboardView])
    expect(CARD_ACTION_CODES.export).toEqual([PERMISSION_CODES.dashboardView])
  })
})

/** 卡片更多操作菜单配置契约。 */
describe('⋯ 菜单', () => {
  /** 验证菜单包含除预览外的全部动作且无重复或遗漏。 */
  it('装的是 preview 之外的全部动作，不重不漏', () => {
    expect(CARD_MENU.map((entry) => entry.action).sort()).toEqual(
      CARD_ACTIONS.filter((action) => action !== 'preview')
        .slice()
        .sort(),
    )
  })

  /** 验证菜单图标均已注册且编辑与重命名图标互不相同。 */
  it('每一项的图标都在 DtIcon 注册表里，且编辑与重命名图标不重复', () => {
    for (const entry of CARD_MENU) {
      expect(Object.keys(ICONS)).toContain(entry.icon)
    }
    const editIcon = CARD_MENU.find((entry) => entry.action === 'edit')?.icon
    const renameIcon = CARD_MENU.find(
      (entry) => entry.action === 'rename',
    )?.icon
    expect(editIcon).not.toBe(renameIcon)
  })

  /** 验证仅删除菜单项标记为危险样式。 */
  it('只有删除是危险色', () => {
    const danger = CARD_MENU.filter((entry) => entry.danger === true)
    expect(danger.map((entry) => entry.action)).toEqual(['delete'])
  })

  /** 验证每个菜单项值均能还原为有效的菜单动作。 */
  it('每一项的 value 都收得回闭合集合', () => {
    for (const entry of CARD_MENU) {
      expect(toCardMenuAction(entry.action)).toBe(entry.action)
    }
  })

  /** 验证未识别或非菜单动作值返回空值。 */
  it('认不出的 value 给 null，不冒充成某个动作', () => {
    expect(toCardMenuAction('preview')).toBeNull()
    expect(toCardMenuAction('nope')).toBeNull()
  })
})
