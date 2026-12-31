/**
 * @fileoverview 按钮配置解析工具，将节点配置转换为按钮渲染规格与样式属性。
 */
import type { CSSProperties } from 'vue'

import {
  readBoolean,
  readEnum,
  readNumber,
  readText,
  readTrimmedText,
} from '../../shared/config'
import {
  BUTTON_ALIGN_VALUES,
  BUTTON_HOVER_VALUES,
  BUTTON_ICON_POSITION_VALUES,
  BUTTON_ICON_VALUES,
  BUTTON_PRESS_VALUES,
  BUTTON_SHAPE_VALUES,
  BUTTON_SIZING_VALUES,
  BUTTON_TONE_COLORS,
  BUTTON_TONE_VALUES,
  BUTTON_VALIGN_VALUES,
  BUTTON_VARIANT_VALUES,
  type ButtonShape,
  type ToneColors,
} from './options'

export const BUTTON_TEXT_DEFAULT = '按钮' // 按钮默认显示文案

const PILL_RADIUS_PX = 999 // 胶囊形状圆角上限像素值
const ICON_TO_FONT_RATIO = 1.2 // 默认图标尺寸相对字号倍率

// 水平对齐选项映射
const JUSTIFY = {
  left: 'flex-start',
  center: 'center',
  right: 'flex-end',
} as const

// 垂直对齐选项映射
const ALIGN_ITEMS = {
  top: 'flex-start',
  center: 'center',
  bottom: 'flex-end',
} as const

/** 按钮样式支持的 CSS 自定义属性名联合类型。 */
type ButtonVarName =
  | '--btn-accent'
  | '--btn-on'
  | '--btn-text'
  | '--btn-radius'
  | '--btn-cut'
  | '--btn-border-w'
  | '--btn-font-size'
  | '--btn-weight'
  | '--btn-tracking'
  | '--btn-gap'
  | '--btn-px'
  | '--btn-py'
  | '--btn-glow'
  | '--btn-pulse'

/** 按钮样式变量集合类型。 */
export type ButtonVars = CSSProperties & Partial<Record<ButtonVarName, string>>

/** 解析后的按钮完整渲染规格。 */
export interface ButtonSpec {
  text: string
  subText: string
  /** 图标注册名称。 */
  icon: string
  iconSize: number
  /** 悬停提示文本。 */
  hint: string
  /** 无可见文案时的无障碍标签。 */
  ariaLabel: string | undefined
  /** 点击事件附带的联动值。 */
  linkValue: string
  isDisabled: boolean
  /** 外框轮廓形状与圆角参数。 */
  contour: ReturnType<typeof cornerOf> | null
  isHud: boolean
  /** 是否渲染悬停扫光层。 */
  hasSweep: boolean
  /** 是否存在可见文案。 */
  hasLabel: boolean
  classes: string[]
  vars: ButtonVars
  /** 按钮外层容器对齐样式。 */
  hostStyle: CSSProperties
}

/**
 * 将数值限制在指定闭区间内。
 * @param value 原始数值
 * @param low 最小值下限
 * @param high 最大值上限
 */
function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

/**
 * 解析按钮主色与前景文字色。
 * @param config 按钮配置对象
 */
function toneColors(config: Record<string, unknown>): ToneColors {
  const tone = readEnum(config.tone, BUTTON_TONE_VALUES, 'primary')
  if (tone !== 'custom') return BUTTON_TONE_COLORS[tone]
  const accent = readTrimmedText(config.accent)
  return {
    accent: accent === '' ? 'var(--accent-primary)' : accent,
    on: 'var(--text-inverse)',
  }
}

/**
 * 解析按钮形状及对应的圆角与切角参数。
 * @param config 按钮配置对象
 */
function cornerOf(config: Record<string, unknown>): {
  shape: ButtonShape
  radius: number
  cut: number
} {
  const shape = readEnum(config.shape, BUTTON_SHAPE_VALUES, 'rounded')
  const size = clamp(readNumber(config.radius, 8), 0, 40)
  if (shape === 'pill') return { shape, radius: PILL_RADIUS_PX, cut: 0 }
  if (shape === 'sharp') return { shape, radius: 0, cut: 0 }
  if (shape === 'cut') return { shape, radius: 0, cut: size }
  return { shape, radius: size, cut: 0 }
}

/**
 * 解析按钮文案字号像素值。
 * @param config 按钮配置对象
 */
function fontSizeOf(config: Record<string, unknown>): number {
  return clamp(readNumber(config.fontSize, 16), 8, 64)
}

/**
 * 解析按钮图标像素尺寸。
 * @param config 按钮配置对象
 */
function iconSizeOf(config: Record<string, unknown>): number {
  const configured = clamp(readNumber(config.iconSize, 0), 0, 64)
  if (configured > 0) return Math.round(configured)
  return Math.round(fontSizeOf(config) * ICON_TO_FONT_RATIO)
}

/**
 * 构建按钮渲染所需的 CSS 自定义属性集合。
 * @param config 按钮配置对象
 */
function cssVars(config: Record<string, unknown>): ButtonVars {
  const colors = toneColors(config)
  const corner = cornerOf(config)
  const textColor = readTrimmedText(config.textColor)
  const vars: ButtonVars = {
    '--btn-accent': colors.accent,
    '--btn-on': colors.on,
    '--btn-radius': `${corner.radius}px`,
    '--btn-cut': `${corner.cut}px`,
    '--btn-border-w': `${clamp(readNumber(config.borderWidth, 1), 0, 4)}px`,
    '--btn-font-size': `${fontSizeOf(config)}px`,
    '--btn-weight': `${clamp(readNumber(config.fontWeight, 600), 100, 900)}`,
    '--btn-tracking': `${clamp(readNumber(config.letterSpacing, 0), 0, 20)}px`,
    '--btn-gap': `${clamp(readNumber(config.gap, 8), 0, 32)}px`,
    '--btn-px': `${clamp(readNumber(config.paddingX, 20), 0, 64)}px`,
    '--btn-py': `${clamp(readNumber(config.paddingY, 10), 0, 48)}px`,
  }
  if (textColor !== '') vars['--btn-text'] = textColor
  if (readBoolean(config.glow)) {
    vars['--btn-glow'] = `${clamp(readNumber(config.glowRadius, 12), 0, 40)}px`
  }
  if (readBoolean(config.pulse)) {
    vars['--btn-pulse'] =
      `${clamp(readNumber(config.pulseDuration, 2), 0.6, 6)}s`
  }
  return vars
}

/**
 * 判断按钮是否配置了可见的主文案或副文案。
 * @param config 按钮配置对象
 */
function hasLabel(config: Record<string, unknown>): boolean {
  return (
    readText(config.text, BUTTON_TEXT_DEFAULT).trim() !== '' ||
    readText(config.subText).trim() !== ''
  )
}

/**
 * 生成按钮的状态与外观修饰类名列表。
 * @param config 按钮配置对象
 */
function classesOf(config: Record<string, unknown>): string[] {
  const classes = [
    `dt-button--${readEnum(config.variant, BUTTON_VARIANT_VALUES, 'solid')}`,
    `dt-button--${cornerOf(config).shape}`,
    `dt-button--icon-${readEnum(config.iconPosition, BUTTON_ICON_POSITION_VALUES, 'left')}`,
    `dt-button--hover-${readEnum(config.hover, BUTTON_HOVER_VALUES, 'brighten')}`,
    `dt-button--press-${readEnum(config.press, BUTTON_PRESS_VALUES, 'sink')}`,
  ]
  if (readEnum(config.sizing, BUTTON_SIZING_VALUES, 'fill') === 'fill') {
    classes.push('dt-button--fill')
  }
  if (readBoolean(config.glow)) classes.push('dt-button--glow')
  if (readBoolean(config.pulse)) classes.push('dt-button--pulse')
  if (!hasLabel(config)) classes.push('dt-button--icon-only')
  return classes
}

/**
 * 计算按钮外层容器的排布对齐样式。
 * @param config 按钮配置对象
 */
function hostStyle(config: Record<string, unknown>): CSSProperties {
  if (readEnum(config.sizing, BUTTON_SIZING_VALUES, 'fill') === 'fill') {
    return { justifyContent: 'flex-start', alignItems: 'stretch' }
  }
  return {
    justifyContent:
      JUSTIFY[readEnum(config.align, BUTTON_ALIGN_VALUES, 'center')],
    alignItems:
      ALIGN_ITEMS[readEnum(config.vAlign, BUTTON_VALIGN_VALUES, 'center')],
  }
}

/**
 * 在缺少可见文案时生成按钮无障碍标签。
 * @param text 按钮主文案
 * @param subText 按钮副文案
 * @param hint 悬停提示文案
 */
function ariaLabelOf(
  text: string,
  subText: string,
  hint: string,
): string | undefined {
  if (text.trim() !== '' || subText.trim() !== '') return undefined
  return hint === '' ? BUTTON_TEXT_DEFAULT : hint
}

/**
 * 根据按钮配置生成完整的按钮渲染规格。
 * @param config 按钮配置对象
 */
export function readButtonSpec(config: Record<string, unknown>): ButtonSpec {
  const text = readText(config.text, BUTTON_TEXT_DEFAULT)
  const subText = readText(config.subText)
  const hint = readTrimmedText(config.hint)
  return {
    text,
    subText,
    icon: readEnum(config.icon, BUTTON_ICON_VALUES, ''),
    iconSize: iconSizeOf(config),
    hint,
    ariaLabel: ariaLabelOf(text, subText, hint),
    linkValue: readTrimmedText(config.linkValue),
    isDisabled: readBoolean(config.disabled),
    contour: config.variant === 'contour' ? cornerOf(config) : null,
    isHud: readEnum(config.variant, BUTTON_VARIANT_VALUES, 'solid') === 'hud',
    hasSweep:
      readEnum(config.hover, BUTTON_HOVER_VALUES, 'brighten') === 'sweep',
    hasLabel: hasLabel(config),
    classes: classesOf(config),
    vars: cssVars(config),
    hostStyle: hostStyle(config),
  }
}
