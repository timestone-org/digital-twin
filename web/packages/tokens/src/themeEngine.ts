/**
 * @fileoverview 提供主题预设查询、颜色转换及全局或局部主题应用能力。
 */
import { DEFAULT_PRESET, THEME_PRESETS } from './themePresets'
import type { ThemeDefinition, ThemeTokens } from './themeTokens'

export type { ThemeDefinition, ThemeTokens } from './themeTokens'

/** 语义令牌分组名称联合类型。 */
type TokenGroup = keyof ThemeTokens
/** 扁平化语义令牌路径联合类型。 */
type TokenPath = {
  [G in TokenGroup]: `${G}.${keyof ThemeTokens[G] & string}`
}[TokenGroup]

// 语义令牌路径与 CSS 变量名的映射。
export const TOKEN_CSS_VAR: Record<TokenPath, string> = {
  'surface.base': '--surface-base',
  'surface.sunken': '--surface-sunken',
  'surface.panel': '--surface-panel',
  'surface.raised': '--surface-raised',
  'surface.overlay': '--surface-overlay',

  'border.subtle': '--border-subtle',
  'border.default': '--border-default',
  'border.strong': '--border-strong',
  'border.hover': '--border-hover',

  'text.primary': '--text-primary',
  'text.secondary': '--text-secondary',
  'text.disabled': '--text-disabled',
  'text.title': '--text-title',
  'text.inverse': '--text-inverse',
  'text.onEmphasis': '--text-on-emphasis',

  'accent.primary': '--accent-primary',
  'accent.secondary': '--accent-secondary',
  'accent.onSurface': '--accent-on-surface',

  'state.success': '--state-success',
  'state.successOnSurface': '--state-success-on-surface',
  'state.warning': '--state-warning',
  'state.warningOnSurface': '--state-warning-on-surface',
  'state.danger': '--state-danger',
  'state.dangerOnSurface': '--state-danger-on-surface',
  'state.info': '--state-info',
  'state.infoOnSurface': '--state-info-on-surface',
  'state.idle': '--state-idle',
  'state.offline': '--state-offline',

  'fx.glowTitle': '--fx-glow-title',
  'fx.cornerColor': '--fx-corner-color',
  'fx.scanline': '--fx-scanline',
  'fx.gridLine': '--fx-grid-line',
  'fx.scrim': '--fx-scrim',
  'fx.shadowModal': '--fx-shadow-modal',
  'fx.shadowMenu': '--fx-shadow-menu',
  'fx.shadowInset': '--fx-shadow-inset',
  'fx.sheen': '--fx-sheen',
  'fx.transition': '--fx-transition',
}

export const DEFAULT_THEME_ID = 'dark-tech' // 默认主题标识。

const THEME_BY_ID = new Map(THEME_PRESETS.map((theme) => [theme.id, theme])) // 按标识索引的内置主题表。

/** 返回全部内置主题定义列表。 */
export function listThemes(): readonly ThemeDefinition[] {
  return THEME_PRESETS
}

/**
 * 按标识查找主题定义，未知或空标识回退为默认主题。
 * @param id 主题标识
 */
export function getTheme(id?: string | null): ThemeDefinition {
  return (id == null ? undefined : THEME_BY_ID.get(id)) ?? DEFAULT_PRESET
}

const HEX_PATTERN = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/ // 三位或六位十六进制颜色匹配模式。

/**
 * 将十六进制颜色字面量解析为 RGB 三元组文本，非十六进制返回 null。
 * @param hex 待解析的颜色字面量
 */
export function hexToRgbTriplet(hex: string): string | null {
  const value = hex.trim()
  if (!HEX_PATTERN.test(value)) return null
  const digits = value.slice(1)
  const full =
    digits.length === 3 ? digits.replace(/./g, (char) => char + char) : digits
  const red = parseInt(full.slice(0, 2), 16)
  const green = parseInt(full.slice(2, 4), 16)
  const blue = parseInt(full.slice(4, 6), 16)
  return `${red}, ${green}, ${blue}`
}

/**
 * 将语义令牌分组对象摊平为路径到取值的映射。
 * @param tokens 语义令牌集合
 */
function flattenTokens(tokens: ThemeTokens): Record<string, string> {
  const { surface, border, text, accent, state, fx } = tokens
  const groups: Record<string, Record<string, string>> = {
    surface,
    border,
    text,
    accent,
    state,
    fx,
  }
  const flat: Record<string, string> = {}
  for (const [group, entries] of Object.entries(groups)) {
    for (const [key, value] of Object.entries(entries)) {
      flat[`${group}.${key}`] = value
    }
  }
  return flat
}

/**
 * 向样式对象写入或清理令牌及其 RGB 伴生变量。
 * @param style 宿主元素内联样式对象
 * @param cssVar CSS 变量名
 * @param value 目标取值，缺省时清理变量
 * @param isScoped 是否为局部主题作用域
 */
function writeToken(
  style: CSSStyleDeclaration,
  cssVar: string,
  value?: string,
  isScoped = false,
): void {
  if (value === undefined) {
    style.removeProperty(cssVar)
    style.removeProperty(`${cssVar}-rgb`)
    return
  }
  style.setProperty(cssVar, value)
  const triplet = hexToRgbTriplet(value)
  if (triplet === null && isScoped)
    style.setProperty(`${cssVar}-rgb`, 'initial')
  else if (triplet === null) style.removeProperty(`${cssVar}-rgb`)
  else style.setProperty(`${cssVar}-rgb`, triplet)
}

// 全部内置主题声明的附加变量键并集。
const EXTRA_VAR_UNIVERSE: readonly string[] = [
  ...new Set(
    THEME_PRESETS.flatMap((theme) => Object.keys(theme.extraVars ?? {})),
  ),
]

// 局部主题需补齐的派生别名与附加变量默认值。
export const SCOPED_THEME_DEFAULTS: Readonly<Record<string, string>> = {
  '--border-focus': 'var(--accent-primary)',
  '--card-bg': 'var(--surface-panel)',
  '--card-border': 'var(--border-default)',
  '--card-border-hover': 'var(--border-hover)',
  '--card-corner-color': 'var(--fx-corner-color)',
  '--dashboard-chart-style': 'classic',
  '--dashboard-dot-image':
    'radial-gradient(circle at 1px 1px, var(--border-subtle) 1px, transparent 1.4px)',
  '--dashboard-stage-image': 'none',
  '--neutral-fg-rgb': '255, 255, 255',
  '--card-corner-display': 'block',
}

/**
 * 幂等写入主题附加变量并清理上一主题遗留键。
 * @param el 承载主题变量的宿主元素
 * @param extraVars 当前主题附加变量集合
 */
function applyExtraVars(
  el: HTMLElement,
  extraVars: Record<string, string>,
): void {
  for (const name of EXTRA_VAR_UNIVERSE) {
    const value = extraVars[name]
    if (value === undefined) el.style.removeProperty(name)
    else el.style.setProperty(name, value)
  }
}

/**
 * 将指定主题幂等应用到目标宿主元素。
 * @param el 承载主题变量的宿主元素
 * @param id 主题标识，缺省或未知时回退为默认主题
 */
export function applyTheme(el: HTMLElement, id?: string | null): void {
  const theme = getTheme(id)
  const values = theme.isRootDefault ? null : flattenTokens(theme.tokens)
  for (const [path, cssVar] of Object.entries(TOKEN_CSS_VAR)) {
    writeToken(el.style, cssVar, values?.[path])
  }
  applyExtraVars(el, theme.extraVars ?? {})
  el.style.colorScheme = theme.mode
}

/**
 * 在目标元素上独立应用局部主题，传入 null 时清除覆盖并恢复继承。
 * @param el 承载局部主题的宿主元素
 * @param id 主题标识，null 表示恢复祖先主题继承
 */
export function applyScopedTheme(el: HTMLElement, id: string | null): void {
  const theme = id === null ? null : getTheme(id)
  const values: Record<string, string> =
    theme === null ? {} : flattenTokens(theme.tokens)
  for (const [path, cssVar] of Object.entries(TOKEN_CSS_VAR)) {
    const value = values[path]
    writeToken(el.style, cssVar, value, true)
  }
  for (const [name, fallback] of Object.entries(SCOPED_THEME_DEFAULTS)) {
    if (theme === null) el.style.removeProperty(name)
    else el.style.setProperty(name, theme.extraVars?.[name] ?? fallback)
  }
  el.style.colorScheme = theme?.mode ?? ''
}
