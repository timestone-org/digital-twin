/** @fileoverview 画布手势帧的指针接管判定与正交锁轴计算工具。 */
import type { Twin2dGestureFrame } from './useCanvasPointer'

const LEFT_BUTTON = 0 // 鼠标主键按钮编号

/**
 * 判断指针按下事件是否由当前层接管并阻止冒泡。
 * @param event 指针按下事件
 */
export function twin2dClaimPointer(event: PointerEvent): boolean {
  if (event.button !== LEFT_BUTTON) return false
  event.stopPropagation()
  return true
}

/**
 * 按 Shift 状态将位移锁定到变化幅度更大的单一坐标轴。
 * @param frame 当前手势帧
 */
export function twin2dAxisLocked(frame: Twin2dGestureFrame): {
  dx: number
  dy: number
} {
  if (!frame.shift) return { dx: frame.dx, dy: frame.dy }
  return Math.abs(frame.dx) >= Math.abs(frame.dy)
    ? { dx: frame.dx, dy: 0 }
    : { dx: 0, dy: frame.dy }
}
