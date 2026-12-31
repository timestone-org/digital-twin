/**
 * @fileoverview 卡片外观配置到渲染样式变量与修饰类的映射规则，提供边框、角标、标题及动效样式的合并与解析入口。
 */
import {
  dashboardDigitFontFamily,
  type CardChrome,
  type ChromeKey,
} from '@dt/contracts'

// 可选的卡片边框样式定义列表
export const CARD_BORDER_STYLE_OPTIONS = [
  { value: 'solid', label: '标准细线' },
  { value: 'glow', label: '霓虹辉光' },
  { value: 'double', label: '双层描边' },
  { value: 'dashed', label: '虚线描边' },
  { value: 'bracket', label: '角括号' },
  { value: 'cut', label: '切角边框' },
  { value: 'breathe', label: '呼吸描边' },
  { value: 'glass', label: '玻璃细边' },
  { value: 'none', label: '无边框' },
] as const

/** 支持的卡片边框样式取值联合类型。 */
export type CardBorderStyle =
  (typeof CARD_BORDER_STYLE_OPTIONS)[number]['value']

// 合法边框样式集合
const CARD_BORDER_STYLES = new Set<string>(
  CARD_BORDER_STYLE_OPTIONS.map((option) => option.value),
)

/**
 * 归一化卡片边框样式，无效或缺失值回退为标准细线。
 * @param value 待归一化的边框样式值
 */
export function normalizeCardBorderStyle(value: unknown): CardBorderStyle {
  return typeof value === 'string' && CARD_BORDER_STYLES.has(value)
    ? (value as CardBorderStyle)
    : 'solid'
}

/**
 * 判断卡片外观是否为显式无边框配置。
 * @param chrome 已合并的卡片外观配置
 */
export function isChromeFrameless(chrome: CardChrome): boolean {
  return chrome.borderStyle === 'none'
}

/**
 * 将未知值安全收窄为普通键值对象，非法值返回空对象。
 * @param value 待检查的输入值
 */
function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * 合并大屏级默认与模块级覆盖卡片外观配置，模块级优先。
 * @param base 大屏级默认卡片外观配置
 * @param override 模块级覆盖卡片外观配置
 */
export function mergeCardChrome(base: unknown, override: unknown): CardChrome {
  return { ...asRecord(base), ...asRecord(override) }
}

/**
 * 解析外观配置中的有限数值，无效或空值返回 null。
 * @param value 待解析的数值或数字字符串
 */
function chromeNum(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

// 描边边数到边框宽度简写映射
const BORDER_SIDE_WIDTH: Record<string, string> = {
  top: '1px 0 0',
  bottom: '0 0 1px',
  left: '0 0 0 1px',
  right: '0 1px 0 0',
}

const BREATHE_SECONDS = 6 // 边框呼吸动画默认周期秒数

const HOVER_LIFT_DURATION = '0.3s' // 悬停上浮过渡时长

/**
 * 在值非空时写入目标 CSS 变量映射表。
 * @param out 输出的 CSS 变量映射表
 * @param name CSS 变量名
 * @param value 变量取值
 */
function put(
  out: Record<string, string>,
  name: string,
  value: string | undefined,
): void {
  if (value !== undefined) out[name] = value
}

/**
 * 读取可原样透传的字符串或有限数值外观字段。
 * @param chrome 卡片外观配置
 * @param key 外观字段键名
 */
function rawOf(chrome: CardChrome, key: ChromeKey): string | undefined {
  const value = chrome[key]
  if (typeof value === 'string') return value === '' ? undefined : value
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : undefined
  }
  return undefined
}

/**
 * 读取数值外观字段并格式化为像素单位字符串。
 * @param chrome 卡片外观配置
 * @param key 外观字段键名
 */
function pxOf(chrome: CardChrome, key: ChromeKey): string | undefined {
  const parsed = chromeNum(chrome[key])
  return parsed === null ? undefined : `${parsed}px`
}

/**
 * 读取数值外观字段并格式化为秒单位字符串。
 * @param chrome 卡片外观配置
 * @param key 外观字段键名
 */
function secOf(chrome: CardChrome, key: ChromeKey): string | undefined {
  const parsed = chromeNum(chrome[key])
  return parsed === null ? undefined : `${parsed}s`
}

/**
 * 读取数值外观字段并格式化为无单位数字字符串。
 * @param chrome 卡片外观配置
 * @param key 外观字段键名
 */
function numOf(chrome: CardChrome, key: ChromeKey): string | undefined {
  const parsed = chromeNum(chrome[key])
  return parsed === null ? undefined : String(parsed)
}

/**
 * 根据透视偏转与倾斜配置生成面板投影变换表达式。
 * @param chrome 卡片外观配置
 */
function panelProjection(chrome: CardChrome): string | undefined {
  const x = Math.max(-15, Math.min(15, chromeNum(chrome.panelSkewX) ?? 0))
  const y = Math.max(-15, Math.min(15, chromeNum(chrome.panelSkewY) ?? 0))
  const yaw = Math.max(-30, Math.min(30, chromeNum(chrome.panelYaw) ?? 0))
  const transforms = []
  if (yaw) transforms.push(`perspective(1600px) rotateY(${yaw}deg)`)
  if (x || y) transforms.push(`skew(${x}deg, ${y}deg)`)
  return transforms.length ? transforms.join(' ') : undefined
}

/**
 * 生成背景、描边、圆角及显隐相关的 CSS 变量。
 * @param chrome 卡片外观配置
 */
function frameVars(chrome: CardChrome): Record<string, string> {
  const out: Record<string, string> = {}
  put(out, '--card-projection', panelProjection(chrome))
  const angle = chromeNum(chrome.panelAngle)
  if (angle !== null)
    out['--card-angle'] = Math.min(6, Math.max(-6, angle)) + 'deg'
  put(out, '--card-bg', rawOf(chrome, 'bg'))
  put(out, '--card-border', rawOf(chrome, 'border'))
  put(out, '--card-border-hover', rawOf(chrome, 'borderHover'))
  put(out, '--card-corner-color', rawOf(chrome, 'cornerColor'))
  put(out, '--card-title-color', rawOf(chrome, 'titleColor'))
  put(out, '--card-radius', pxOf(chrome, 'radius'))
  put(out, '--card-content-padding', pxOf(chrome, 'contentPadding'))
  if (chrome.corners === false) out['--card-corner-display'] = 'none'
  if (chrome.showTitle === false) out['--card-title-display'] = 'none'
  return out
}

/**
 * 生成边框呼吸动画与单边描边相关的 CSS 变量。
 * @param chrome 卡片外观配置
 */
function borderVars(chrome: CardChrome): Record<string, string> {
  const out: Record<string, string> = {}
  if (chrome.borderPulse === true) {
    const seconds = chromeNum(chrome.borderPulseDuration) ?? BREATHE_SECONDS
    out['--card-anim'] = `dt-card-breathe ${seconds}s ease-in-out infinite`
  }
  put(out, '--card-pulse-dur', secOf(chrome, 'borderPulseDuration'))
  const side = chrome.borderSide
  put(
    out,
    '--card-border-side',
    typeof side === 'string' ? BORDER_SIDE_WIDTH[side] : undefined,
  )
  return out
}

/**
 * 生成角标尺寸、辉光、透明度与偏移相关的 CSS 变量。
 * @param chrome 卡片外观配置
 */
function cornerVars(chrome: CardChrome): Record<string, string> {
  const out: Record<string, string> = {}
  put(out, '--card-corner-size', pxOf(chrome, 'cornerSize'))
  put(out, '--card-corner-glow', pxOf(chrome, 'cornerGlow'))
  put(out, '--card-corner-opacity', numOf(chrome, 'cornerOpacity'))
  put(out, '--card-corner-off', pxOf(chrome, 'cornerOffset'))
  return out
}

/**
 * 将标题内边距三元数组格式化为 CSS 简写值。
 * @param value 标题内边距配置值
 */
function titlePadValue(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length !== 3) return undefined
  const [top, sides, bottom] = value.map((cell) => chromeNum(cell))
  if (top == null || sides == null || bottom == null) return undefined
  return `${top}px ${sides}px ${bottom}px`
}

/**
 * 生成标题条排版、竖条样式与配色相关的 CSS 变量。
 * @param chrome 卡片外观配置
 */
function titleVars(chrome: CardChrome): Record<string, string> {
  const out: Record<string, string> = {}
  if (chrome.titleAlign === 'bottom') out['--card-title-align'] = 'flex-end'
  put(out, '--card-title-pad', titlePadValue(chrome.titlePadding))
  const gap = chromeNum(chrome.titleGap)
  if (gap !== null && gap > 0) out['--card-title-gap'] = `${gap}px`
  put(out, '--card-title-size', pxOf(chrome, 'titleFontSize'))
  put(out, '--card-title-weight', rawOf(chrome, 'titleFontWeight'))
  put(out, '--card-title-ls', pxOf(chrome, 'titleLetterSpacing'))
  put(out, '--card-title-bar-w', pxOf(chrome, 'titleBarWidth'))
  if (chrome.titleBarFull === true) {
    out['--card-title-bar-h'] = '100%'
    out['--card-title-bar-align'] = 'stretch'
  }
  put(out, '--card-title-bar-radius', pxOf(chrome, 'titleBarRadius'))
  put(out, '--card-title-bar-glow', pxOf(chrome, 'titleBarGlow'))
  put(out, '--card-title-bar', rawOf(chrome, 'titleBarColor'))
  put(out, '--card-title-bar-alt', rawOf(chrome, 'titleBarColorAlt'))
  return out
}

/**
 * 生成标题脉动动画与右侧装饰带相关的 CSS 变量。
 * @param chrome 卡片外观配置
 */
function titleMotionVars(chrome: CardChrome): Record<string, string> {
  const out: Record<string, string> = {}
  if (chrome.titlePulse === true) {
    out['--card-title-anim'] = 'dt-title-pulse'
    out['--card-title-text-anim'] = 'dt-title-glow-pulse'
  }
  put(out, '--card-title-anim-dur', secOf(chrome, 'titlePulseDuration'))
  const rule = chrome.titleRule
  if (rule === 'none') {
    out['--card-title-rule-display'] = 'none'
    out['--card-title-text-flex'] = '1 1 0%'
  }
  if (rule === 'ribbon') out['--card-title-ribbon'] = 'block'
  if (rule === 'line' || rule === 'hatch' || rule === 'ribbon') {
    out['--card-title-rule-display'] = 'block'
    out['--card-title-text-flex'] = '0 1 auto'
    if (rule === 'line') out['--card-title-rule-hatch'] = 'transparent'
  }
  put(out, '--card-title-rule-h', pxOf(chrome, 'titleRuleHeight'))
  put(out, '--card-title-rule-opacity', numOf(chrome, 'titleRuleOpacity'))
  return out
}

// 字体档位到主题字体变量映射
const FONT_FAMILY_VAR: Record<string, string> = {
  sans: 'var(--font-sans)',
  display: 'var(--font-display)',
  mono: 'var(--font-mono)',
}

/**
 * 生成卡片正文排版相关的 CSS 变量。
 * @param chrome 卡片外观配置
 */
function textVars(chrome: CardChrome): Record<string, string> {
  const out: Record<string, string> = {}
  const family = chrome.fontFamily
  put(
    out,
    '--card-font',
    typeof family === 'string' ? FONT_FAMILY_VAR[family] : undefined,
  )
  put(out, '--card-digit-font', dashboardDigitFontFamily(chrome.digitFont))
  put(out, '--card-font-size', pxOf(chrome, 'fontSize'))
  put(out, '--card-text', rawOf(chrome, 'textColor'))
  return out
}

/**
 * 生成背景模糊与悬停上浮等质感效果的 CSS 变量。
 * @param chrome 卡片外观配置
 */
function fxVars(chrome: CardChrome): Record<string, string> {
  const out: Record<string, string> = {}
  const blur = chromeNum(chrome.backdropBlur)
  if (blur !== null) {
    out['--card-backdrop-blur'] = blur > 0 ? `blur(${blur}px)` : 'none'
  }
  const lift = chromeNum(chrome.hoverLift)
  if (lift !== null) {
    out['--card-hover-lift'] = `${lift}px`
    if (lift !== 0) out['--card-hover-lift-dur'] = HOVER_LIFT_DURATION
  }
  return out
}

/**
 * 将卡片外观配置转换为对应的 CSS 自定义变量映射表，未设置的项不输出。
 * @param chrome 已合并的卡片外观配置
 */
export function cardVars(chrome: CardChrome): Record<string, string> {
  return {
    ...frameVars(chrome),
    ...borderVars(chrome),
    ...cornerVars(chrome),
    ...titleVars(chrome),
    ...titleMotionVars(chrome),
    ...textVars(chrome),
    ...fxVars(chrome),
  }
}

// 非默认角标形状到修饰类名映射
const CORNER_STYLE_CLASS: Record<string, string> = {
  bracket: 'dt-corners--bracket',
  dot: 'dt-corners--dot',
}

/**
 * 获取角标形状对应的修饰类名，默认或无效值返回 undefined。
 * @param chrome 卡片外观配置
 */
function cornerStyleClass(chrome: CardChrome): string | undefined {
  const style = chrome.cornerStyle
  return typeof style === 'string' ? CORNER_STYLE_CLASS[style] : undefined
}

/**
 * 计算有框卡片需要附加的边框、角标与悬停修饰类名列表。
 * @param chrome 已合并的卡片外观配置
 */
export function cardChromeClasses(chrome: CardChrome): string[] {
  const classes: string[] = ['dt-corners']
  const border = chrome.borderStyle
  if (border != null && border !== '' && !isChromeFrameless(chrome)) {
    classes.push(`dt-card-border--${normalizeCardBorderStyle(border)}`)
  }
  const corner = cornerStyleClass(chrome)
  if (corner) classes.push(corner)
  if (chrome.hoverGlow === true) classes.push('dt-module--hover-glow')
  return classes
}

/**
 * 计算无框裸模块描边浮层需要附加的修饰类名列表，未显式配置边框时返回空数组。
 * @param chrome 已合并的卡片外观配置
 */
export function bareBorderClasses(chrome: CardChrome): string[] {
  const border = chrome.borderStyle
  if (border == null || border === '' || isChromeFrameless(chrome)) return []
  const classes = [
    'dt-module__border',
    `dt-card-border--${normalizeCardBorderStyle(border)}`,
    'dt-corners',
  ]
  const corner = cornerStyleClass(chrome)
  if (corner) classes.push(corner)
  return classes
}

/** 单个模块的卡片外观解析结果。 */
export interface CardChromeRender {
  isFramed: boolean
  /** 待注入的内联 CSS 变量，无覆盖项时为 undefined。 */
  style: Record<string, string> | undefined
  classes: string[]
  /** 裸模块的描边浮层类名列表。 */
  overlay: string[]
}

/**
 * 合并大屏级与模块级外观配置并计算最终渲染所需的变量、类名与描边浮层配置。
 * @param base 大屏级默认卡片外观配置
 * @param override 模块级覆盖卡片外观配置
 * @param isCard 模块清单是否声明使用卡片框
 * @param isConfigurable 模块清单是否允许自定义统一外观
 */
export function resolveCardChrome(
  base: unknown,
  override: unknown,
  isCard: boolean,
  isConfigurable = true,
): CardChromeRender {
  const chrome = mergeCardChrome(base, override)
  const isFramed = isConfigurable && isCard && !isChromeFrameless(chrome)
  const vars = cardVars(chrome)
  const isBare = isConfigurable && !isCard
  return {
    isFramed,
    style: Object.keys(vars).length === 0 ? undefined : vars,
    classes: isFramed
      ? cardChromeClasses(chrome)
      : isBare && chrome.borderStyle === 'glass'
        ? ['dt-module--glass-surface']
        : [],
    overlay: isBare ? bareBorderClasses(chrome) : [],
  }
}
