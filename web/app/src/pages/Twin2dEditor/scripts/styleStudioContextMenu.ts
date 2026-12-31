/**
 * @fileoverview 节点样式工作台画布右键菜单的数据契约、重叠图层项生成、快捷动作列表构建与视口钳位函数。
 */
import type { Twin2dPrim } from '@dt/twin2d'

import type { StudioPrimHit } from './styleStudioPicking'

/** 右键菜单单条重叠图层选项。 */
export interface StudioContextOverlapItem {
  primId: string
  label: string
  summary: string
  isSelected: boolean
  isLocked: boolean
  isPointerNone: boolean
}

/** 右键菜单支持的图元快捷操作类型。 */
export type StyleStudioMenuAction =
  | 'toggle-lock'
  | 'toggle-hidden'
  | 'order-forward'
  | 'order-backward'
  | 'convert-abs'
  | 'copy'
  | 'remove'

/** 右键菜单单条动作项定义。 */
export interface StyleStudioMenuItem {
  action: StyleStudioMenuAction
  label: string
  keys: string
  danger: boolean
  disabled: boolean
}

/** 右键上下文菜单的完整展示状态。 */
export interface StyleStudioContextMenuState {
  x: number
  y: number
  targetPrimId: string
  overlapping: readonly StudioContextOverlapItem[]
  items: readonly StyleStudioMenuItem[]
}

const MENU_EST_WIDTH = 224 // 右键菜单估算宽度（像素）
const MENU_EST_HEIGHT = 320 // 右键菜单估算高度（像素）
const MENU_ROW_HEIGHT = 31 // 右键菜单单行估算高度（像素）
const MENU_SECTION_CHROME = 36 // 重叠图层标题与分隔线估算高度（像素）
const MENU_PADDING = 12 // 菜单容器上下内边距估算值（像素）
const VIEWPORT_MARGIN = 8 // 菜单距视口边缘的最小留白（像素）

/**
 * 依据重叠图层数与操作项数估算右键菜单高度，供首次渲染前预钳位使用。
 * @param menu 右键菜单状态
 */
export function estimateStudioMenuHeight(
  menu: StyleStudioContextMenuState,
): number {
  const showOverlap =
    menu.overlapping.length >= 2 ||
    menu.overlapping.some((item) => item.isLocked)
  const overlapHeight = showOverlap
    ? MENU_SECTION_CHROME + menu.overlapping.length * MENU_ROW_HEIGHT
    : 0
  return Math.max(
    MENU_ROW_HEIGHT,
    MENU_PADDING + overlapHeight + menu.items.length * MENU_ROW_HEIGHT,
  )
}

/**
 * 将右键菜单的锚点坐标钳制在浏览器视口可见范围内。
 * @param x 原始水平坐标
 * @param y 原始垂直坐标
 * @param viewportW 视口宽度
 * @param viewportH 视口高度
 * @param menuW 菜单实际或估算宽度
 * @param menuH 菜单实际或估算高度
 */
export function clampStudioMenuPosition(
  x: number,
  y: number,
  viewportW: number,
  viewportH: number,
  menuW = MENU_EST_WIDTH,
  menuH = MENU_EST_HEIGHT,
): { x: number; y: number } {
  const maxX = Math.max(VIEWPORT_MARGIN, viewportW - menuW - VIEWPORT_MARGIN)
  const maxY = Math.max(VIEWPORT_MARGIN, viewportH - menuH - VIEWPORT_MARGIN)
  return {
    x: Math.min(Math.max(VIEWPORT_MARGIN, x), maxX),
    y: Math.min(Math.max(VIEWPORT_MARGIN, y), maxY),
  }
}

/**
 * 将坐标命中栈转换为右键菜单展示的重叠图层选项列表。
 * @param hits 包含锁定图元的完整命中栈
 * @param selectedPrim 当前选中的图元 ID
 */
export function buildStudioOverlapItems(
  hits: readonly StudioPrimHit[],
  selectedPrim: string,
): StudioContextOverlapItem[] {
  return hits.map((hit) => ({
    primId: hit.item.prim.id,
    label: hit.item.label,
    summary: hit.item.summary,
    isSelected: hit.item.prim.id === selectedPrim,
    isLocked: hit.isLocked,
    isPointerNone: hit.item.isPointerNone,
  }))
}

/**
 * 构建指定目标图元的右键快捷操作菜单项。
 * @param input 目标图元、锁定态与是否处于变体录制态
 */
export function buildStudioMenuItems(input: {
  prim: Twin2dPrim | null
  isLocked: boolean
  isRecording: boolean
}): StyleStudioMenuItem[] {
  const { prim, isLocked, isRecording } = input
  if (prim === null) return []
  const items: StyleStudioMenuItem[] = [
    {
      action: 'toggle-lock',
      label: isLocked ? '解锁图元（恢复点选）' : '锁定图元（点击透传下层）',
      keys: 'L',
      danger: false,
      disabled: false,
    },
    {
      action: 'toggle-hidden',
      label: prim.hidden ? '显示图元' : '隐藏图元',
      keys: 'H',
      danger: false,
      disabled: false,
    },
    {
      action: 'order-forward',
      label: '上移一层（画在上面）',
      keys: ']',
      danger: false,
      disabled: isRecording,
    },
    {
      action: 'order-backward',
      label: '下移一层（画在下面）',
      keys: '[',
      danger: false,
      disabled: isRecording,
    },
  ]
  if (prim.at.kind === 'flow') {
    items.push({
      action: 'convert-abs',
      label: '转为自由定位',
      keys: '',
      danger: false,
      disabled: isLocked,
    })
  }
  items.push(
    {
      action: 'copy',
      label: '复制图元',
      keys: '⌘C',
      danger: false,
      disabled: isRecording,
    },
    {
      action: 'remove',
      label: '删除图元',
      keys: '⌫',
      danger: true,
      disabled: isRecording,
    },
  )
  return items
}
