/** @fileoverview 折线图悬停提示内容的安全 DOM 构建。 */
import { formatLocalMinute } from '../datetime'
import type { DtChartSeries } from './series'

/** 悬停提示回调提供的单项数据。 */
export interface DtTooltipParam {
  seriesIndex?: number | undefined
  color?: string | undefined
  value?: unknown
}

const MISSING = '—' // 缺失值占位符
const MARKER = '●' // 系列色点符号

/**
 * 判断值是否为至少包含两个元素的数组。
 * @param value 待校验值
 */
function isPair(value: unknown): value is readonly [unknown, unknown] {
  return Array.isArray(value) && value.length >= 2
}

/**
 * 读取二元采样点指定位置的数值；格式不符时返回 null。
 * @param value 悬停项的采样值
 * @param index 0 表示时刻，1 表示读数
 */
function numberAt(value: unknown, index: 0 | 1): number | null {
  if (!isPair(value)) return null
  const found = value[index]
  return typeof found === 'number' ? found : null
}

/**
 * 创建仅包含纯文本内容的 DOM 节点。
 * @param tag 节点标签名
 * @param text 节点文本内容
 */
function textNode(tag: 'div' | 'span', text: string): HTMLElement {
  const node = document.createElement(tag)
  node.textContent = text
  return node
}

/**
 * 构建单条系列在当前时刻的提示行节点。
 * @param param 悬停回调中的单项数据
 * @param series 对应的系列定义，未匹配时为 undefined
 */
function seriesRow(
  param: DtTooltipParam,
  series: DtChartSeries | undefined,
): HTMLElement {
  const row = document.createElement('div')
  const dot = textNode('span', MARKER)
  dot.style.color = param.color ?? 'inherit'
  dot.style.marginRight = '6px'
  const reading = numberAt(param.value, 1)
  const digits = series?.decimals
  const shown =
    reading === null
      ? MISSING
      : digits === undefined
        ? String(reading)
        : reading.toFixed(Math.max(0, Math.min(12, digits)))
  const text = reading === null ? MISSING : shown + (series?.unit ?? '')
  row.append(dot, textNode('span', `${series?.name ?? ''} ${text}`))
  return row
}

/**
 * 创建折线图悬停提示内容格式化函数。
 * @param series 与图表配置同序的系列定义列表
 */
export function createTooltipFormatter(
  series: readonly DtChartSeries[],
): (params: readonly DtTooltipParam[]) => HTMLElement {
  return (params) => {
    const box = document.createElement('div')
    const stamp = numberAt(params[0]?.value, 0)
    box.appendChild(
      textNode('div', stamp === null ? '' : formatLocalMinute(stamp)),
    )
    for (const param of params) {
      box.appendChild(seriesRow(param, series[param.seriesIndex ?? -1]))
    }
    return box
  }
}
