/** @fileoverview 渲染循环帧时钟，负责计算并限制相邻帧的时间间隔。 */

export const MAX_FRAME_S = 0.1 // 单帧允许的最大时间步长（秒）

/** 帧时钟接口。 */
export interface FrameClock {
  /** 输入当前帧时间戳并返回受限的帧间隔秒数。 */
  tick: (nowMs: number) => number
  /** 重置内部计时基准。 */
  reset: () => void
}

/** 创建帧时钟实例。 */
export function createFrameClock(): FrameClock {
  let previousMs = 0
  return {
    tick: (nowMs) => {
      const previous = previousMs
      previousMs = nowMs
      if (previous === 0 || nowMs <= previous) return 0
      return Math.min((nowMs - previous) / 1000, MAX_FRAME_S)
    },
    reset: () => {
      previousMs = 0
    },
  }
}
