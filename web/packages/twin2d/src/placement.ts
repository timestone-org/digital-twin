/** @fileoverview 将图元摆位配置转换为内联定位样式。 */
import { sanitizeCssValue } from './cssValue'
import { perimeterPoint } from './geometry'
import type { Twin2dAnchor9 } from './kinds'
import { posDim } from './sanitize'
import type { Twin2dInset, Twin2dLen, Twin2dPlacement } from './typesPrim'

/** 摆位配置中的周长定位档位。 */
export type Twin2dPerimAt = Extract<Twin2dPlacement, { kind: 'perim' }>

/** 摆位配置中的绝对定位档位。 */
type Twin2dAbsAt = Extract<Twin2dPlacement, { kind: 'abs' }>

const ABSOLUTE = 'absolute' // 绝对定位取值
const HALF_SELF = 50 // 自身尺寸半幅百分比
const PERCENT = 100 // 比例转百分数系数
const ZERO_OFFSET = '0' // 默认零位移取值
const MIN_BOX = 1 // 盒尺寸下限保护值

/** 锚点定位的贴边位置与百分比偏移规则。 */
interface AnchorSpec {
  left: string | null
  right: string | null
  top: string | null
  bottom: string | null
  tx: string
  ty: string
}

// 九档锚点的贴边位置与外推百分比映射表
const ANCHOR_TABLE: Record<Twin2dAnchor9, AnchorSpec> = {
  t: {
    left: '50%',
    right: null,
    top: '0',
    bottom: null,
    tx: '-50%',
    ty: '-115%',
  },
  b: {
    left: '50%',
    right: null,
    top: null,
    bottom: '0',
    tx: '-50%',
    ty: '115%',
  },
  l: {
    left: '0',
    right: null,
    top: '50%',
    bottom: null,
    tx: '-110%',
    ty: '-50%',
  },
  r: {
    left: null,
    right: '0',
    top: '50%',
    bottom: null,
    tx: '110%',
    ty: '-50%',
  },
  tl: {
    left: '0',
    right: null,
    top: '0',
    bottom: null,
    tx: '-20%',
    ty: '-115%',
  },
  tr: {
    left: null,
    right: '0',
    top: '0',
    bottom: null,
    tx: '20%',
    ty: '-115%',
  },
  bl: {
    left: '0',
    right: null,
    top: null,
    bottom: '0',
    tx: '-20%',
    ty: '115%',
  },
  br: { left: null, right: '0', top: null, bottom: '0', tx: '20%', ty: '115%' },
  c: {
    left: '50%',
    right: null,
    top: '50%',
    bottom: null,
    tx: '-50%',
    ty: '-50%',
  },
}

/**
 * 将长度配置转换为 CSS 长度取值。
 * @param len 长度值
 */
export function lenToCss(len: Twin2dLen): string {
  return typeof len === 'number' ? `${len}px` : len
}

/**
 * 合成单轴百分比与像素偏移量表达式。
 * @param pct 百分比偏移
 * @param px 像素微调偏移
 */
function offsetCss(pct: string, px: number): string {
  return `calc(${pct} + ${px}px)`
}

/**
 * 将两轴偏移表达式拼装为平移变换取值。
 * @param x 横轴偏移表达式
 * @param y 纵轴偏移表达式
 */
function translateCss(x: string, y: string): string {
  return `translate(${x}, ${y})`
}

/**
 * 将九档锚点定位转换为内联定位样式。
 * @param anchor 锚点档位
 * @param dx 横向像素微调
 * @param dy 纵向像素微调
 */
export function anchor9Css(
  anchor: Twin2dAnchor9,
  dx: number,
  dy: number,
): Record<string, string> {
  const spec = ANCHOR_TABLE[anchor]
  const style: Record<string, string> = { position: ABSOLUTE }
  if (spec.left !== null) style.left = spec.left
  if (spec.right !== null) style.right = spec.right
  if (spec.top !== null) style.top = spec.top
  if (spec.bottom !== null) style.bottom = spec.bottom
  style.transform = translateCss(offsetCss(spec.tx, dx), offsetCss(spec.ty, dy))
  return style
}

/**
 * 将周长定位配置转换为内联定位样式。
 * @param at 周长定位配置
 * @param boxW 父级盒宽
 * @param boxH 父级盒高
 */
export function perimCss(
  at: Twin2dPerimAt,
  boxW: number,
  boxH: number,
): Record<string, string> {
  const w = posDim(boxW, MIN_BOX)
  const h = posDim(boxH, MIN_BOX)
  const { point, normal } = perimeterPoint({ x: w / 2, y: h / 2, w, h }, at.t)
  const tx = `${-HALF_SELF + normal.x * HALF_SELF}%`
  const ty = `${-HALF_SELF + normal.y * HALF_SELF}%`
  return {
    position: ABSOLUTE,
    left: `${(point.x / w) * PERCENT}%`,
    top: `${(point.y / h) * PERCENT}%`,
    transform: translateCss(
      offsetCss(tx, normal.x * at.gap + at.dx),
      offsetCss(ty, normal.y * at.gap + at.dy),
    ),
  }
}

/**
 * 将铺满定位边距转换为绝对定位样式。
 * @param inset 四向边距配置
 */
function fillCss(inset: Twin2dInset): Record<string, string> {
  return { position: ABSOLUTE, inset: inset.map(lenToCss).join(' ') }
}

/**
 * 将绝对定位配置转换为内联定位样式。
 * @param at 绝对定位配置
 */
function absCss(at: Twin2dAbsAt): Record<string, string> {
  const style: Record<string, string> = { position: ABSOLUTE }
  if (at.left !== null) style.left = lenToCss(at.left)
  if (at.right !== null) style.right = lenToCss(at.right)
  if (at.top !== null) style.top = lenToCss(at.top)
  if (at.bottom !== null) style.bottom = lenToCss(at.bottom)
  style.transform = translateCss(
    sanitizeCssValue(at.tx, ZERO_OFFSET),
    sanitizeCssValue(at.ty, ZERO_OFFSET),
  )
  return style
}

/**
 * 根据摆位配置生成对应的内联定位样式。
 * @param at 摆位配置
 * @param boxW 父级盒宽
 * @param boxH 父级盒高
 */
export function placementCss(
  at: Twin2dPlacement,
  boxW: number,
  boxH: number,
): Record<string, string> {
  switch (at.kind) {
    case 'flow':
      return {}
    case 'fill':
      return fillCss(at.inset)
    case 'abs':
      return absCss(at)
    case 'anchor':
      return anchor9Css(at.anchor, at.dx, at.dy)
    case 'perim':
      return perimCss(at, boxW, boxH)
  }
}
