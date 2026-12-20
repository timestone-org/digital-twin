/** @fileoverview 能量流种类的显示名称、主题令牌与默认配色映射。 */

export const FLOW_COLOR_FALLBACK = '#00cefc' // 未识别能源种类的默认颜色

// 各能源种类的默认配色映射
export const FLOW_KIND_COLORS: Readonly<Record<string, string>> = {
  water: '#4cc9ff',
  steam: '#dde5f2',
  electricity: '#ffd166',
  power: '#ffd166',
  gas: '#f78c6b',
  oil: '#c9a227',
  heat: '#ff6b6b',
  cold: '#8ecae6',
  air: '#8fe3a5',
}

// 可选能源种类与中文名称列表
export const FLOW_KIND_OPTIONS = [
  { kind: 'water', label: '水' },
  { kind: 'steam', label: '蒸汽' },
  { kind: 'electricity', label: '电' },
  { kind: 'gas', label: '燃气' },
  { kind: 'oil', label: '油' },
  { kind: 'heat', label: '热' },
  { kind: 'cold', label: '冷' },
  { kind: 'air', label: '空气' },
] as const

// 能源种类码到中文名称的映射表
const FLOW_KIND_LABELS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    FLOW_KIND_OPTIONS.map((option) => [option.kind, option.label]),
  ),
  power: '电',
}

/**
 * 获取能源种类对应的中文名称，未识别时原样返回。
 * @param kind 能源种类标识
 */
export function flowKindLabel(kind: string): string {
  const trimmed = kind.trim()
  return FLOW_KIND_LABELS[trimmed.toLowerCase()] ?? trimmed
}

const KIND_TOKEN_RE = /^[a-z0-9-]+$/ // 合法主题令牌字符格式

/**
 * 将能源种类转换为主题变量名，非法字符返回 null。
 * @param kind 能源种类标识
 */
export function flowKindToken(kind: string): string | null {
  const key = kind.trim().toLowerCase()
  return KIND_TOKEN_RE.test(key) ? `--flow-${key}` : null
}

/**
 * 获取能源种类的默认配色，未识别时返回缺省色。
 * @param kind 能源种类标识
 */
export function flowKindColor(kind: string): string {
  return FLOW_KIND_COLORS[kind.trim().toLowerCase()] ?? FLOW_COLOR_FALLBACK
}
