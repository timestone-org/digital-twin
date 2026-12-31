/** @fileoverview 2D 孪生图图元盒属性、布局、摆位、动效与内容来源的归一化处理。 */
import {
  TWIN_2D_ALIGNS,
  TWIN_2D_ANCHORS,
  TWIN_2D_ANIM_KINDS,
  TWIN_2D_BORDER_STYLES,
  TWIN_2D_FLOWS,
  TWIN_2D_ICO_SRC_KINDS,
  TWIN_2D_JUSTIFIES,
  TWIN_2D_PLACEMENT_KINDS,
  TWIN_2D_SPRITE_IDS,
  TWIN_2D_TRANSITION_PROPS,
  TWIN_2D_TXT_SRC_KINDS,
} from './kinds'
import {
  colorOr,
  normalizePaint,
  normalizeStrokes,
  unitOr,
} from './normalizePaint'
import { normalizeShape } from './normalizeShape'
import {
  boolOr,
  finiteOr,
  isRecord,
  isTwin2dLen,
  lenOr,
  oneOf,
  posDim,
  toArray,
  toFiniteNumber,
  trimmedString,
} from './sanitize'
import type {
  Twin2dPlacementKind,
  Twin2dSpriteId,
  Twin2dTransitionProp,
} from './kinds'
import type {
  Twin2dAnim,
  Twin2dBorder,
  Twin2dDrawPart,
  Twin2dIcoSrc,
  Twin2dInset,
  Twin2dLayout,
  Twin2dLen,
  Twin2dPad,
  Twin2dPlacement,
  Twin2dRadius,
  Twin2dSize,
  Twin2dTextOutline,
  Twin2dTransition,
  Twin2dTxtSrc,
} from './typesPrim'
import type { FontValue } from '@dt/contracts'

const ZERO_OFFSET = '0' // 绝对定位默认位移值
const OUTLINE_WIDTH = 1 // 描边字默认线宽
const TRANSITION_MS = 180 // 属性过渡默认时长
const TRANSITION_EASING = 'ease' // 属性过渡默认缓动函数
const ANIM_MS = 1000 // 循环动画默认周期
const DRAW_VIEWBOX = 48 // 手绘图标默认视口边长

// 默认四向零值元组
const ZERO_QUAD = Object.freeze([0, 0, 0, 0] as const)
// 默认自适应尺寸
const AUTO_SIZE: Twin2dSize = Object.freeze({ w: 'auto', h: 'auto' })
// 默认流式摆位
const FLOW_PLACEMENT: Twin2dPlacement = Object.freeze({ kind: 'flow' })
// 默认空图标来源
const NO_ICO: Twin2dIcoSrc = Object.freeze({ kind: 'none' })
// 默认空字面文本来源
const EMPTY_TEXT: Twin2dTxtSrc = Object.freeze({ kind: 'lit', text: '' })
// 默认空字体配置
const EMPTY_FONT: FontValue = Object.freeze({})

/**
 * 解析可选长度值，无效时返回 null。
 * @param value 原始长度值
 */
export function optionalLen(value: unknown): Twin2dLen | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const text = trimmedString(value)
  if (isTwin2dLen(text)) return text
  return toFiniteNumber(text)
}

/**
 * 归一化四元非负数值数组，长度不符合时回落到默认值。
 * @param raw 原始数组
 * @param fallback 默认四元组
 */
function nonNegQuad(raw: unknown, fallback: Twin2dPad): Twin2dPad {
  const items = toArray(raw)
  if (items.length !== 4) return fallback
  return [
    Math.max(0, finiteOr(items[0], fallback[0])),
    Math.max(0, finiteOr(items[1], fallback[1])),
    Math.max(0, finiteOr(items[2], fallback[2])),
    Math.max(0, finiteOr(items[3], fallback[3])),
  ]
}

/**
 * 归一化四向内边距配置。
 * @param raw 原始内边距
 */
export function normalizePad(raw: unknown): Twin2dPad {
  return nonNegQuad(raw, ZERO_QUAD)
}

/**
 * 归一化图元盒宽高配置。
 * @param raw 原始尺寸对象
 */
export function normalizeSize(raw: unknown): Twin2dSize {
  if (!isRecord(raw)) return AUTO_SIZE
  return { w: lenOr(raw['w'], 'auto'), h: lenOr(raw['h'], 'auto') }
}

/**
 * 归一化填充摆位的四向内缩配置。
 * @param raw 原始内缩数组
 */
function normalizeInset(raw: unknown): Twin2dInset {
  const items = toArray(raw)
  return [
    lenOr(items[0], 0),
    lenOr(items[1], 0),
    lenOr(items[2], 0),
    lenOr(items[3], 0),
  ]
}

/**
 * 归一化圆角配置，支持统一半径、胶囊形或四角独立设置。
 * @param raw 原始圆角值
 */
export function normalizeRadius(raw: unknown): Twin2dRadius {
  if (raw === 'pill') return 'pill'
  const items = toArray(raw)
  if (items.length === 4) return nonNegQuad(items, ZERO_QUAD)
  return Math.max(0, finiteOr(raw, 0))
}

/**
 * 解析字重值，支持数字与非空关键字。
 * @param value 原始字重值
 */
function fontWeight(value: unknown): number | string | null {
  if (typeof value === 'string') {
    const text = value.trim()
    return text === '' ? null : text
  }
  return toFiniteNumber(value)
}

/**
 * 归一化字体配置，省略无效或缺失的字段。
 * @param raw 原始字体对象
 */
export function normalizeFont(raw: unknown): FontValue {
  if (!isRecord(raw)) return EMPTY_FONT
  const family = trimmedString(raw['family'])
  const size = toFiniteNumber(raw['size'])
  const weight = fontWeight(raw['weight'])
  const letterSpacing = toFiniteNumber(raw['letterSpacing'])
  const color = trimmedString(raw['color'])
  return {
    ...(family === '' ? {} : { family }),
    ...(size === null || size <= 0 ? {} : { size }),
    ...(weight === null ? {} : { weight }),
    ...(letterSpacing === null ? {} : { letterSpacing }),
    ...(color === '' ? {} : { color }),
  }
}

/**
 * 归一化盒图元布局配置。
 * @param raw 原始布局对象
 */
export function normalizeLayout(raw: unknown): Twin2dLayout {
  const rec = isRecord(raw) ? raw : {}
  return {
    flow: oneOf(rec['flow'], TWIN_2D_FLOWS, 'row'),
    gap: Math.max(0, finiteOr(rec['gap'], 0)),
    align: oneOf(rec['align'], TWIN_2D_ALIGNS, 'start'),
    justify: oneOf(rec['justify'], TWIN_2D_JUSTIFIES, 'start'),
    wrap: boolOr(rec['wrap'], false),
    pad: normalizePad(rec['pad']),
  }
}

/**
 * 归一化图元边框样式与四边可见性配置。
 * @param raw 原始边框对象
 */
export function normalizeBorder(raw: unknown): Twin2dBorder {
  const rec = isRecord(raw) ? raw : {}
  const sides = isRecord(rec['sides']) ? rec['sides'] : {}
  return {
    width: Math.max(0, finiteOr(rec['width'], 0)),
    style: oneOf(rec['style'], TWIN_2D_BORDER_STYLES, 'solid'),
    color: colorOr(rec['color']),
    sides: {
      top: boolOr(sides['top'], true),
      right: boolOr(sides['right'], true),
      bottom: boolOr(sides['bottom'], true),
      left: boolOr(sides['left'], true),
    },
  }
}

/**
 * 归一化绝对定位摆位配置。
 * @param raw 原始摆位记录
 */
function absPlacement(raw: Record<string, unknown>): Twin2dPlacement {
  const tx = trimmedString(raw['tx'])
  const ty = trimmedString(raw['ty'])
  return {
    kind: 'abs',
    left: optionalLen(raw['left']),
    right: optionalLen(raw['right']),
    top: optionalLen(raw['top']),
    bottom: optionalLen(raw['bottom']),
    tx: tx === '' ? ZERO_OFFSET : tx,
    ty: ty === '' ? ZERO_OFFSET : ty,
  }
}

/**
 * 归一化图元摆位配置，无效时回落到流式摆位。
 * @param raw 原始摆位对象
 */
export function normalizePlacement(raw: unknown): Twin2dPlacement {
  if (!isRecord(raw)) return FLOW_PLACEMENT
  switch (
    oneOf<Twin2dPlacementKind | ''>(raw['kind'], TWIN_2D_PLACEMENT_KINDS, '')
  ) {
    case 'fill':
      return { kind: 'fill', inset: normalizeInset(raw['inset']) }
    case 'abs':
      return absPlacement(raw)
    case 'anchor':
      return {
        kind: 'anchor',
        anchor: oneOf(raw['anchor'], TWIN_2D_ANCHORS, 'c'),
        dx: finiteOr(raw['dx'], 0),
        dy: finiteOr(raw['dy'], 0),
      }
    case 'perim':
      return {
        kind: 'perim',
        t: unitOr(raw['t'], 0),
        gap: finiteOr(raw['gap'], 0),
        dx: finiteOr(raw['dx'], 0),
        dy: finiteOr(raw['dy'], 0),
      }
    default:
      return FLOW_PLACEMENT
  }
}

/**
 * 归一化循环动画配置，非对象时返回 null。
 * @param raw 原始动画对象
 */
export function normalizeAnim(raw: unknown): Twin2dAnim | null {
  if (!isRecord(raw)) return null
  return {
    kind: oneOf(raw['kind'], TWIN_2D_ANIM_KINDS, 'none'),
    durationMs: posDim(raw['durationMs'], ANIM_MS),
  }
}

/**
 * 归一化属性过渡配置，无有效过渡属性时返回 null。
 * @param raw 原始过渡对象
 */
export function normalizeTransition(raw: unknown): Twin2dTransition | null {
  if (!isRecord(raw)) return null
  const props: Twin2dTransitionProp[] = []
  for (const item of toArray(raw['props'])) {
    const prop = oneOf<Twin2dTransitionProp | ''>(
      item,
      TWIN_2D_TRANSITION_PROPS,
      '',
    )
    if (prop === '' || props.includes(prop)) continue
    props.push(prop)
  }
  if (props.length === 0) return null
  const easing = trimmedString(raw['easing'])
  return {
    props,
    durationMs: posDim(raw['durationMs'], TRANSITION_MS),
    easing: easing === '' ? TRANSITION_EASING : easing,
  }
}

/**
 * 归一化文本描边配置，非对象时返回 null。
 * @param raw 原始描边对象
 */
export function normalizeOutline(raw: unknown): Twin2dTextOutline | null {
  if (!isRecord(raw)) return null
  return {
    width: posDim(raw['width'], OUTLINE_WIDTH),
    color: colorOr(raw['color']),
  }
}

/**
 * 归一化手绘图标的绘制片段列表，跳过无效几何项。
 * @param raw 原始绘制片段数组
 */
export function normalizeDrawParts(raw: unknown): Twin2dDrawPart[] {
  const parts: Twin2dDrawPart[] = []
  for (const item of toArray(raw)) {
    if (!isRecord(item)) continue
    const shape = normalizeShape(item['shape'])
    if (shape === null) continue
    parts.push({
      shape,
      fill: normalizePaint(item['fill']),
      strokes: normalizeStrokes(item['strokes']),
    })
  }
  return parts
}

/**
 * 归一化内置图标集来源配置，标识不在白名单内时回落为空来源。
 * @param raw 原始图标来源记录
 */
function spriteIcoSrc(raw: Record<string, unknown>): Twin2dIcoSrc {
  const id = oneOf<Twin2dSpriteId | ''>(raw['id'], TWIN_2D_SPRITE_IDS, '')
  return id === '' ? NO_ICO : { kind: 'sprite', id }
}

/**
 * 归一化手绘图标来源配置，无有效绘制片段时回落为空来源。
 * @param raw 原始图标来源记录
 */
function drawIcoSrc(raw: Record<string, unknown>): Twin2dIcoSrc {
  const parts = normalizeDrawParts(raw['parts'])
  if (parts.length === 0) return NO_ICO
  const box = toArray(raw['viewBox'])
  return {
    kind: 'draw',
    viewBox: [posDim(box[0], DRAW_VIEWBOX), posDim(box[1], DRAW_VIEWBOX)],
    parts,
  }
}

/**
 * 归一化图标来源配置，无效时回落为空来源。
 * @param raw 原始图标来源对象
 */
export function normalizeIcoSrc(raw: unknown): Twin2dIcoSrc {
  if (!isRecord(raw)) return NO_ICO
  switch (oneOf(raw['kind'], TWIN_2D_ICO_SRC_KINDS, 'none')) {
    case 'name': {
      const name = trimmedString(raw['name'])
      return name === '' ? NO_ICO : { kind: 'name', name }
    }
    case 'sprite':
      return spriteIcoSrc(raw)
    case 'asset': {
      const ref = trimmedString(raw['ref'])
      return ref === '' ? NO_ICO : { kind: 'asset', ref }
    }
    case 'draw':
      return drawIcoSrc(raw)
    default:
      return NO_ICO
  }
}

/**
 * 提取字面量文本并保留首尾空白，非字符串返回空串。
 * @param value 原始文本值
 */
function literalText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 归一化文本来源配置，无效时回落为空字面量。
 * @param raw 原始文本来源对象
 */
export function normalizeTxtSrc(raw: unknown): Twin2dTxtSrc {
  if (!isRecord(raw)) return EMPTY_TEXT
  switch (oneOf(raw['kind'], TWIN_2D_TXT_SRC_KINDS, 'lit')) {
    case 'slot': {
      const slot = trimmedString(raw['slot'])
      return slot === '' ? EMPTY_TEXT : { kind: 'slot', slot }
    }
    case 'label':
      return { kind: 'label' }
    case 'id':
      return { kind: 'id' }
    case 'badge':
      return { kind: 'badge' }
    default:
      return { kind: 'lit', text: literalText(raw['text']) }
  }
}

/**
 * 归一化行高倍数，非正数或无效值时返回 null。
 * @param value 原始行高值
 */
export function normalizeLineHeight(value: unknown): number | null {
  const parsed = toFiniteNumber(value)
  return parsed === null || parsed <= 0 ? null : parsed
}
