/**
 * @fileoverview 按钮控件配置选项与枚举值定义，供清单与渲染侧共用。
 */
import type { ConfigOption } from '@dt/contracts'

/**
 * 从配置选项列表提取合法取值集合。
 * @param options 选项列表
 */
function valuesOf<T extends string>(
  options: readonly { value: T; label: string }[],
): readonly T[] {
  return options.map((option) => option.value)
}

// 按钮表面风格选项
export const BUTTON_VARIANTS = [
  { value: 'solid', label: '实心' },
  { value: 'soft', label: '柔和' },
  { value: 'outline', label: '描边' },
  { value: 'ghost', label: '幽灵' },
  { value: 'hud', label: '科技' },
  { value: 'contour', label: '流光双线' },
] as const satisfies readonly ConfigOption[]

/** 按钮表面风格取值类型。 */
export type ButtonVariant = (typeof BUTTON_VARIANTS)[number]['value']
export const BUTTON_VARIANT_VALUES = valuesOf(BUTTON_VARIANTS) // 风格合法取值

// 按钮语义色选项
export const BUTTON_TONES = [
  { value: 'primary', label: '主色' },
  { value: 'success', label: '正常' },
  { value: 'warning', label: '预警' },
  { value: 'danger', label: '危险' },
  { value: 'neutral', label: '中性' },
  { value: 'custom', label: '自定义' },
] as const satisfies readonly ConfigOption[]

/** 按钮语义色取值类型。 */
export type ButtonTone = (typeof BUTTON_TONES)[number]['value']
export const BUTTON_TONE_VALUES = valuesOf(BUTTON_TONES) // 语义色合法取值

/** 语义色对应的主色与前景文字色。 */
export interface ToneColors {
  /** 主色变量。 */
  accent: string
  /** 前景文字色变量。 */
  on: string
}

// 语义色到主题色变量的映射
export const BUTTON_TONE_COLORS: Record<
  Exclude<ButtonTone, 'custom'>,
  ToneColors
> = {
  primary: { accent: 'var(--accent-primary)', on: 'var(--text-on-emphasis)' },
  success: { accent: 'var(--state-success)', on: 'var(--text-on-emphasis)' },
  warning: { accent: 'var(--state-warning)', on: 'var(--text-inverse)' },
  danger: { accent: 'var(--state-danger)', on: 'var(--text-on-emphasis)' },
  neutral: { accent: 'var(--text-secondary)', on: 'var(--text-inverse)' },
}

// 按钮轮廓形状选项
export const BUTTON_SHAPES = [
  { value: 'rounded', label: '圆角' },
  { value: 'pill', label: '胶囊' },
  { value: 'sharp', label: '直角' },
  { value: 'cut', label: '切角' },
] as const satisfies readonly ConfigOption[]

/** 按钮轮廓形状取值类型。 */
export type ButtonShape = (typeof BUTTON_SHAPES)[number]['value']
export const BUTTON_SHAPE_VALUES = valuesOf(BUTTON_SHAPES) // 轮廓形状合法取值

// 图标相对文字的位置选项
export const BUTTON_ICON_POSITIONS = [
  { value: 'left', label: '文字左' },
  { value: 'right', label: '文字右' },
  { value: 'top', label: '文字上' },
] as const satisfies readonly ConfigOption[]

/** 图标位置取值类型。 */
export type ButtonIconPosition = (typeof BUTTON_ICON_POSITIONS)[number]['value']
export const BUTTON_ICON_POSITION_VALUES = valuesOf(BUTTON_ICON_POSITIONS) // 图标位置合法取值

// 按钮尺寸模式选项
export const BUTTON_SIZINGS = [
  { value: 'fill', label: '充满模块' },
  { value: 'auto', label: '按内容' },
] as const satisfies readonly ConfigOption[]

/** 按钮尺寸模式取值类型。 */
export type ButtonSizing = (typeof BUTTON_SIZINGS)[number]['value']
export const BUTTON_SIZING_VALUES = valuesOf(BUTTON_SIZINGS) // 尺寸模式合法取值

// 悬停视觉反馈选项
export const BUTTON_HOVERS = [
  { value: 'none', label: '无' },
  { value: 'brighten', label: '提亮' },
  { value: 'lift', label: '上浮' },
  { value: 'glow', label: '辉光' },
  { value: 'sweep', label: '扫光' },
] as const satisfies readonly ConfigOption[]

/** 悬停反馈取值类型。 */
export type ButtonHover = (typeof BUTTON_HOVERS)[number]['value']
export const BUTTON_HOVER_VALUES = valuesOf(BUTTON_HOVERS) // 悬停反馈合法取值

// 按下视觉反馈选项
export const BUTTON_PRESSES = [
  { value: 'none', label: '无' },
  { value: 'sink', label: '下沉' },
  { value: 'shrink', label: '缩小' },
] as const satisfies readonly ConfigOption[]

/** 按下反馈取值类型。 */
export type ButtonPress = (typeof BUTTON_PRESSES)[number]['value']
export const BUTTON_PRESS_VALUES = valuesOf(BUTTON_PRESSES) // 按下反馈合法取值

// 按内容尺寸时的水平对齐选项
export const BUTTON_ALIGNS = [
  { value: 'left', label: '左' },
  { value: 'center', label: '中' },
  { value: 'right', label: '右' },
] as const satisfies readonly ConfigOption[]

/** 水平对齐取值类型。 */
export type ButtonAlign = (typeof BUTTON_ALIGNS)[number]['value']
export const BUTTON_ALIGN_VALUES = valuesOf(BUTTON_ALIGNS) // 水平对齐合法取值

// 按内容尺寸时的垂直对齐选项
export const BUTTON_VALIGNS = [
  { value: 'top', label: '上' },
  { value: 'center', label: '中' },
  { value: 'bottom', label: '下' },
] as const satisfies readonly ConfigOption[]

/** 垂直对齐取值类型。 */
export type ButtonVAlign = (typeof BUTTON_VALIGNS)[number]['value']
export const BUTTON_VALIGN_VALUES = valuesOf(BUTTON_VALIGNS) // 垂直对齐合法取值

// 可选按钮图标列表（空字符串表示无图标）
export const BUTTON_ICONS = [
  { value: '', label: '无' },
  { value: 'arrow-right', label: '箭头' },
  { value: 'chevron-right', label: '右尖角' },
  { value: 'chevron-left', label: '左尖角' },
  { value: 'home', label: '首页' },
  { value: 'route', label: '路线' },
  { value: 'layers', label: '图层' },
  { value: 'layout-grid', label: '宫格' },
  { value: 'table', label: '表格' },
  { value: 'chart-line', label: '折线图' },
  { value: 'chart-column', label: '柱状图' },
  { value: 'chart-pie', label: '饼图' },
  { value: 'gauge', label: '仪表' },
  { value: 'activity', label: '波形' },
  { value: 'trending-up', label: '趋势' },
  { value: 'building', label: '楼栋' },
  { value: 'server', label: '机柜' },
  { value: 'database', label: '数据库' },
  { value: 'network', label: '拓扑' },
  { value: 'power', label: '电源' },
  { value: 'power-off', label: '停机' },
  { value: 'snowflake', label: '制冷' },
  { value: 'sun', label: '光照' },
  { value: 'play', label: '播放' },
  { value: 'refresh-cw', label: '刷新' },
  { value: 'search', label: '查询' },
  { value: 'settings', label: '设置' },
  { value: 'alert-triangle', label: '告警' },
  { value: 'shield', label: '安防' },
  { value: 'eye', label: '查看' },
  { value: 'download', label: '下载' },
  { value: 'share', label: '分享' },
  { value: 'calendar', label: '日期' },
  { value: 'users', label: '人员' },
  { value: 'check', label: '确认' },
  { value: 'close', label: '关闭' },
] as const satisfies readonly ConfigOption[]

/** 按钮图标名称取值类型。 */
export type ButtonIcon = (typeof BUTTON_ICONS)[number]['value']
export const BUTTON_ICON_VALUES = valuesOf(BUTTON_ICONS) // 图标合法取值
