/**
 * @fileoverview 定义主题语义令牌结构与主题预设注册项类型。
 */

/** 主题语义令牌集合。 */
export interface ThemeTokens {
  surface: {
    base: string
    sunken: string
    panel: string
    raised: string
    overlay: string
  }
  border: { subtle: string; default: string; strong: string; hover: string }
  text: {
    primary: string
    secondary: string
    disabled: string
    title: string
    inverse: string
    onEmphasis: string
  }
  accent: { primary: string; secondary: string; onSurface: string }
  state: {
    success: string
    successOnSurface: string
    warning: string
    warningOnSurface: string
    danger: string
    dangerOnSurface: string
    info: string
    infoOnSurface: string
    idle: string
    offline: string
  }
  fx: {
    glowTitle: string
    cornerColor: string
    scanline: string
    gridLine: string
    scrim: string
    shadowModal: string
    shadowMenu: string
    shadowInset: string
    sheen: string
    transition: string
  }
}

/** 单个内置主题预设的完整定义。 */
export interface ThemeDefinition {
  id: string
  name: string
  mode: 'dark' | 'light'
  tokens: ThemeTokens
  extraVars?: Record<string, string>
  isRootDefault?: boolean
}
