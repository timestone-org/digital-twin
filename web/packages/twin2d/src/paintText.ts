/** @fileoverview 处理文本与图标图元的绘制样式、槽位状态呈现及内容解析。 */
import { twin2dIconUrl } from './assets'
import { sanitizeCssValue } from './cssValue'
import { NO_DATA, formatSlotValue } from './format'
import { TWIN_2D_FIXED_COLOR_SPRITES } from './kinds'
import {
  TWIN_2D_ANIM_CLASSES,
  TWIN_2D_ANIM_DURATION_VAR,
  paintBase,
} from './paintCommon'
import type { Twin2dSlotFormat } from './format'
import type { Twin2dFixedColorSprite, Twin2dSpriteId } from './kinds'
import type { Twin2dPaintCtx, Twin2dPaintOut } from './paintCommon'
import type { Twin2dNode } from './types'
import type {
  Twin2dDrawPart,
  Twin2dIcoPrim,
  Twin2dIcoSrc,
  Twin2dShadow,
  Twin2dTextOutline,
  Twin2dTxtPrim,
  Twin2dTxtSrc,
} from './typesPrim'
import type { FontValue } from '@dt/contracts'

const DIGIT_FAMILY_TOKEN = '--font-digit' // 数字读数字体族令牌名
const DIGIT_CLASS = 't2-digit' // 等宽数字样式类名
const CURRENT_COLOR = 'currentColor' // 继承当前文字颜色取值
const PAINT_ORDER_STROKE = 'stroke' // 文字描边先于填充绘制的顺序值
const ELLIPSIS = 'ellipsis' // 单行文本溢出省略取值
const NOWRAP = 'nowrap' // 禁止换行取值
const OVERFLOW_HIDDEN = 'hidden' // 溢出隐藏取值
const BASELINE_AUTO = 'auto' // 默认基线对齐档位
const NO_ICO: Twin2dIcoResolved = Object.freeze({ kind: 'none' }) // 空图标解析结果
const SLOT_MUTED_COLOR = 'var(--text-disabled)' // 未绑定或等待状态占位色令牌
const SLOT_ERROR_COLOR = 'var(--state-danger)' // 错误状态占位色令牌
const SLOT_PENDING_OPACITY = '0.45' // 等待首帧状态的文本透明度
const SLOT_PENDING_BREATHE = '1600ms' // 等待首帧呼吸动画周期

/** 槽位读数取数状态档位。 */
export type Twin2dSlotState = 'ok' | 'unbound' | 'pending' | 'error'

/** 槽位格式化口径、当前读数及取数状态。 */
export interface Twin2dSlotRead {
  slot: Twin2dSlotFormat
  value: unknown
  state: Twin2dSlotState
  reason: string
}

/** 文本内容解析所需的节点实例与槽位读取函数。 */
export interface Twin2dTextCtx {
  node: Twin2dNode
  readSlot: (key: string) => Twin2dSlotRead | null
}

/** 图标来源解析后的渲染判定结果。 */
export type Twin2dIcoResolved =
  | { kind: 'none' }
  | { kind: 'name'; name: string }
  | { kind: 'sprite'; id: Twin2dSpriteId; fixedColor: boolean }
  | { kind: 'asset'; url: string }
  | {
      kind: 'draw'
      viewBox: readonly [number, number]
      parts: readonly Twin2dDrawPart[]
    }

/** 将图标素材引用解析为图片地址的回调类型。 */
export type Twin2dIconResolver = (assetRef: string) => string

/**
 * 消毒并提取字体族声明值。
 * @param font 字体配置
 */
function fontFamilyOf(font: FontValue): string {
  return sanitizeCssValue(font.family, '')
}

/**
 * 将字体配置转换为内联字体样式声明。
 * @param font 字体配置
 * @param family 已消毒的字体族取值
 */
function fontCss(font: FontValue, family: string): Record<string, string> {
  const style: Record<string, string> = {}
  if (family !== '') style['font-family'] = family
  if (font.size !== undefined) style['font-size'] = `${font.size}px`
  if (font.weight !== undefined) style['font-weight'] = String(font.weight)
  if (font.letterSpacing !== undefined) {
    style['letter-spacing'] = `${font.letterSpacing}px`
  }
  const color = sanitizeCssValue(font.color, '')
  if (color !== '') style['color'] = color
  return style
}

/**
 * 生成显式指定的行高样式声明。
 * @param lineHeight 行高数值或空值
 */
function lineHeightCss(lineHeight: number | null): Record<string, string> {
  return lineHeight === null ? {} : { 'line-height': String(lineHeight) }
}

/**
 * 生成文本对齐、基线、换行与溢出省略样式声明。
 * @param prim 文本图元配置
 */
function layoutCss(prim: Twin2dTxtPrim): Record<string, string> {
  const style: Record<string, string> = { 'text-align': prim.align }
  if (prim.baseline !== BASELINE_AUTO) style['align-self'] = prim.baseline
  if (prim.nowrap) style['white-space'] = NOWRAP
  if (prim.ellipsis) {
    style['overflow'] = OVERFLOW_HIDDEN
    style['text-overflow'] = ELLIPSIS
  }
  return style
}

/**
 * 将阴影配置列表转换为文字阴影样式取值。
 * @param shadows 阴影配置数组
 */
function textShadowCss(shadows: readonly Twin2dShadow[]): string | null {
  if (shadows.length === 0) return null
  return shadows
    .map((shadow) => {
      const color = sanitizeCssValue(shadow.color, CURRENT_COLOR)
      return `${shadow.x}px ${shadow.y}px ${shadow.blur}px ${color}`
    })
    .join(', ')
}

/**
 * 将文字描边配置转换为描边样式声明。
 * @param outline 文字描边配置
 */
function outlineCss(outline: Twin2dTextOutline | null): Record<string, string> {
  if (outline === null) return {}
  return {
    '-webkit-text-stroke-width': `${outline.width}px`,
    '-webkit-text-stroke-color': sanitizeCssValue(outline.color, CURRENT_COLOR),
    'paint-order': PAINT_ORDER_STROKE,
  }
}

/**
 * 根据槽位取数状态生成覆盖样式、类名和属性。
 * @param read 槽位读数与状态对象，非槽位文本传入空
 */
export function paintSlotState(read: Twin2dSlotRead | null): Twin2dPaintOut {
  if (read === null || read.state === 'ok') {
    return { style: {}, classes: [], attrs: {} }
  }
  switch (read.state) {
    case 'unbound':
      return { style: { color: SLOT_MUTED_COLOR }, classes: [], attrs: {} }
    case 'pending':
      return {
        style: {
          color: SLOT_MUTED_COLOR,
          opacity: SLOT_PENDING_OPACITY,
          [TWIN_2D_ANIM_DURATION_VAR]: SLOT_PENDING_BREATHE,
        },
        classes: [TWIN_2D_ANIM_CLASSES.breathe],
        attrs: {},
      }
    case 'error':
      return {
        style: { color: SLOT_ERROR_COLOR },
        classes: [],
        attrs: read.reason === '' ? {} : { title: read.reason },
      }
  }
}

/**
 * 生成 txt 图元的完整渲染输出，并在末尾叠加槽位取数状态样式。
 * @param prim 已归一化的文本图元配置
 * @param ctx 绘制上下文信息
 * @param read 槽位读数与状态对象
 */
export function paintText(
  prim: Twin2dTxtPrim,
  ctx: Twin2dPaintCtx,
  read: Twin2dSlotRead | null = null,
): Twin2dPaintOut {
  const base = paintBase(prim, ctx)
  if (prim.hidden) return base
  const family = fontFamilyOf(prim.font)
  const state = paintSlotState(read)
  const style: Record<string, string> = {
    ...base.style,
    ...fontCss(prim.font, family),
    ...lineHeightCss(prim.lineHeight),
    ...layoutCss(prim),
    ...outlineCss(prim.outline),
    ...state.style,
  }
  const shadow = textShadowCss(prim.shadows)
  if (shadow !== null) style['text-shadow'] = shadow
  const digit = family.includes(DIGIT_FAMILY_TOKEN) ? [DIGIT_CLASS] : []
  return {
    style,
    classes: [...base.classes, ...digit, ...state.classes],
    attrs: state.attrs,
  }
}

/**
 * 生成文本图元在启用提示时挂载的悬停提示属性。
 * @param prim 已归一化的文本图元配置
 * @param content 解析后的完整文本内容
 */
export function txtTitleAttrs(
  prim: Twin2dTxtPrim,
  content: string,
): Record<string, string> {
  if (!prim.titleAttr || content === '') return {}
  return { title: content }
}

/**
 * 将文本图元来源配置解析为用于展示的字符串内容。
 * @param src 文本来源配置
 * @param ctx 文本解析上下文
 */
export function resolveTxtContent(
  src: Twin2dTxtSrc,
  ctx: Twin2dTextCtx,
): string {
  switch (src.kind) {
    case 'lit':
      return src.text
    case 'slot': {
      const read = ctx.readSlot(src.slot)
      if (read === null) return NO_DATA
      return formatSlotValue(read.state === 'ok' ? read.value : null, read.slot)
    }
    case 'label':
      return ctx.node.label
    case 'id':
      return ctx.node.id
    case 'badge':
      return ctx.node.badge
  }
}

/**
 * 判断内置图标是否采用固定配色方案。
 * @param id 内置图标标识
 */
export function isFixedColorSprite(
  id: Twin2dSpriteId,
): id is Twin2dFixedColorSprite {
  return TWIN_2D_FIXED_COLOR_SPRITES.some((item) => item === id)
}

/**
 * 提取不含认证信息的有效 HTTPS 图片地址。
 * @param value 原始地址字符串
 */
function httpsIconUrl(value: string): string {
  const ref = value.trim()
  if (!/^https:\/\/[^/?#\\\s]/i.test(ref)) return ''
  try {
    const parsed = new URL(ref)
    return parsed.username === '' && parsed.password === '' ? ref : ''
  } catch {
    return ''
  }
}

/**
 * 解析图标来源配置为可供渲染层分派的结果。
 * @param src 图标来源配置
 * @param resolveIcon 素材引用解析函数
 */
export function resolveIcoSrc(
  src: Twin2dIcoSrc,
  resolveIcon: Twin2dIconResolver = twin2dIconUrl,
): Twin2dIcoResolved {
  switch (src.kind) {
    case 'none':
      return NO_ICO
    case 'name':
      return { kind: 'name', name: src.name }
    case 'sprite':
      return {
        kind: 'sprite',
        id: src.id,
        fixedColor: isFixedColorSprite(src.id),
      }
    case 'asset': {
      const url = httpsIconUrl(src.ref) || resolveIcon(src.ref).trim()
      return url === '' ? NO_ICO : { kind: 'asset', url }
    }
    case 'draw':
      return { kind: 'draw', viewBox: src.viewBox, parts: src.parts }
  }
}

/**
 * 判断给定图标来源是否受图元染色配置影响。
 * @param src 图标来源配置
 */
function icoColorApplies(src: Twin2dIcoSrc): boolean {
  if (src.kind === 'sprite') return !isFixedColorSprite(src.id)
  return src.kind === 'name' || src.kind === 'draw'
}

/**
 * 生成图标图元的完整渲染输出，并在支持染色时附加颜色声明。
 * @param prim 已归一化的图标图元配置
 * @param ctx 绘制上下文信息
 */
export function paintIco(
  prim: Twin2dIcoPrim,
  ctx: Twin2dPaintCtx,
): Twin2dPaintOut {
  const base = paintBase(prim, ctx)
  if (prim.hidden || !icoColorApplies(prim.src)) return base
  return {
    style: {
      ...base.style,
      color: sanitizeCssValue(prim.color, CURRENT_COLOR),
    },
    classes: base.classes,
    attrs: {},
  }
}
