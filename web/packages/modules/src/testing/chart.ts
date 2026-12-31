/** @fileoverview 图表族测试用的公共主题夹具、假取色器与选项路径读取工具。 */
import type { ChartTheme } from '../shared/chart/theme'

// 图表测试专用可辨认主题夹具
export const FAKE_THEME: ChartTheme = {
  palette: ['p0', 'p1', 'p2'],
  text: 'text',
  textMuted: 'muted',
  axisLine: 'axis',
  splitLine: 'split',
  accent: 'accent',
  idle: 'idle',
  tooltipBg: 'bg',
  tooltipBorder: 'border',
}

/**
 * 将 CSS 变量名转换为可辨认的测试色值标识，非变量名返回空串。
 * @param name CSS 变量名
 */
export function fakeResolve(name: string): string {
  return name.startsWith('--') ? `var:${name.slice(2)}` : ''
}

/**
 * 按点号路径读取对象深层属性值，路径中断时返回 undefined。
 * @param source 待读取的对象
 * @param path 点号分隔的属性路径
 */
export function pick(source: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((node, key) => {
    if (node === null || typeof node !== 'object') return undefined
    return (node as Record<string, unknown>)[key]
  }, source)
}

/**
 * 提取图表选项中的 series 数组，缺失或非数组时返回空数组。
 * @param option 图表配置选项
 */
export function seriesOf(option: unknown): Record<string, unknown>[] {
  const series = pick(option, 'series')
  return Array.isArray(series) ? (series as Record<string, unknown>[]) : []
}
