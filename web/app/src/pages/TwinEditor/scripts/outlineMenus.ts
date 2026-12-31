/** @fileoverview 大纲行、分组头与文件夹头的菜单项及语义动作定义。 */
import type { DtMenuItem } from '@dt/contracts'

import type { TwinEntityKind } from './types'

export const ROW_MENU_INTO_PREFIX = 'folder-into:' // 移入文件夹菜单值前缀

/** 大纲行向外部派发的语义动作联合类型。 */
export type OutlineRowAction =
  | { type: 'select' }
  | { type: 'toggle-visible' }
  | { type: 'move'; delta: number }
  | { type: 'duplicate' }
  | { type: 'remove-request' }
  | { type: 'remove-confirm' }
  | { type: 'remove-cancel' }
  | { type: 'folder-into'; folderId: string }
  | { type: 'folder-out' }
  | { type: 'folder-new' }

/** 生成大纲行菜单所需的上下文状态。 */
export interface OutlineRowMenuContext {
  /** 是否处于搜索态。 */
  searching: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  /** 同分组内的可选文件夹列表。 */
  folders: readonly { id: string; label: string }[]
  /** 行当前所属文件夹标识；未归属时为空值。 */
  folderId: string | null
}

/**
 * 生成大纲行操作菜单项列表。
 * @param context 当前行的菜单上下文
 */
export function outlineRowMenu(context: OutlineRowMenuContext): DtMenuItem[] {
  const suffix = context.searching ? '（搜索中不能重排）' : ''
  const items: DtMenuItem[] = [
    {
      value: 'move-up',
      label: `上移${suffix}`,
      icon: 'chevron-up',
      disabled: context.searching || !context.canMoveUp,
    },
    {
      value: 'move-down',
      label: `下移${suffix}`,
      icon: 'chevron-down',
      disabled: context.searching || !context.canMoveDown,
    },
    { value: 'duplicate', label: '复制', icon: 'copy' },
  ]
  for (const folder of context.folders) {
    if (folder.id === context.folderId) continue
    items.push({
      value: `${ROW_MENU_INTO_PREFIX}${folder.id}`,
      label: `移入「${folder.label}」`,
      icon: 'folder',
    })
  }
  if (context.folderId !== null) {
    items.push({
      value: 'folder-out',
      label: '移出文件夹',
      icon: 'folder-open',
    })
  }
  items.push({ value: 'folder-new', label: '新建文件夹并移入', icon: 'folder' })
  items.push({ value: 'remove', label: '删除', icon: 'trash', danger: true })
  return items
}

/**
 * 生成大纲实体分组头操作菜单项列表。
 * @param kind 实体类别
 * @param title 分组显示标题
 */
export function outlineSectionMenu(
  kind: TwinEntityKind,
  title: string,
): DtMenuItem[] {
  const items: DtMenuItem[] = []
  if (kind === 'parts') {
    items.push({ value: 'add', label: `新增${title}`, icon: 'plus' })
    items.push({ value: 'bulk-add', label: '从模型节点批量建', icon: 'layers' })
  }
  items.push({ value: 'folder-new', label: '新建文件夹', icon: 'folder' })
  return items
}

// 文件夹头操作菜单项
export const OUTLINE_FOLDER_MENU: readonly DtMenuItem[] = [
  { value: 'rename', label: '重命名', icon: 'pencil' },
  {
    value: 'remove',
    label: '删除文件夹（保留其中的对象）',
    icon: 'trash',
    danger: true,
  },
]
