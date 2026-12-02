/** @fileoverview 页头轮廓与装饰的选项，供配置表单与渲染器共用。 */
import type { ConfigOption } from '@dt/contracts'

/** 经典翼台预设随配置保存的内置装饰底图。 */
export const PODIUM_BACKGROUND =
  'var(--fx-decor-topbg) center bottom / 100% 100% no-repeat'

const SHAPED_HEADERS = [
  { value: 'terrace', label: '悬浮中庭' },
  { value: 'folio', label: '侧章叠页' },
  { value: 'horizon', label: '弧光天际' },
] as const satisfies readonly ConfigOption[]

export const MODERN_HEADER_VALUES = SHAPED_HEADERS.map((item) => item.value)

/** 此轮廓使用独立的双色表面。 */
export function isModernHeaderVariant(value: string): boolean {
  return MODERN_HEADER_VALUES.some((id) => id === value)
}

export const HEADER_VARIANTS = [
  ...SHAPED_HEADERS,
  { value: 'default', label: '经典斜纹' },
  { value: 'winged', label: '翼形' },
  { value: 'glass', label: '玻璃（点阵）' },
  { value: 'minimal', label: '极简' },
  { value: 'ribbon', label: '飘带（人字纹）' },
  { value: 'plain', label: '素净（无花纹）' },
  // 翼台：整宽横带 + 中央下凸梯形舞台 + 两侧三点翼片，纯 CSS 画，不依赖位图
  { value: 'podium', label: '翼台' },
] as const satisfies readonly ConfigOption[]

export type HeaderVariant = (typeof HEADER_VARIANTS)[number]['value']

/** 标题两侧的对称装饰。 */
export const HEADER_DECOS = [
  { value: 'none', label: '无' },
  { value: 'bars', label: '横线' },
  { value: 'slash', label: '斜切条' },
  { value: 'chevron', label: '箭头' },
  { value: 'diamond', label: '菱标' },
  { value: 'dashed', label: '分段线' },
] as const satisfies readonly ConfigOption[]

export type HeaderDeco = (typeof HEADER_DECOS)[number]['value']

const VARIANT_VALUES = HEADER_VARIANTS.map((item) => item.value)
const DECO_VALUES = HEADER_DECOS.map((item) => item.value)

/** 白名单外的脏值回落默认档。 */
export function normalizeVariant(value: string): HeaderVariant {
  const found = VARIANT_VALUES.find((item) => item === value)
  return found ?? 'default'
}

/** 白名单外的脏值回落默认档。 */
export function normalizeDeco(value: string): HeaderDeco {
  const found = DECO_VALUES.find((item) => item === value)
  return found ?? 'bars'
}
