/**
 * @fileoverview 主题的数据形状：一套主题由哪些语义 token 组成，以及一套内置
 * 主题的注册项。分组沿用 tokens.scss 自己的语义分组，path → CSS 变量名的桥接
 * 表在 themeEngine.ts。
 */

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
    /** 三级正文：空态提示 / 单位 / 次要说明，按正文口径要过 4.5:1 */
    disabled: string
    title: string
    inverse: string
    onEmphasis: string
  }
  /** `onSurface` 用于普通或淡色表面上的文字；填充色使用 `#hex` 以生成 RGB 伴生值。 */
  accent: { primary: string; secondary: string; onSurface: string }
  /** 状态填充使用 `#hex`；对应的 `OnSurface` 用于普通或淡色表面上的文字。 */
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

export interface ThemeDefinition {
  id: string
  name: string
  mode: 'dark' | 'light'
  tokens: ThemeTokens
  /** 超出 ThemeTokens 的附加 CSS 变量；切主题时幂等 set-or-remove。 */
  extraVars?: Record<string, string>
  /** true = 取值逐项等于 tokens.scss 的 :root，注入时只做 removeProperty。 */
  isRootDefault?: boolean
}
