// @vitest-environment node —— 直接读 tokens.scss 源文件，需要 import.meta.url 是 file: URL
/**
 * @fileoverview 验证内置主题预设的文字对比度、取值格式与样式表声明覆盖契约。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { SCOPED_THEME_DEFAULTS, TOKEN_CSS_VAR } from '../src/themeEngine'
import { DEFAULT_PRESET, THEME_PRESETS } from '../src/themePresets'
import type { ThemeDefinition } from '../src/themeTokens'

// 设计令牌样式表全文。
const SCSS = readFileSync(
  fileURLToPath(new URL('../src/tokens.scss', import.meta.url)),
  'utf8',
)

// 样式表根作用域声明的变量映射表。
const DECLARED = new Map<string, string>(
  [...SCSS.matchAll(/^\s{2}(--[a-z0-9-]+):\s*([^;]+);/gm)].map((found) => [
    found[1] ?? '',
    (found[2] ?? '').trim(),
  ]),
)

const AA_BODY = 4.5 // WCAG AA 正文对比度阈值。

/** RGB 颜色通道三元组。 */
type Rgb = [number, number, number]

/**
 * 解析颜色字面量为 RGB 三元组与透明度。
 * @param value 颜色字面量
 */
function parseColor(value: string): { rgb: Rgb; alpha: number } {
  const hex = /^#([0-9a-f]{6})$/i.exec(value)
  if (hex) {
    const digits = hex[1] ?? ''
    return {
      rgb: [0, 2, 4].map((at) => parseInt(digits.slice(at, at + 2), 16)) as Rgb,
      alpha: 1,
    }
  }
  const rgba =
    /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/.exec(value)
  if (!rgba) throw new Error(`无法解析颜色：${value}`)
  return {
    rgb: [1, 2, 3].map((at) => Number(rgba[at])) as Rgb,
    alpha: rgba[4] === undefined ? 1 : Number(rgba[4]),
  }
}

/**
 * 将前景颜色按透明度合成至不透明背景色上。
 * @param color 前景颜色字面量
 * @param backdrop 背景 RGB 三元组
 */
function composite(color: string, backdrop: Rgb): Rgb {
  const { rgb, alpha } = parseColor(color)
  return rgb.map((channel, at) =>
    Math.round(channel * alpha + (backdrop[at] ?? 0) * (1 - alpha)),
  ) as Rgb
}

/**
 * 计算 RGB 颜色的相对亮度。
 * @param rgb RGB 颜色通道三元组
 */
function luminance([red, green, blue]: Rgb): number {
  /**
   * 将单个 sRGB 通道值转换为线性亮度值。
   * @param value 0 至 255 的颜色通道值
   */
  const channel = (value: number) => {
    const ratio = value / 255
    return ratio <= 0.03928 ? ratio / 12.92 : ((ratio + 0.055) / 1.055) ** 2.4
  }
  return (
    0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)
  )
}

/**
 * 计算前景色与背景色之间的 WCAG 对比度。
 * @param foreground 前景 RGB 三元组
 * @param background 背景 RGB 三元组
 */
function contrast(foreground: Rgb, background: Rgb): number {
  const [high, low] = [luminance(foreground), luminance(background)].sort(
    (left, right) => right - left,
  )
  return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05)
}

/**
 * 将主题预设摊平为令牌路径到取值的映射。
 * @param theme 主题预设定义
 */
function tokenValues(theme: ThemeDefinition): Record<string, string> {
  const { surface, border, text, accent, state, fx } = theme.tokens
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
 * 计算主题基础背景与合成面板背景色集合。
 * @param theme 主题预设定义
 */
function backdrops(theme: ThemeDefinition): Array<[string, Rgb]> {
  const base = parseColor(theme.tokens.surface.base).rgb
  return [
    ['surface.base', base],
    ['surface.panel', composite(theme.tokens.surface.panel, base)],
  ]
}

/**
 * 计算叠加半透明强调着色后的背景色。
 * @param backdrop 原始背景 RGB 三元组
 * @param fill 着色前景色字面量
 */
function withTint(backdrop: Rgb, fill: string): Rgb {
  const { rgb } = parseColor(fill)
  return composite(`rgba(${rgb.join(', ')}, 0.24)`, backdrop)
}

/** 验证各内置主题预设在正文、实心按钮与着色表面上的文字对比度。 */
describe('预设的文字对比度', () => {
  /** 验证各主题正文文字在基础与面板底色上均满足 AA 对比度。 */
  it.each(THEME_PRESETS)('$name 的正文在两种底色上都过 AA', (theme) => {
    const body = [
      theme.tokens.text.primary,
      theme.tokens.text.secondary,
      theme.tokens.text.disabled,
    ]
    for (const [, backdrop] of backdrops(theme)) {
      for (const color of body) {
        expect(
          contrast(composite(color, backdrop), backdrop),
        ).toBeGreaterThanOrEqual(AA_BODY)
      }
    }
  })

  /** 验证各主题实心强调及状态背景上的前景文字均满足 AA 对比度。 */
  it.each(THEME_PRESETS)('$name 的强调实心底上前景过 AA', (theme) => {
    const { accent, state, text } = theme.tokens
    const onEmphasis = [accent.primary, state.success, state.danger, state.info]
    for (const fill of onEmphasis) {
      expect(
        contrast(parseColor(text.onEmphasis).rgb, parseColor(fill).rgb),
      ).toBeGreaterThanOrEqual(AA_BODY)
    }
    expect(
      contrast(parseColor(text.inverse).rgb, parseColor(state.warning).rgb),
    ).toBeGreaterThanOrEqual(AA_BODY)
  })

  /** 验证各主题强调文字色在基础与面板底色上均满足 AA 对比度。 */
  it.each(THEME_PRESETS)('$name 的强调色当文字用也过 AA', (theme) => {
    for (const [, backdrop] of backdrops(theme)) {
      expect(
        contrast(composite(theme.tokens.accent.onSurface, backdrop), backdrop),
      ).toBeGreaterThanOrEqual(AA_BODY)
    }
  })

  /** 验证各主题强调与状态文字在常规及着色表面上均满足 AA 对比度。 */
  it.each(THEME_PRESETS)(
    '$name 的强调与状态文字在普通和着色表面都过 AA',
    (theme) => {
      const { accent, state, surface } = theme.tokens
      const base = parseColor(surface.base).rgb
      const surfaces: Array<[string, Rgb]> = [
        ...backdrops(theme),
        ['surface.raised', composite(surface.raised, base)],
        ['surface.overlay', composite(surface.overlay, base)],
      ]
      const intents = [
        ['primary', accent.onSurface, accent.primary],
        ['success', state.successOnSurface, state.success],
        ['warning', state.warningOnSurface, state.warning],
        ['danger', state.dangerOnSurface, state.danger],
        ['info', state.infoOnSurface, state.info],
      ] as const
      for (const [intent, foreground, fill] of intents) {
        for (const [name, backdrop] of surfaces) {
          for (const background of [backdrop, withTint(backdrop, fill)]) {
            expect(
              contrast(composite(foreground, background), background),
              `${intent} on ${name}`,
            ).toBeGreaterThanOrEqual(AA_BODY)
          }
        }
      }
    },
  )

  /** 验证各主题次要文字对比度高于三级文字。 */
  it.each(THEME_PRESETS)('$name 的次要文字明显强于三级文字', (theme) => {
    const base = parseColor(theme.tokens.surface.base).rgb
    const secondary = contrast(
      composite(theme.tokens.text.secondary, base),
      base,
    )
    const disabled = contrast(composite(theme.tokens.text.disabled, base), base)
    expect(secondary).toBeGreaterThan(disabled)
  })

  /** 验证各主题离线与空闲状态色满足最低可读对比度。 */
  it.each(THEME_PRESETS)('$name 的离线与空闲状态色可读', (theme) => {
    const base = parseColor(theme.tokens.surface.base).rgb
    for (const color of [theme.tokens.state.offline, theme.tokens.state.idle]) {
      expect(contrast(composite(color, base), base)).toBeGreaterThanOrEqual(4)
    }
  })
})

/** 验证内置主题预设的颜色格式、令牌完整性与冻结集合。 */
describe('预设的取值形状', () => {
  const RGB_CONSUMED = [
    'accent.primary',
    'accent.secondary',
    'state.success',
    'state.warning',
    'state.danger',
    'state.info',
    'text.title',
  ]

  /** 验证生成 RGB 伴生变量的令牌取值均为六位十六进制颜色。 */
  it.each(THEME_PRESETS)(
    '$name 里被 rgba(var(--x-rgb)) 消费的 token 全是 #hex',
    (theme) => {
      const values = tokenValues(theme)
      for (const path of RGB_CONSUMED) {
        expect(values[path]).toMatch(/^#[0-9a-f]{6}$/)
      }
    },
  )

  /** 验证每套预设完整定义了全部语义令牌路径。 */
  it.each(THEME_PRESETS)('$name 给全了每一个 token 路径', (theme) => {
    const values = tokenValues(theme)
    for (const path of Object.keys(TOKEN_CSS_VAR)) {
      expect(values[path]).toBeTruthy()
    }
  })

  /** 验证内置主题标识、明暗模式与核心色值保持冻结集合一致。 */
  it('id 与主色是冻结集合', () => {
    expect(
      THEME_PRESETS.map((theme) => [
        theme.id,
        theme.mode,
        theme.tokens.surface.base,
        theme.tokens.accent.primary,
        theme.tokens.accent.secondary,
      ]),
    ).toEqual([
      ['dark-tech', 'dark', '#010d1e', '#00cefc', '#45d3fd'],
      ['light', 'light', '#f4f7fb', '#0098c8', '#0077a8'],
      ['naive-green', 'light', '#f9f9f9', '#00b9ab', '#0bac5e'],
      ['nebula-violet', 'dark', '#0a0a1e', '#9d6bff', '#6f7bff'],
      ['emerald', 'dark', '#03140f', '#2ee6a6', '#36d6c2'],
      ['lava-amber', 'dark', '#1a0d05', '#ff8a3d', '#ffb454'],
      ['cobalt-deep', 'dark', '#02091a', '#3a7bff', '#4f9bff'],
      ['cockpit-glass', 'dark', '#070b16', '#22d3ee', '#a78bfa'],
    ])
  })
})

/** 验证主题注入变量集合与样式表声明保持双向一致。 */
describe('注入面与 tokens.scss 对得上', () => {
  /** 验证局部主题默认映射覆盖全部附加变量与派生别名且与样式表同源。 */
  it('局部主题补齐全部附加变量及主题派生别名，默认值与样式表同源', () => {
    const controlled = new Set([
      ...Object.values(TOKEN_CSS_VAR),
      ...Object.values(TOKEN_CSS_VAR).map((name) => `${name}-rgb`),
    ])
    const expected = new Map<string, string>()
    for (const theme of THEME_PRESETS) {
      for (const name of Object.keys(theme.extraVars ?? {})) {
        expected.set(name, DECLARED.get(name) ?? '')
      }
    }
    /**
     * 规范化 CSS 声明值中的空白与括号间距。
     * @param raw 原始 CSS 属性值文本
     */
    const normalizeCss = (raw: string): string =>
      raw
        .replace(/\s+/g, ' ')
        .replace(/\(\s+/g, '(')
        .replace(/\s+\)/g, ')')
        .trim()
    for (const [name, value] of DECLARED) {
      const referencesControlled = [...value.matchAll(/var\((--[a-z0-9-]+)\)/g)]
        .map((match) => match[1])
        .some((target) => target !== undefined && controlled.has(target))
      if (!controlled.has(name) && referencesControlled) {
        expected.set(name, normalizeCss(value))
      }
    }
    expect(SCOPED_THEME_DEFAULTS).toEqual(Object.fromEntries(expected))
  })

  /** 验证映射表中的每个 CSS 变量名均已在样式表中声明。 */
  it.each(Object.entries(TOKEN_CSS_VAR))(
    '%s 写的 %s 在 tokens.scss 里声明过',
    (_path, cssVar) => {
      expect(DECLARED.has(cssVar)).toBe(true)
    },
  )

  /** 验证全部附加变量键均已在样式表中声明。 */
  it('全部 extraVars 的键都在 tokens.scss 里声明过', () => {
    const names = new Set(
      THEME_PRESETS.flatMap((theme) => Object.keys(theme.extraVars ?? {})),
    )
    expect([...names].filter((name) => !DECLARED.has(name))).toEqual([])
  })

  /** 验证默认深色主题逐项与样式表根声明解析值一致。 */
  it('默认深色逐项等于 tokens.scss 的 :root', () => {
    expect(DEFAULT_PRESET.isRootDefault).toBe(true)
    const values = tokenValues(DEFAULT_PRESET)
    for (const [path, cssVar] of Object.entries(TOKEN_CSS_VAR)) {
      expect(values[path]).toBe(resolve(cssVar))
    }
  })

  /** 验证样式表中的每个颜色变量均可通过主题引擎或派生引用覆盖。 */
  it('tokens.scss 里每一个带颜色的变量都够得着，没有换不动的死色', () => {
    const injected = new Set(Object.values(TOKEN_CSS_VAR))
    const viaExtraVars = new Set(
      THEME_PRESETS.flatMap((theme) => Object.keys(theme.extraVars ?? {})),
    )
    const companions = new Set([...injected].map((name) => `${name}-rgb`))

    /**
     * 判断指定 CSS 变量是否属于常量或可由主题引擎覆盖。
     * @param name CSS 变量名
     */
    function reachable(name: string): boolean {
      if (name.startsWith('--fx-const-')) return true
      if (injected.has(name)) return true
      if (viaExtraVars.has(name)) return true
      if (companions.has(name)) return true
      const raw = DECLARED.get(name) ?? ''
      const reference = /^var\((--[a-z0-9-]+)\)$/.exec(raw)
      return reference !== null && reachable(reference[1] ?? '')
    }

    const colourish = [...DECLARED].filter(([, value]) => isColour(value))

    expect(
      colourish.map(([name]) => name).filter((name) => !reachable(name)),
    ).toEqual([])
  })
})

/**
 * 判断 CSS 属性值是否包含颜色字面量或 RGB 三元组。
 * @param value CSS 属性值文本
 */
function isColour(value: string): boolean {
  return (
    /#[0-9a-f]{3,8}\b/i.exec(value) !== null ||
    /\brgba?\(/i.exec(value) !== null ||
    /^\d{1,3},\s*\d{1,3},\s*\d{1,3}$/.exec(value) !== null
  )
}

/**
 * 解析样式表根声明变量并递归展开引用至字面量。
 * @param cssVar 待解析的 CSS 变量名
 */
function resolve(cssVar: string): string {
  const raw = DECLARED.get(cssVar)
  if (raw === undefined) throw new Error(`tokens.scss 缺少 ${cssVar}`)
  const reference = /^var\((--[a-z0-9-]+)\)$/.exec(raw)
  return reference === null ? raw : resolve(reference[1] ?? '')
}
