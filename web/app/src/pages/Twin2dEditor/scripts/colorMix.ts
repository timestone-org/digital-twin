/** @fileoverview 2D 节点样式取色器的语义动态色表及透明度颜色表达式解析与格式化函数。 */
import { TWIN_2D_NODE_VARS, clamp, mixTransparent } from '@dt/twin2d'

/** 语义动态色快捷项。 */
export interface Twin2dSemanticColor {
  /** 测试钩子短键。 */
  key: string
  /** 写进文档的 CSS 值。 */
  value: string
  /** 界面展示名。 */
  label: string
  /** 面板色点预览值。 */
  swatch: string
}

/** 拆解后的基色与不透明度（0..100）。 */
export interface Twin2dColorMixParts {
  base: string
  alpha: number
}

// 2D 节点样式高频语义动态色表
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

// 透明混色表达式匹配正则
const COLOR_MIX_RE =
  /^color-mix\(\s*in\s+srgb\s*,\s*(.+?)\s+(\d+(?:\.\d+)?)%\s*,\s*transparent\s*\)$/i

const FULL_ALPHA = 100 // 完全不透明百分比

/**
 * 将颜色字符串拆解为基色与不透明度百分比。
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
 * 将基色与不透明度百分比格式化为颜色字符串。
 * @param base 基色值
 * @param alpha 不透明度百分比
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
 * 判断基色是否支持叠加透明度调整。
 * @param base 拆解出的基色
 */
export function canAdjustColorAlpha(base: string): boolean {
  const clean = base.trim().toLowerCase()
  return clean !== '' && clean !== 'transparent' && clean !== 'none'
}
