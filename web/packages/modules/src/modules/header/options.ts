/** @fileoverview 页头轮廓与装饰的选项，供配置表单与渲染器共用。 */
import type { ConfigOption } from '@dt/contracts'

// 经典翼台预设的内置装饰底图
export const PODIUM_BACKGROUND =
  'var(--fx-decor-topbg) center bottom / 100% 100% no-repeat'

// 独立双色表面的页头轮廓选项
const SHAPED_HEADERS = [
  { value: 'terrace', label: '悬浮中庭' },
  { value: 'folio', label: '侧章叠页' },
  { value: 'horizon', label: '弧光天际' },
] as const satisfies readonly ConfigOption[]

export const MODERN_HEADER_VALUES = SHAPED_HEADERS.map((item) => item.value) // 独立双色轮廓取值列表

/**
 * 判断轮廓是否使用独立的双色表面。
 * @param value 页头轮廓取值
 */
export function isModernHeaderVariant(value: string): boolean {
  return MODERN_HEADER_VALUES.some((id) => id === value)
}

// 页头轮廓选项列表
export const HEADER_VARIANTS = [
  ...SHAPED_HEADERS,
  { value: 'default', label: '经典斜纹' },
  { value: 'winged', label: '翼形' },
  { value: 'glass', label: '玻璃（点阵）' },
  { value: 'minimal', label: '极简' },
  { value: 'ribbon', label: '飘带（人字纹）' },
  { value: 'plain', label: '素净（无花纹）' },
  { value: 'podium', label: '翼台' },
] as const satisfies readonly ConfigOption[]

/** 页头轮廓取值类型。 */
export type HeaderVariant = (typeof HEADER_VARIANTS)[number]['value']

// 标题两侧对称装饰选项列表
export const HEADER_DECOS = [
  { value: 'none', label: '无' },
  { value: 'bars', label: '横线' },
  { value: 'slash', label: '斜切条' },
  { value: 'chevron', label: '箭头' },
  { value: 'diamond', label: '菱标' },
  { value: 'dashed', label: '分段线' },
] as const satisfies readonly ConfigOption[]

/** 页头两侧装饰取值类型。 */
export type HeaderDeco = (typeof HEADER_DECOS)[number]['value']

const VARIANT_VALUES = HEADER_VARIANTS.map((item) => item.value) // 合法页头轮廓白名单
const DECO_VALUES = HEADER_DECOS.map((item) => item.value) // 合法两侧装饰白名单

/**
 * 将页头轮廓归一化为合法取值，无效值回落为默认轮廓。
 * @param value 原始轮廓取值
 */
export function normalizeVariant(value: string): HeaderVariant {
  const found = VARIANT_VALUES.find((item) => item === value)
  return found ?? 'default'
}

/**
 * 将两侧装饰归一化为合法取值，无效值回落为默认装饰。
 * @param value 原始装饰取值
 */
export function normalizeDeco(value: string): HeaderDeco {
  const found = DECO_VALUES.find((item) => item === value)
  return found ?? 'bars'
}
