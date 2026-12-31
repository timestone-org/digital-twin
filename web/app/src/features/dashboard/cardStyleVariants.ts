/** @fileoverview 卡片外观预设风格的取值表、重置补丁与当前风格匹配逻辑。 */
import type { CardChrome, ChromeKey } from '@dt/contracts'

import { chromeEntries } from './cardStyleFields'

// 极简描边卡片外观预设
export const MINIMAL_OUTLINE_STYLE: Readonly<CardChrome> = Object.freeze({
  border: 'color-mix(in srgb, var(--accent-primary) 8%, transparent)',
  borderHover: 'color-mix(in srgb, var(--accent-primary) 40%, transparent)',
  radius: 4,
  corners: false,
  borderStyle: 'breathe',
  borderPulseDuration: 6,
  titleAlign: 'bottom',
  titlePadding: [10, 12, 8],
  titleGap: 10,
  titleFontSize: 16,
  titleFontWeight: '400',
  titleLetterSpacing: 0,
  titleBarWidth: 3,
  titleBarFull: true,
  titleBarRadius: 0,
  titleBarGlow: 0,
  titlePulse: true,
  titlePulseDuration: 3,
  titleRule: 'hatch',
  titleRuleOpacity: 0.3,
})

// 柔光玻璃卡片外观预设
export const GLASS_STYLE: Readonly<CardChrome> = Object.freeze({
  borderStyle: 'glass',
  corners: false,
  radius: 16,
  border: 'var(--border-default)',
  borderHover: 'var(--border-hover)',
  borderPulse: false,
  titlePadding: [0, 0, 8],
  titleGap: 1,
  titleBarWidth: 0,
  titleBarGlow: 0,
  titleFontSize: 16,
  titleFontWeight: '600',
  titleLetterSpacing: 0.5,
  titlePulse: false,
  titleRule: 'none',
  hoverGlow: false,
})

// 预设风格涉及的全部外观键列表
export const CARD_STYLE_KEYS = chromeEntries({
  ...MINIMAL_OUTLINE_STYLE,
  ...GLASS_STYLE,
}).map(([key]) => key)

/** 生成清空全部预设风格键的恢复默认补丁。 */
export function resetStylePatch(): CardChrome {
  return Object.fromEntries(CARD_STYLE_KEYS.map((key) => [key, undefined]))
}

/** 卡片外观风格预设项定义。 */
export interface CardStyleVariant {
  id: string
  label: string
  hint: string
  patch: () => CardChrome
}

export const CUSTOM_STYLE_ID = 'custom' // 自定义外观状态标识

// 可选卡片外观风格预设列表
export const CARD_STYLE_VARIANTS: readonly CardStyleVariant[] = [
  {
    id: 'default',
    label: '平台默认',
    hint: '8px 圆角 · L 形角标 · 13px/600 标题 · 无动效',
    patch: resetStylePatch,
  },
  {
    id: 'minimal',
    label: '极简描边',
    hint: '4px 圆角 · 淡描边呼吸 · 无角标 · 底对齐标题 + 贯穿竖条 + 斜纹装饰带',
    patch: () => ({ ...resetStylePatch(), ...MINIMAL_OUTLINE_STYLE }),
  },
  {
    id: 'glass',
    label: '柔光玻璃',
    hint: '16px 圆角 · 14px 留白 · 顶部内高光 · 悬停轻浮',
    patch: () => ({ ...resetStylePatch(), ...GLASS_STYLE }),
  },
]

// 预设标识到外观取值表的映射
const STYLE_VALUES: Record<string, Readonly<CardChrome>> = {
  minimal: MINIMAL_OUTLINE_STYLE,
  glass: GLASS_STYLE,
}

/**
 * 比较两个外观字段值是否相等（支持数组逐项比较）。
 * @param left 左侧取值
 * @param right 右侧取值
 */
function sameValue(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((cell, index) => cell === right[index])
    )
  }
  return left === right
}

/**
 * 匹配当前外观配置对应的风格预设标识，未命中预设时返回自定义标识。
 * @param chrome 当前外观配置
 */
export function matchCardStyle(chrome: CardChrome): string {
  /**
   * 判断指定外观键是否已配置有效值。
   * @param key 外观键名
   */
  const isSet = (key: ChromeKey): boolean => {
    const value = chrome[key]
    return value !== undefined && value !== null && value !== ''
  }
  if (!CARD_STYLE_KEYS.some(isSet)) return 'default'
  for (const [id, values] of Object.entries(STYLE_VALUES)) {
    const hit = CARD_STYLE_KEYS.every((key) =>
      sameValue(chrome[key], values[key]),
    )
    if (hit) return id
  }
  return CUSTOM_STYLE_ID
}
