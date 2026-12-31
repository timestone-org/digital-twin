/** @fileoverview 大屏卡片操作定义、菜单配置及对应权限码映射。 */
import { PERMISSION_CODES } from '@dt/contracts'

// 大屏卡片支持的操作列表
export const CARD_ACTIONS = [
  'preview',
  'share',
  'edit',
  'duplicate',
  'rename',
  'validate',
  'save-as-template',
  'export',
  'delete',
] as const

/** 大屏卡片操作类型。 */
export type CardAction = (typeof CARD_ACTIONS)[number]

/** 卡片更多菜单中的操作类型。 */
export type CardMenuAction = Exclude<CardAction, 'preview'>

// 各卡片操作所需权限码映射（任一匹配即可，空数组表示无门禁）
export const CARD_ACTION_CODES: Record<CardAction, readonly string[]> = {
  preview: [],
  share: [PERMISSION_CODES.dashboardManage],
  edit: [PERMISSION_CODES.dashboardEdit],
  duplicate: [PERMISSION_CODES.dashboardManage],
  rename: [PERMISSION_CODES.dashboardEdit],
  validate: [PERMISSION_CODES.dashboardView],
  'save-as-template': [PERMISSION_CODES.dashboardManage],
  export: [PERMISSION_CODES.dashboardView],
  delete: [PERMISSION_CODES.dashboardManage],
}

/** 卡片更多菜单项配置。 */
export interface CardMenuEntry {
  action: CardMenuAction
  label: string
  /** 图标名称。 */
  icon: string
  danger?: boolean
}

// 卡片更多菜单配置列表
export const CARD_MENU: readonly CardMenuEntry[] = [
  { action: 'edit', label: '编辑', icon: 'pencil' },
  { action: 'rename', label: '重命名', icon: 'type' },
  { action: 'duplicate', label: '创建副本', icon: 'copy' },
  { action: 'validate', label: '绑定自检', icon: 'list-checks' },
  { action: 'share', label: '发布与分享', icon: 'share' },
  { action: 'save-as-template', label: '另存为模板', icon: 'save' },
  { action: 'export', label: '导出 JSON', icon: 'download' },
  { action: 'delete', label: '删除', icon: 'trash', danger: true },
]

/**
 * 将菜单项标识校验并转换为有效的卡片菜单操作；未匹配时返回 null。
 * @param value 菜单项标识
 */
export function toCardMenuAction(value: string): CardMenuAction | null {
  return CARD_MENU.find((entry) => entry.action === value)?.action ?? null
}
