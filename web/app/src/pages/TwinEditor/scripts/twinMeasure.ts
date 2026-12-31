/** @fileoverview 孪生编辑器测距能力的依赖注入与获取入口。 */
import type { TwinDistanceRef } from '@dt/twin-config'
import { inject, provide, type InjectionKey } from 'vue'

/** 按参考系测量相机到目标实体的距离；无法测量时返回 null。 */
export type TwinMeasureDistance = (ref: TwinDistanceRef) => number | null

// 测距能力注入键
const TWIN_MEASURE_KEY: InjectionKey<TwinMeasureDistance> =
  Symbol('twin:measure')

/**
 * 注入视口测距能力。
 * @param measure 按参考系计算当前距离的函数
 */
export function provideTwinMeasure(measure: TwinMeasureDistance): void {
  provide(TWIN_MEASURE_KEY, measure)
}

/** 未注入测距能力时的默认空实现。 */
const NO_MEASURE: TwinMeasureDistance = () => null // 未注入时的默认空测距

/** 获取当前上下文的测距能力；未注入时返回恒空实现。 */
export function useTwinMeasure(): TwinMeasureDistance {
  return inject(TWIN_MEASURE_KEY, NO_MEASURE)
}
