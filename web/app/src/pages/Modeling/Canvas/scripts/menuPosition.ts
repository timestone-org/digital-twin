/** @fileoverview 计算右键菜单高度并将菜单落点钳位在视口边界内。 */

const MENU_WIDTH = 208 // 菜单估算宽度。
const ITEM_HEIGHT = 34 // 单条菜单项高度。
const SEPARATOR_HEIGHT = 9 // 分隔线高度。
const MENU_PADDING = 8 // 菜单上下内边距总和。
const GAP = 8 // 菜单与视口边缘最小留白。

/**
 * 计算菜单的估算高度。
 * @param items 菜单项数量。
 * @param groups 菜单分组数量。
 */
export function menuHeightOf(items: number, groups: number): number {
  const separators = Math.max(0, groups - 1)
  return MENU_PADDING + items * ITEM_HEIGHT + separators * SEPARATOR_HEIGHT
}

/**
 * 将菜单坐标钳位在视口安全范围内。
 * @param at 期望落点坐标。
 * @param viewport 视口宽高。
 * @param size 菜单条目数与分组数。
 */
export function clampMenu(
  at: { x: number; y: number },
  viewport: { width: number; height: number },
  size: { items: number; groups: number },
): { x: number; y: number } {
  const height = menuHeightOf(size.items, size.groups)
  return {
    x: Math.max(GAP, Math.min(at.x, viewport.width - MENU_WIDTH - GAP)),
    y: Math.max(GAP, Math.min(at.y, viewport.height - height - GAP)),
  }
}
