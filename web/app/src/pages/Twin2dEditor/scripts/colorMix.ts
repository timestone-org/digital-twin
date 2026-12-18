/**
 * @fileoverview 2D 节点样式取色器的语义动态色表与 `color-mix()` 透明度解析/格式化纯函数。
 *
 * ⚠ 生成的 CSS 串严格落在 `sanitizeCssValue` 白名单内（无 `url(` / `@import` / `\`），
 *   只支持 `color-mix(in srgb, <base> <pct>%, transparent)` 这一种规范写法，保证来回解析无损。
 */
import { TWIN_2D_NODE_VARS, clamp, mixTransparent } from '@dt/twin2d'

/** 语义动态色快捷项。 */
export interface Twin2dSemanticColor {
  /** 测试钩子短键。 */
  key: string
  /** 写进文档的 CSS 值。 */
  value: string
  /** 界面展示名。 */
  label: string
  /** 面板色点展示色（部分运行时变量仅在节点盒内定义，面板用对应主题 token 示意）。 */
  swatch: string
}

/** 拆解后的基色与不透明度（0..100）。 */
export interface Twin2dColorMixParts {
  base: string
  alpha: number
}

/** 2D 节点样式高频语义动态色，点击即写入主题自适应 CSS 变量。 */
export const TWIN_2D_SEMANTIC_COLORS: readonly Twin2dSemanticColor[] =
  Object.freeze([
    {
      key: 'accent',
      value: TWIN_2D_NODE_VARS.accent,
      label: '强调色',
      swatch: 'var(--accent-primary)',
    },
    {
      key: 'status',
      value: TWIN_2D_NODE_VARS.status,
      label: '状态色',
      swatch: 'var(--state-success)',
    },
    {
      key: 'text',
      value: 'var(--text-primary)',
      label: '主文字',
      swatch: 'var(--text-primary)',
    },
    {
      key: 'muted',
      value: 'var(--text-secondary)',
      label: '次文字',
      swatch: 'var(--text-secondary)',
    },
    {
      key: 'surface',
      value: 'var(--surface-base)',
      label: '底色',
      swatch: 'var(--surface-base)',
    },
    {
      key: 'transparent',
      value: 'transparent',
      label: '透明',
      swatch: 'transparent',
    },
  ])

const COLOR_MIX_RE =
  /^color-mix\(\s*in\s+srgb\s*,\s*(.+?)\s+(\d+(?:\.\d+)?)%\s*,\s*transparent\s*\)$/i

const FULL_ALPHA = 100

/**
 * 拆解 `color-mix(in srgb, <base> <pct>%, transparent)` 为基色与 0..100 不透明度；
 * 其余写法原样作为基色返回，不透明度记为 100。
 * @param raw 原始颜色串
 */
export function parseColorMix(raw: string): Twin2dColorMixParts {
  const text = raw.trim()
  const matched = COLOR_MIX_RE.exec(text)
  if (matched === null) return { base: text, alpha: FULL_ALPHA }
  const base = (matched[1] ?? '').trim()
  const parsed = Number(matched[2])
  const alpha = Number.isFinite(parsed)
    ? clamp(Math.round(parsed), 0, FULL_ALPHA)
    : FULL_ALPHA
  return { base, alpha }
}

/**
 * 把基色与 0..100 不透明度拼成标准颜色串：100% 或空/透明直接返回基色，
 * 其余包一层 `color-mix(in srgb, <base> <pct>%, transparent)`。
 * @param base 基色（CSS 颜色或 `var(--...)`）
 * @param alpha 不透明度百分比（0..100）
 */
export function formatColorMix(base: string, alpha: number): string {
  const clean = base.trim()
  const pct = clamp(Math.round(alpha), 0, FULL_ALPHA)
  if (clean === '' || clean === 'transparent' || pct >= FULL_ALPHA) {
    return clean
  }
  return mixTransparent(clean, pct)
}

/**
 * 当前基色是否适合叠加透明度滑杆（空串、transparent 与 none 无意义）。
 * @param base 拆解出的基色
 */
export function canAdjustColorAlpha(base: string): boolean {
  const clean = base.trim().toLowerCase()
  return clean !== '' && clean !== 'transparent' && clean !== 'none'
}
