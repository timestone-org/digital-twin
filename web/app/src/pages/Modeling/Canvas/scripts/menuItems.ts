/** @fileoverview 画布右键菜单配置模块，依据当前选择与画布状态生成菜单分组、标签、快捷键与可用状态。 */
import { ALIGN_KINDS } from './nodeLayout'
import type { AlignKind } from './nodeLayout'

/** 右键菜单动作标识联合类型。 */
export type MenuAction =
  | 'config'
  | 'result'
  | 'rename'
  | 'copy'
  | 'duplicate'
  | 'paste'
  | 'disconnect'
  | 'select-all'
  | 'auto-layout'
  | 'fit'
  | 'remove'
  | `align:${AlignKind}`
  | 'spread:x'
  | 'spread:y'

/** 单条右键菜单项配置。 */
export interface MenuEntry {
  action: MenuAction
  label: string
  /** 快捷键提示文案；无快捷键时为空串。 */
  keys: string
  disabled: boolean
  /** 是否标记为危险操作。 */
  danger: boolean
}

/** 右键菜单分组。 */
export interface MenuGroup {
  key: string
  items: readonly MenuEntry[]
}

/** 计算右键菜单条目所需的画布状态快照。 */
export interface MenuInput {
  /** 右键命中的节点标识；未命中时为 null。 */
  nodeId: string | null
  /** 右键命中的边标识；未命中时为 null。 */
  edgeId: string | null
  /** 当前选中的节点数量。 */
  selectedCount: number
  /** 目标节点是否存在入边。 */
  hasIncoming: boolean
  /** 目标节点是否存在可查看结果。 */
  hasResult: boolean
  canPaste: boolean
  hasNodes: boolean
  /** 是否处于只读模式。 */
  isReadonly: boolean
  /** 当前平台的修饰键显示名。 */
  mod: string
}

// 对齐动作对应的中文菜单标签。
const ALIGN_LABELS: Record<AlignKind, string> = {
  left: '左对齐',
  'center-x': '水平居中',
  right: '右对齐',
  top: '顶对齐',
  'center-y': '垂直居中',
  bottom: '底对齐',
}

/**
 * 构建单条菜单项对象。
 * @param action 菜单动作标识
 * @param label 菜单显示标签
 * @param over 可选的快捷键、禁用与危险状态覆盖项
 */
function entry(
  action: MenuAction,
  label: string,
  over: Partial<Omit<MenuEntry, 'action' | 'label'>> = {},
): MenuEntry {
  return {
    action,
    label,
    keys: over.keys ?? '',
    disabled: over.disabled ?? false,
    danger: over.danger ?? false,
  }
}

/**
 * 构建节点打开分组菜单。
 * @param input 当前画布菜单状态
 */
function openGroup(input: MenuInput): MenuGroup | null {
  if (input.nodeId === null) return null
  return {
    key: 'open',
    items: [
      entry('config', '参数', { keys: '双击' }),
      entry('result', '结果', { disabled: !input.hasResult }),
    ],
  }
}

/**
 * 构建节点对齐与分布分组菜单。
 * @param input 当前画布菜单状态
 */
function alignGroup(input: MenuInput): MenuGroup | null {
  if (input.selectedCount < 2 || input.isReadonly) return null
  const spread = input.selectedCount < 3
  return {
    key: 'align',
    items: [
      ...ALIGN_KINDS.map((kind) => entry(`align:${kind}`, ALIGN_LABELS[kind])),
      entry('spread:x', '水平等距', { disabled: spread }),
      entry('spread:y', '垂直等距', { disabled: spread }),
    ],
  }
}

/**
 * 构建节点编辑与剪贴板分组菜单。
 * @param input 当前画布菜单状态
 */
function editGroup(input: MenuInput): MenuGroup {
  const locked = input.isReadonly
  const onNode = input.nodeId !== null
  return {
    key: 'edit',
    items: [
      entry('rename', '改名', {
        keys: 'F2',
        disabled: locked || !onNode,
      }),
      entry('copy', '复制', {
        keys: `${input.mod}C`,
        disabled: input.selectedCount === 0,
      }),
      entry('duplicate', '再制', {
        keys: `${input.mod}D`,
        disabled: locked || input.selectedCount === 0,
      }),
      entry('paste', '粘贴', {
        keys: `${input.mod}V`,
        disabled: locked || !input.canPaste,
      }),
      entry('disconnect', '断开接进来的线', {
        disabled: locked || !onNode || !input.hasIncoming,
      }),
    ],
  }
}

/**
 * 构建画布整体操作分组菜单。
 * @param input 当前画布菜单状态
 */
function canvasGroup(input: MenuInput): MenuGroup {
  return {
    key: 'canvas',
    items: [
      entry('select-all', '全选', {
        keys: `${input.mod}A`,
        disabled: !input.hasNodes,
      }),
      entry('auto-layout', '一键整理', {
        disabled: input.isReadonly || !input.hasNodes,
      }),
      entry('fit', '适应视图', { disabled: !input.hasNodes }),
    ],
  }
}

/**
 * 构建删除操作分组菜单。
 * @param input 当前画布菜单状态
 */
function removeGroup(input: MenuInput): MenuGroup | null {
  if (input.isReadonly) return null
  if (input.edgeId === null && input.selectedCount === 0) return null
  return {
    key: 'remove',
    items: [
      entry('remove', input.edgeId === null ? '删除' : '删掉这条线', {
        keys: 'Delete',
        danger: true,
      }),
    ],
  }
}

/**
 * 根据当前状态生成非空的右键菜单分组列表。
 * @param input 当前画布菜单状态
 */
export function groupsFor(input: MenuInput): MenuGroup[] {
  const groups = [
    openGroup(input),
    alignGroup(input),
    editGroup(input),
    canvasGroup(input),
    removeGroup(input),
  ]
  return groups.filter(
    (group): group is MenuGroup => group !== null && group.items.length > 0,
  )
}
