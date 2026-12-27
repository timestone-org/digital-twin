/** @fileoverview 图表层的主题取色与换肤重绘辅助能力。 */
import { observeThemeChange, readToken } from '@dt/tokens'
import { onBeforeUnmount, onMounted, type Ref } from 'vue'

// 系列色板 CSS 变量名，按序循环取用
export const SERIES_VARS = [
  '--accent-primary',
  '--state-success',
  '--state-warning',
  '--state-danger',
  '--accent-secondary',
  '--state-idle',
] as const

// 驾驶舱风格系列色板 CSS 变量名
const COCKPIT_SERIES_VARS = [
  '--accent-primary',
  '--accent-secondary',
  '--state-info',
  '--text-secondary',
  '--state-idle',
] as const

/**
 * 读取元素级联作用域内的 CSS 变量值。
 * @param el 级联读取起点，为空时取文档根元素
 * @param name 含前导 `--` 的变量名
 * @param fallback 变量未定义时的回退值
 */
export function readCssVar(
  el: Element | null,
  name: string,
  fallback = '',
): string {
  return readToken(name, fallback, el)
}

/** 图表统一主题色配置，缺失项为空字符串。 */
export interface ChartTheme {
  cockpit?: boolean
  palette: string[]
  text: string
  textMuted: string
  axisLine: string
  splitLine: string
  accent: string
  idle: string
  tooltipBg: string
  tooltipBorder: string
}

/**
 * 从已读取的计算样式中构造图表主题色对象，样式缺失时返回空串占位主题。
 * @param style 目标元素的计算样式声明
 */
export function readChartThemeFromStyle(
  style: CSSStyleDeclaration | null,
): ChartTheme {
  /**
   * 从计算样式中读取单个 CSS 变量值。
   * @param name 含前导 `--` 的变量名
   */
  const read = (name: string): string =>
    style === null ? '' : style.getPropertyValue(name).trim()
  const cockpit = read('--dashboard-chart-style') === 'cockpit'
  const colors = cockpit ? COCKPIT_SERIES_VARS : SERIES_VARS
  return {
    ...(cockpit ? { cockpit } : {}),
    palette: colors.map(read),
    text: read('--text-primary'),
    textMuted: read('--text-secondary'),
    axisLine: read('--border-default'),
    splitLine: read('--border-subtle'),
    accent: read('--accent-primary'),
    idle: read('--state-idle'),
    tooltipBg: read('--surface-overlay'),
    tooltipBorder: read('--border-hover'),
  }
}

/**
 * 读取元素作用域下的完整图表主题色。
 * @param el 级联读取起点
 */
export function readChartTheme(el: Element | null): ChartTheme {
  const style =
    typeof window === 'undefined'
      ? null
      : window.getComputedStyle(el ?? document.documentElement)
  return readChartThemeFromStyle(style)
}

/**
 * 按序号循环获取色板中的系列颜色；色板为空时返回空串。
 * @param palette 主题色板
 * @param index 系列序号
 */
export function seriesColor(palette: readonly string[], index: number): string {
  if (palette.length === 0) return ''
  return palette[index % palette.length] ?? ''
}

/**
 * 仅在颜色非空时返回 `{ color }` 属性对象，否则返回空对象。
 * @param color 已解析的色值
 */
export function withColor(color: string): { color?: string } {
  return color ? { color } : {}
}

const VAR_EXPR = /^var\(\s*(--[\w-]+)\s*(?:,\s*([^)]*))?\)$/ // CSS var() 表达式模式
const BARE_VAR = /^--[\w-]+$/ // 裸 CSS 变量名模式

/**
 * 将 CSS 变量表达式或裸变量名解析为实际色值；普通色串原样返回。
 * @param value 待解析的颜色配置值
 * @param lookup 变量名到色值的查询函数
 */
export function resolveColor(
  value: string | undefined | null,
  lookup: (name: string) => string,
): string {
  const text = (value ?? '').trim()
  if (!text) return ''
  if (BARE_VAR.test(text)) return lookup(text).trim()
  const matched = VAR_EXPR.exec(text)
  if (!matched) return text
  const got = (matched[1] ? lookup(matched[1]) : '').trim()
  return got || (matched[2] ?? '').trim()
}

const HEX_COLOR = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/ // 十六进制色值模式
const RGB_COLOR = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/ // RGB/RGBA 色值模式

/**
 * 为已解析的色值叠加不透明度；无法识别的格式原样返回。
 * @param color 已解析的色值
 * @param alpha 目标不透明度，限制在 [0, 1]
 */
export function withAlpha(color: string, alpha: number): string {
  const text = (color ?? '').trim()
  if (!text) return ''
  const a = Math.max(0, Math.min(1, alpha))
  const hex = HEX_COLOR.exec(text)
  if (hex?.[1]) {
    const full = hex[1].length === 3 ? hex[1].replace(/(.)/g, '$1$1') : hex[1]
    const channels = [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16))
    return `rgba(${channels.join(', ')}, ${a})`
  }
  const rgb = RGB_COLOR.exec(text)
  return rgb ? `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${a})` : text
}

/**
 * 由单色生成三档透明度渐变色阶。
 * @param base 基础色值
 */
function alphaRamp(base: string): string[] {
  if (!base) return []
  return [withAlpha(base, 0.15), withAlpha(base, 0.55), base]
}

/**
 * 过滤色值列表中的空值。
 * @param colors 候选色值列表
 */
function nonEmpty(colors: (string | undefined)[]): string[] {
  return colors.filter((color): color is string => !!color)
}

/**
 * 生成低到高的顺序色阶停靠点。
 * @param theme 当前图表主题色
 */
export function sequentialStops(theme: ChartTheme): string[] {
  const p = theme.palette
  if (theme.cockpit) return alphaRamp(theme.accent)
  const ordered = nonEmpty([p[4], p[0], p[1], p[2], p[3]])
  if (ordered.length >= 2) return ordered
  return alphaRamp(theme.accent || seriesColor(p, 0))
}

/**
 * 生成负到正的发散色阶停靠点。
 * @param theme 当前图表主题色
 */
export function divergingStops(theme: ChartTheme): string[] {
  const p = theme.palette
  const high = theme.cockpit ? p[1] : p[3]
  const stops = nonEmpty([p[0], theme.idle || theme.textMuted, high])
  if (stops.length >= 2) return stops
  return alphaRamp(theme.accent || seriesColor(p, 0))
}

/**
 * 监听主题与布局变化并触发重绘或分辨率复查，卸载时释放监听。
 * @param elRef 主题级联根元素引用
 * @param redraw 主题变更时的重绘回调
 * @param remeasure 布局变更时的分辨率复查回调
 */
export function useThemeRedraw(
  elRef: Ref<HTMLElement | null>,
  redraw: () => void,
  remeasure: () => void,
): void {
  let stop: (() => void) | null = null
  let frame = 0
  let shouldRedraw = false
  /**
   * 合并并调度重绘或布局复查回调。
   * @param themeChanged 是否因主题变更触发
   */
  const schedule = (themeChanged: boolean): void => {
    shouldRedraw ||= themeChanged
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      const action = shouldRedraw ? redraw : remeasure
      shouldRedraw = false
      action()
    })
  }
  onMounted(() => {
    if (!elRef.value) return
    stop = observeThemeChange(elRef.value, () => schedule(true), {
      onLayoutChange: () => schedule(false),
    })
  })
  onBeforeUnmount(() => {
    if (frame) cancelAnimationFrame(frame)
    stop?.()
    stop = null
  })
}
