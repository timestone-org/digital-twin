/** @fileoverview 部件实时状态色到 CSS 颜色字符串的转换工具。 */
import { partTintColor } from '@dt/twin-config'
import type { TwinPart, TwinPartValues } from '@dt/twin-config'

/**
 * 将颜色规格转换为可用于样式属性的字符串。
 * @param spec 颜色字面量或 CSS 变量名
 */
function cssColor(spec: string): string {
  return spec.startsWith('--') ? `var(${spec})` : spec
}

/**
 * 计算部件当前的 CSS 状态颜色；未配置染色或无有效读数时返回空串。
 * @param part 归一化后的部件配置
 * @param values 按部件 ID 索引的实时状态值
 */
export function partToneCss(part: TwinPart, values: TwinPartValues): string {
  if (part.tint === null) return ''
  const entry = values[part.id]
  const usable =
    entry === undefined ||
    entry.state === 'pending' ||
    entry.state === 'error' ||
    entry.isStale === true
      ? undefined
      : entry.value
  const color = partTintColor(part.tint, usable)
  if (color.kind === 'none') return ''
  if (color.kind === 'solid') return cssColor(color.spec)
  const percent = Math.round(color.t * 100)
  return `color-mix(in srgb, ${cssColor(color.to)} ${percent}%, ${cssColor(color.from)})`
}
