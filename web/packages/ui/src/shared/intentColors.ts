/** @fileoverview 各操作意图的填充、染色与前景令牌。 */
import type { DtIntent } from '@dt/contracts'

/** 单个操作意图对应的颜色令牌集合。 */
interface IntentColors {
  fill: string
  tintRgb: string
  foreground: string
  onFill: string
}

// 各操作意图对应的颜色令牌映射
export const INTENT_COLORS: Readonly<Record<DtIntent, IntentColors>> = {
  primary: {
    fill: 'var(--accent-primary)',
    tintRgb: 'var(--accent-primary-rgb)',
    foreground: 'var(--accent-on-surface)',
    onFill: 'var(--text-on-emphasis)',
  },
  success: {
    fill: 'var(--state-success)',
    tintRgb: 'var(--state-success-rgb)',
    foreground: 'var(--state-success-on-surface)',
    onFill: 'var(--text-on-emphasis)',
  },
  warning: {
    fill: 'var(--state-warning)',
    tintRgb: 'var(--state-warning-rgb)',
    foreground: 'var(--state-warning-on-surface)',
    onFill: 'var(--text-inverse)',
  },
  danger: {
    fill: 'var(--state-danger)',
    tintRgb: 'var(--state-danger-rgb)',
    foreground: 'var(--state-danger-on-surface)',
    onFill: 'var(--text-on-emphasis)',
  },
  info: {
    fill: 'var(--state-info)',
    tintRgb: 'var(--state-info-rgb)',
    foreground: 'var(--state-info-on-surface)',
    onFill: 'var(--text-on-emphasis)',
  },
  neutral: {
    fill: 'var(--text-secondary)',
    tintRgb: 'var(--neutral-fg-rgb)',
    foreground: 'var(--text-primary)',
    onFill: 'var(--surface-base)',
  },
}
