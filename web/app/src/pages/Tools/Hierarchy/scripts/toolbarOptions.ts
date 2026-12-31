/** @fileoverview 层级图工作栏的对齐、编辑菜单、导出格式与桌面溢出项配置。 */
import type { DtMenuItem, DtToolbarItem } from '@dt/contracts'
import type { Alignment } from './geometry'
import type { ExportFormat } from './types'

// 支持导出的文件格式菜单项
export const HIERARCHY_EXPORT_FORMATS: readonly DtMenuItem[] = [
  { value: 'svg', label: 'SVG · 可编辑矢量图', icon: 'image' },
  { value: 'png', label: 'PNG · 高清图片', icon: 'image' },
  { value: 'pdf', label: 'PDF · 矢量打印', icon: 'ruler' },
  { value: 'json', label: 'JSON · 完整项目配置', icon: 'folder' },
  { value: 'xlsx', label: 'Excel · 批量编辑配置', icon: 'table' },
]

// 合法对齐与分布方式集合
const ALIGNMENTS: ReadonlySet<string> = new Set([
  'left',
  'center',
  'right',
  'top',
  'middle',
  'bottom',
  'horizontal',
  'vertical',
])

// 合法导出格式集合
const EXPORT_FORMATS: ReadonlySet<string> = new Set([
  'svg',
  'png',
  'pdf',
  'json',
  'xlsx',
])

/**
 * 判断字符串是否为有效的对齐方式。
 * @param value 待校验的字符串
 */
export function isAlignment(value: string): value is Alignment {
  return ALIGNMENTS.has(value)
}

/**
 * 判断字符串是否为有效的导出格式。
 * @param value 待校验的字符串
 */
export function isExportFormat(value: string): value is ExportFormat {
  return EXPORT_FORMATS.has(value)
}

/**
 * 生成节点对齐与等距分布菜单项。
 * @param selectionCount 当前选中的节点数量
 */
export function buildAlignOptions(selectionCount: number): DtMenuItem[] {
  return [
    { value: 'left', label: '左对齐', icon: 'align-left' },
    { value: 'center', label: '水平居中', icon: 'align-center-horizontal' },
    { value: 'right', label: '右对齐', icon: 'align-right' },
    { value: 'top', label: '顶对齐', icon: 'align-top' },
    { value: 'middle', label: '垂直居中', icon: 'align-center-vertical' },
    { value: 'bottom', label: '底对齐', icon: 'align-bottom' },
    {
      value: 'horizontal',
      label: '水平等距',
      icon: 'distribute-horizontal',
      disabled: selectionCount < 3,
    },
    {
      value: 'vertical',
      label: '垂直等距',
      icon: 'distribute-vertical',
      disabled: selectionCount < 3,
    },
  ]
}

/** 构造工具栏菜单与溢出项所需的编辑器状态快照。 */
export interface ToolbarStateSnapshot {
  isEditable: boolean
  readonly: boolean
  busy: boolean
  hasNodes: boolean
  canUndo: boolean
  canRedo: boolean
  selectionCount: number
  hasEdgeSelection: boolean
}

/**
 * 生成窄栏编辑工具下拉菜单项。
 * @param state 工具栏状态快照
 * @param alignOptions 对齐与分布菜单项
 */
export function buildCompactEditOptions(
  state: ToolbarStateSnapshot,
  alignOptions: readonly DtMenuItem[],
): DtMenuItem[] {
  return [
    { value: 'undo', label: '撤销', icon: 'undo', disabled: !state.canUndo },
    { value: 'redo', label: '重做', icon: 'redo', disabled: !state.canRedo },
    {
      value: 'arrange',
      label: '整理画布',
      icon: 'workflow',
      disabled: !state.hasNodes,
    },
    ...alignOptions.map((item) => ({
      ...item,
      disabled: state.selectionCount < 2 || item.disabled === true,
    })),
    {
      value: 'remove',
      label: '删除选中',
      icon: 'trash',
      danger: true,
      disabled: !state.selectionCount && !state.hasEdgeSelection,
    },
  ]
}

/**
 * 生成桌面端自适应溢出工具栏项清单。
 * @param state 工具栏状态快照
 */
export function buildDesktopToolItems(
  state: ToolbarStateSnapshot,
): DtToolbarItem[] {
  const items: DtToolbarItem[] = [
    {
      id: 'projects',
      label: '项目列表',
      icon: 'folder',
      priority: 3,
      group: '面板',
      minWidth: 32,
    },
    {
      id: 'inspector',
      label: '配置面板',
      icon: 'settings',
      priority: 3,
      group: '面板',
      minWidth: 32,
    },
  ]
  if (state.isEditable) {
    items.push(
      {
        id: 'undo',
        label: '撤销',
        icon: 'undo',
        shortcut: '⌘Z',
        priority: 1,
        group: '编辑',
        disabled: state.busy || !state.canUndo,
        minWidth: 32,
      },
      {
        id: 'redo',
        label: '重做',
        icon: 'redo',
        shortcut: '⌘⇧Z',
        priority: 1,
        group: '编辑',
        disabled: state.busy || !state.canRedo,
        minWidth: 32,
      },
      {
        id: 'remove',
        label: '删除选中',
        icon: 'trash',
        danger: true,
        priority: 2,
        group: '编辑',
        disabled:
          state.busy || (!state.selectionCount && !state.hasEdgeSelection),
        minWidth: 32,
      },
      {
        id: 'arrange',
        label: '整理画布',
        icon: 'workflow',
        priority: 2,
        group: '排版',
        disabled: state.busy || !state.hasNodes,
        minWidth: 92,
      },
      {
        id: 'align',
        label: '对齐与分布',
        icon: 'align-left',
        priority: 2,
        group: '排版',
        keepOpen: true,
        disabled: state.busy || state.selectionCount < 2,
        minWidth: 108,
      },
    )
    if (state.selectionCount > 0) {
      items.push({
        id: 'selection',
        label: `已选 ${state.selectionCount} 个节点`,
        priority: 4,
        group: '状态',
        keepOpen: true,
        minWidth: 100,
      })
    }
  } else {
    items.push({
      id: 'modeHint',
      label: state.readonly
        ? '只读模式 · 可浏览关系、生成与导出图纸'
        : '可在配置面板调整图纸宽度',
      priority: 4,
      group: '提示',
      keepOpen: true,
      minWidth: 160,
    })
  }
  return items
}
