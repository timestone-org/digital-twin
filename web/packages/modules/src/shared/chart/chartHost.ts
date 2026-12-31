/**
 * @fileoverview 提供图表宿主元素的位图分辨率计算与实例安全创建功能。
 */
import { createChart, type ChartHandle } from './echarts'

const DPR_REBUILD_RATIO = 0.25 // 触发实例重建的分辨率偏差比例阈值

/**
 * 计算图表宿主应使用的位图分辨率倍率，兼顾屏幕像素比与祖先缩放；元素尚未布局时仅使用屏幕像素比。
 * @param host 图表挂载元素
 */
export function chartDprOf(host: HTMLElement): number {
  const layoutWidth = host.offsetWidth
  if (layoutWidth <= 0) return window.devicePixelRatio
  return (
    (window.devicePixelRatio * host.getBoundingClientRect().width) / layoutWidth
  )
}

/**
 * 判断当前位图分辨率倍率相对创建时的偏差是否超过重建阈值。
 * @param host 图表挂载元素
 * @param builtDpr 创建实例时使用的倍率
 */
export function dprDrifted(host: HTMLElement, builtDpr: number): boolean {
  return Math.abs(chartDprOf(host) - builtDpr) > builtDpr * DPR_REBUILD_RATIO
}

/**
 * 创建图表实例；失败时返回 null。
 * @param el 承载画布的元素
 * @param dpr 位图分辨率倍率
 */
export async function tryCreate(
  el: HTMLElement,
  dpr: number,
): Promise<ChartHandle | null> {
  try {
    return await createChart(el, { devicePixelRatio: dpr })
  } catch {
    return null
  }
}
