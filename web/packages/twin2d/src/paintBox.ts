/** @fileoverview 将 box 图元配置转换为内联渲染样式。 */
import { twin2dImageUrl } from './assets'
import { sanitizeCssValue } from './cssValue'
import { isTwin2dImageRef, twin2dImageLayer } from './imageLayer'
import { TWIN_2D_BOX_CONSTANTS, paintBase } from './paintCommon'
import type {
  Twin2dAlign,
  Twin2dBackgroundFit,
  Twin2dFlow,
  Twin2dJustify,
} from './kinds'
import type { Twin2dPaintCtx, Twin2dPaintOut } from './paintCommon'
import type {
  Twin2dBorder,
  Twin2dBoxPrim,
  Twin2dFill,
  Twin2dGradientStop,
  Twin2dLayout,
  Twin2dRadius,
  Twin2dShadow,
} from './typesPrim'

const INHERITED_COLOR = 'currentColor' // 缺省继承颜色值
const PERCENT = 100 // 归一化比例转百分数的系数
const PCT_QUANT = 10000 // 百分数量化精度系数
const PILL_RADIUS = 'var(--radius-pill)' // 药丸圆角设计令牌
const MIN_GRADIENT_STOPS = 2 // 合法渐变所需的最少色标数量
const TRANSPARENT = 'transparent' // 透明颜色关键字

// 不同排流模式对应的容器显示方式
const FLOW_DISPLAY: Readonly<Record<Twin2dFlow, string>> = Object.freeze({
  row: 'flex',
  col: 'flex',
  none: 'grid',
})

// 弹性排流模式对应的主轴方向
const FLEX_DIRECTION: Readonly<Record<'row' | 'col', string>> = Object.freeze({
  row: 'row',
  col: 'column',
})

// 交叉轴对齐枚举到 CSS 取值的映射
const ALIGN_ITEMS: Readonly<Record<Twin2dAlign, string>> = Object.freeze({
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  baseline: 'baseline',
  stretch: 'stretch',
})

// 主轴分布枚举到 CSS 取值的映射
const JUSTIFY_CONTENT: Readonly<Record<Twin2dJustify, string>> = Object.freeze({
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  between: 'space-between',
  around: 'space-around',
})

const BORDER_SIDES = ['top', 'right', 'bottom', 'left'] as const // 边框四边顺序

/**
 * 将单位区间数值转换为百分比字符串。
 * @param unit 归一化比例值
 */
function pct(unit: number): string {
  return `${Math.round(unit * PERCENT * PCT_QUANT) / PCT_QUANT}%`
}

/**
 * 按透明度处理填充颜色并消毒取值。
 * @param color 原始颜色值
 * @param opacity 图层不透明度
 */
function withOpacity(color: string, opacity: number): string {
  const safe = sanitizeCssValue(color, INHERITED_COLOR)
  if (opacity >= 1) return safe
  return `color-mix(in srgb, ${safe} ${pct(opacity)}, ${TRANSPARENT})`
}

/**
 * 将渐变色标列表转换为 CSS 渐变色标片段。
 * @param stops 渐变色标数组
 * @param opacity 整体不透明度
 */
function stopsCss(
  stops: readonly Twin2dGradientStop[],
  opacity: number,
): string | null {
  if (stops.length < MIN_GRADIENT_STOPS) return null
  return stops
    .map((stop) => `${withOpacity(stop.color, opacity)} ${pct(stop.at)}`)
    .join(', ')
}

/**
 * 将素材引用解析为背景图片层声明。
 * @param ref 图片素材引用
 * @param fit 图片填充方式
 */
function imageLayer(ref: string, fit: Twin2dBackgroundFit): string | null {
  if (!isTwin2dImageRef(ref)) return null
  return twin2dImageLayer(ref, fit, twin2dImageUrl)
}

/**
 * 生成单层填充对应的背景图层取值。
 * @param fill 单层填充配置
 */
function fillLayer(fill: Twin2dFill): string | null {
  switch (fill.kind) {
    case 'solid': {
      const color = withOpacity(fill.color, fill.opacity)
      return `linear-gradient(${color}, ${color})`
    }
    case 'linear': {
      const stops = stopsCss(fill.stops, fill.opacity)
      return stops === null
        ? null
        : `linear-gradient(${fill.angle}deg, ${stops})`
    }
    case 'radial': {
      const stops = stopsCss(fill.stops, fill.opacity)
      if (stops === null) return null
      const size = `${pct(fill.r)} ${pct(fill.r)}`
      return `radial-gradient(ellipse ${size} at ${pct(fill.cx)} ${pct(fill.cy)}, ${stops})`
    }
    case 'repeat': {
      const color = withOpacity(fill.color, fill.opacity)
      const line = `${color} ${fill.gap}px ${fill.gap + fill.width}px`
      return `repeating-linear-gradient(${fill.angle}deg, ${TRANSPARENT} 0 ${fill.gap}px, ${line})`
    }
    case 'image':
      return imageLayer(fill.ref, fill.fit)
  }
}

/**
 * 将多层填充按层叠顺序合成为背景样式。
 * @param fills 填充层配置数组
 */
function fillsCss(fills: readonly Twin2dFill[]): Record<string, string> {
  const layers = [...fills]
    .reverse()
    .map((fill) => fillLayer(fill))
    .filter((layer): layer is string => layer !== null)
  return layers.length === 0 ? {} : { background: layers.join(', ') }
}

/**
 * 将排布配置转换为布局样式声明。
 * @param layout 排布配置
 */
function layoutCss(layout: Twin2dLayout): Record<string, string> {
  const style: Record<string, string> = {
    display: FLOW_DISPLAY[layout.flow],
    gap: `${layout.gap}px`,
    padding: layout.pad.map((side) => `${side}px`).join(' '),
  }
  if (layout.flow === 'none') {
    style['place-items'] = 'center'
    return style
  }
  style['flex-direction'] = FLEX_DIRECTION[layout.flow]
  style['align-items'] = ALIGN_ITEMS[layout.align]
  style['justify-content'] = JUSTIFY_CONTENT[layout.justify]
  style['flex-wrap'] = layout.wrap ? 'wrap' : 'nowrap'
  return style
}

/**
 * 将边框配置转换为边框样式声明，仅输出启用边。
 * @param border 边框配置
 */
function borderCss(border: Twin2dBorder): Record<string, string> {
  if (border.style === 'none') return {}
  const color = sanitizeCssValue(border.color, INHERITED_COLOR)
  const value = `${border.width}px ${border.style} ${color}`
  const on = BORDER_SIDES.filter((side) => border.sides[side])
  if (on.length === BORDER_SIDES.length) return { border: value }
  const style: Record<string, string> = {}
  for (const side of on) style[`border-${side}`] = value
  return style
}

/**
 * 将圆角配置转换为 CSS 圆角取值。
 * @param radius 圆角配置
 */
function radiusCss(radius: Twin2dRadius): string {
  if (radius === 'pill') return PILL_RADIUS
  if (typeof radius === 'number') return `${radius}px`
  return radius.map((corner) => `${corner}px`).join(' ')
}

/**
 * 将单条阴影配置转换为盒阴影取值片段。
 * @param shadow 阴影配置
 */
function shadowCss(shadow: Twin2dShadow): string {
  const color = sanitizeCssValue(shadow.color, INHERITED_COLOR)
  const geom = `${shadow.x}px ${shadow.y}px ${shadow.blur}px ${shadow.spread}px`
  return shadow.inset ? `inset ${geom} ${color}` : `${geom} ${color}`
}

/**
 * 将阴影配置列表合成为盒阴影样式声明。
 * @param shadows 阴影配置数组
 */
function shadowsCss(shadows: readonly Twin2dShadow[]): Record<string, string> {
  if (shadows.length === 0) return {}
  return { 'box-shadow': shadows.map((shadow) => shadowCss(shadow)).join(', ') }
}

/**
 * 生成背景模糊、溢出裁剪与光标样式声明。
 * @param prim 盒图元配置
 */
function effectsCss(prim: Twin2dBoxPrim): Record<string, string> {
  const style: Record<string, string> = {}
  if (prim.backdropBlur > 0) {
    style['backdrop-filter'] = `blur(${prim.backdropBlur}px)`
  }
  if (prim.clip) style['overflow'] = 'hidden'
  if (prim.cursor !== 'default') style['cursor'] = prim.cursor
  return style
}

/**
 * 生成 box 图元的完整渲染输出。
 * @param prim 已归一化的盒图元配置
 * @param ctx 绘制上下文信息
 */
export function paintBox(
  prim: Twin2dBoxPrim,
  ctx: Twin2dPaintCtx,
): Twin2dPaintOut {
  const base = paintBase(prim, ctx)
  if (prim.hidden) return base
  return {
    style: {
      ...TWIN_2D_BOX_CONSTANTS,
      ...base.style,
      ...layoutCss(prim.layout),
      ...fillsCss(prim.fills),
      ...borderCss(prim.border),
      'border-radius': radiusCss(prim.radius),
      ...shadowsCss(prim.shadows),
      ...effectsCss(prim),
    },
    classes: base.classes,
    attrs: {},
  }
}
