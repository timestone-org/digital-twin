/** @fileoverview 页签栏外观、布局、交互反馈与可选图标的枚举选项表。 */
import type { ConfigOption } from '@dt/contracts'

/**
 * 从选项表提取枚举取值列表。
 * @param options 配置选项列表
 */
function valuesOf<T extends string>(
  options: readonly { value: T; label: string }[],
): readonly T[] {
  return options.map((option) => option.value)
}

// 页签栏视觉风格选项
export const TABS_VARIANTS = [
  { value: 'track', label: '凹槽' },
  { value: 'underline', label: '页签' },
  { value: 'solid', label: '实心' },
  { value: 'hud', label: '科技' },
  { value: 'plain', label: '无底' },
  { value: 'gradient', label: '双色渐变' },
] as const satisfies readonly ConfigOption[]

/** 页签栏视觉风格取值。 */
export type TabsVariant = (typeof TABS_VARIANTS)[number]['value']
export const TABS_VARIANT_VALUES = valuesOf(TABS_VARIANTS) // 视觉风格白名单

// 语义色选项
export const TABS_TONES = [
  { value: 'primary', label: '主色' },
  { value: 'success', label: '正常' },
  { value: 'warning', label: '预警' },
  { value: 'danger', label: '危险' },
  { value: 'neutral', label: '中性' },
  { value: 'custom', label: '自定义' },
] as const satisfies readonly ConfigOption[]

/** 语义色取值。 */
export type TabsTone = (typeof TABS_TONES)[number]['value']
export const TABS_TONE_VALUES = valuesOf(TABS_TONES) // 语义色白名单

/** 单档语义色的主色与前景文字色。 */
export interface TabsToneColors {
  accent: string
  on: string
}

// 语义色到主题色变量映射
export const TABS_TONE_COLORS: Record<
  Exclude<TabsTone, 'custom'>,
  TabsToneColors
> = {
  primary: { accent: 'var(--accent-primary)', on: 'var(--text-on-emphasis)' },
  success: { accent: 'var(--state-success)', on: 'var(--text-on-emphasis)' },
  warning: { accent: 'var(--state-warning)', on: 'var(--text-inverse)' },
  danger: { accent: 'var(--state-danger)', on: 'var(--text-on-emphasis)' },
  neutral: { accent: 'var(--text-secondary)', on: 'var(--text-inverse)' },
}

// 页签轮廓选项
export const TABS_SHAPES = [
  { value: 'rounded', label: '圆角' },
  { value: 'pill', label: '胶囊' },
  { value: 'sharp', label: '直角' },
  { value: 'cut', label: '切角' },
] as const satisfies readonly ConfigOption[]

/** 页签轮廓取值。 */
export type TabsShape = (typeof TABS_SHAPES)[number]['value']
export const TABS_SHAPE_VALUES = valuesOf(TABS_SHAPES) // 轮廓白名单

// 选中指示条位置选项
export const TABS_INDICATORS = [
  { value: 'none', label: '无' },
  { value: 'bar', label: '底部横条' },
  { value: 'edge', label: '首侧竖条' },
] as const satisfies readonly ConfigOption[]

/** 选中指示条位置取值。 */
export type TabsIndicator = (typeof TABS_INDICATORS)[number]['value']
export const TABS_INDICATOR_VALUES = valuesOf(TABS_INDICATORS) // 指示条白名单

// 排布方向选项
export const TABS_ORIENTATIONS = [
  { value: 'row', label: '横排' },
  { value: 'column', label: '竖排' },
] as const satisfies readonly ConfigOption[]

/** 排布方向取值。 */
export type TabsOrientation = (typeof TABS_ORIENTATIONS)[number]['value']
export const TABS_ORIENTATION_VALUES = valuesOf(TABS_ORIENTATIONS) // 排布方向白名单

// 轨道尺寸模式选项
export const TABS_SIZINGS = [
  { value: 'fill', label: '充满模块' },
  { value: 'auto', label: '按内容' },
] as const satisfies readonly ConfigOption[]

/** 轨道尺寸模式取值。 */
export type TabsSizing = (typeof TABS_SIZINGS)[number]['value']
export const TABS_SIZING_VALUES = valuesOf(TABS_SIZINGS) // 尺寸模式白名单

// 悬停反馈选项
export const TABS_HOVERS = [
  { value: 'none', label: '无' },
  { value: 'tint', label: '染色' },
  { value: 'brighten', label: '提亮' },
  { value: 'lift', label: '上浮' },
  { value: 'glow', label: '辉光' },
] as const satisfies readonly ConfigOption[]

/** 悬停反馈取值。 */
export type TabsHover = (typeof TABS_HOVERS)[number]['value']
export const TABS_HOVER_VALUES = valuesOf(TABS_HOVERS) // 悬停反馈白名单

// 按下反馈选项
export const TABS_PRESSES = [
  { value: 'none', label: '无' },
  { value: 'sink', label: '下沉' },
  { value: 'shrink', label: '缩小' },
] as const satisfies readonly ConfigOption[]

/** 按下反馈取值。 */
export type TabsPress = (typeof TABS_PRESSES)[number]['value']
export const TABS_PRESS_VALUES = valuesOf(TABS_PRESSES) // 按下反馈白名单

// 页签内部内容对齐选项
export const TABS_ITEM_ALIGNS = [
  { value: 'center', label: '居中' },
  { value: 'left', label: '靠左' },
  { value: 'right', label: '靠右' },
] as const satisfies readonly ConfigOption[]

/** 页签内部对齐取值。 */
export type TabsItemAlign = (typeof TABS_ITEM_ALIGNS)[number]['value']
export const TABS_ITEM_ALIGN_VALUES = valuesOf(TABS_ITEM_ALIGNS) // 内部对齐白名单

// 轨道水平位置选项
export const TABS_ALIGNS = [
  { value: 'left', label: '左' },
  { value: 'center', label: '中' },
  { value: 'right', label: '右' },
] as const satisfies readonly ConfigOption[]

/** 轨道水平位置取值。 */
export type TabsAlign = (typeof TABS_ALIGNS)[number]['value']
export const TABS_ALIGN_VALUES = valuesOf(TABS_ALIGNS) // 水平位置白名单

// 轨道垂直位置选项
export const TABS_VALIGNS = [
  { value: 'top', label: '上' },
  { value: 'center', label: '中' },
  { value: 'bottom', label: '下' },
] as const satisfies readonly ConfigOption[]

/** 轨道垂直位置取值。 */
export type TabsVAlign = (typeof TABS_VALIGNS)[number]['value']
export const TABS_VALIGN_VALUES = valuesOf(TABS_VALIGNS) // 垂直位置白名单

// 可选页签图标选项
export const TABS_ICONS = [
  { value: '', label: '无' },
  { value: 'layout-grid', label: '总览' },
  { value: 'home', label: '首页' },
  { value: 'chart-line', label: '折线图' },
  { value: 'chart-column', label: '柱状图' },
  { value: 'chart-pie', label: '饼图' },
  { value: 'gauge', label: '仪表' },
  { value: 'activity', label: '波形' },
  { value: 'trending-up', label: '趋势' },
  { value: 'table', label: '表格' },
  { value: 'layers', label: '图层' },
  { value: 'building', label: '楼栋' },
  { value: 'server', label: '机柜' },
  { value: 'database', label: '数据库' },
  { value: 'network', label: '拓扑' },
  { value: 'power', label: '电源' },
  { value: 'snowflake', label: '制冷' },
  { value: 'sun', label: '光照' },
  { value: 'wind', label: '风机' },
  { value: 'droplets', label: '水' },
  { value: 'recycle', label: '环保' },
  { value: 'shield', label: '安防' },
  { value: 'users', label: '人员' },
  { value: 'settings', label: '设置' },
  { value: 'route', label: '路线' },
  { value: 'alert-triangle', label: '告警' },
] as const satisfies readonly ConfigOption[]

/** 可选页签图标取值。 */
export type TabsIcon = (typeof TABS_ICONS)[number]['value']
export const TABS_ICON_VALUES = valuesOf(TABS_ICONS) // 可选图标白名单
