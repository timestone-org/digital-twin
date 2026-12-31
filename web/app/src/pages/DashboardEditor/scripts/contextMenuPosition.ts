/**
 * @fileoverview 画布右键菜单的视口内落点钳位计算工具。
 */

export const CTX_MENU_WIDTH = 208 // 菜单预估宽度（像素）
export const CTX_MENU_HEIGHT = 268 // 菜单预估高度（像素）

const GAP = 8 // 菜单与视口边缘的最小留白（像素）

/**
 * 将右键菜单坐标钳位在当前视口边界与安全留白内。
 * @param clientX 指针横坐标
 * @param clientY 指针纵坐标
 * @param viewportW 视口宽度
 * @param viewportH 视口高度
 */
export function clampContextMenu(
  clientX: number,
  clientY: number,
  viewportW: number,
  viewportH: number,
): { x: number; y: number } {
  return {
    x: Math.max(GAP, Math.min(clientX, viewportW - CTX_MENU_WIDTH - GAP)),
    y: Math.max(GAP, Math.min(clientY, viewportH - CTX_MENU_HEIGHT - GAP)),
  }
}
