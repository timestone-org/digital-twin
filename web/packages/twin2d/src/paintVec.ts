/** @fileoverview 将 vec 图元几何、渐变及描边配置转换为 SVG 属性对象。 */
import { sanitizeCssValue } from './cssValue'
import { paintBase } from './paintCommon'
import { finiteOr, posDim } from './sanitize'
import type { Twin2dVecCoord } from './kinds'
import type { Twin2dPaintCtx, Twin2dPaintOut } from './paintCommon'
import type {
  Twin2dGradient,
  Twin2dGradientStop,
  Twin2dPaint,
  Twin2dShape,
  Twin2dStrokePass,
  Twin2dVecPrim,
} from './typesPrim'

const NO_PAINT = 'none' // SVG 不上色取值
const INHERITED_COLOR = 'currentColor' // 缺省继承颜色取值
const COORD_DIGITS = 2 // 几何坐标小数位数上限
const MIN_BOX = 1 // 盒尺寸下限保护值
const FREE_ASPECT = 'none' // 自由拉伸宽高比取值
const NON_SCALING_STROKE = 'non-scaling-stroke' // 描边不随缩放变化取值
const GRADIENT_ID_PREFIX = 't2g-' // 局部渐变文档标识前缀
const ID_SEP = '-' // 标识拼接分隔符
const FILL_LAYER_KEY = 'f:' // 填充层键值前缀
const STROKE_LAYER_KEY = 's:' // 描边层键值前缀
const UNSAFE_ID_CHAR_RE = /[^A-Za-z0-9_-]/g // 标识中的非法字符匹配正则
const SAFE_ID_CHAR = '_' // 非法标识字符的替换字符

/** 矢量几何对应的 SVG 元素标签名。 */
export type Twin2dSvgTag =
  'path' | 'rect' | 'ellipse' | 'line' | 'polygon' | 'polyline'

/** 单层 SVG 绘制属性及其稳定渲染键。 */
export interface Twin2dSvgLayer {
  key: string
  attrs: Record<string, string>
}

/** 坐标两轴的缩放系数。 */
interface Scale {
  sx: number
  sy: number
}

/**
 * 将坐标数值格式化为定精度字符串。
 * @param value 原始坐标值
 */
function num(value: number): string {
  return String(Number(finiteOr(value, 0).toFixed(COORD_DIGITS)))
}

/**
 * 按坐标口径计算两轴缩放系数。
 * @param coord 坐标口径
 * @param boxW 盒宽
 * @param boxH 盒高
 */
function scaleOf(coord: Twin2dVecCoord, boxW: number, boxH: number): Scale {
  if (coord === 'px') return { sx: 1, sy: 1 }
  return { sx: posDim(boxW, MIN_BOX), sy: posDim(boxH, MIN_BOX) }
}

/**
 * 计算矩形几何对应的 SVG 属性。
 * @param shape 矩形几何配置
 * @param s 两轴缩放系数
 */
function rectAttrs(
  shape: Extract<Twin2dShape, { kind: 'rect' }>,
  s: Scale,
): Record<string, string> {
  return {
    x: num(shape.x * s.sx),
    y: num(shape.y * s.sy),
    width: num(shape.w * s.sx),
    height: num(shape.h * s.sy),
    rx: num(shape.rx * s.sx),
    ry: num(shape.rx * s.sy),
  }
}

/**
 * 计算椭圆几何对应的 SVG 属性。
 * @param shape 椭圆几何配置
 * @param s 两轴缩放系数
 */
function ellipseAttrs(
  shape: Extract<Twin2dShape, { kind: 'ellipse' }>,
  s: Scale,
): Record<string, string> {
  return {
    cx: num(shape.cx * s.sx),
    cy: num(shape.cy * s.sy),
    rx: num(shape.rx * s.sx),
    ry: num(shape.ry * s.sy),
  }
}

/**
 * 计算直线几何对应的 SVG 属性。
 * @param shape 直线几何配置
 * @param s 两轴缩放系数
 */
function lineAttrs(
  shape: Extract<Twin2dShape, { kind: 'line' }>,
  s: Scale,
): Record<string, string> {
  return {
    x1: num(shape.x1 * s.sx),
    y1: num(shape.y1 * s.sy),
    x2: num(shape.x2 * s.sx),
    y2: num(shape.y2 * s.sy),
  }
}

/**
 * 计算折线或多边形几何对应的 SVG 属性。
 * @param shape 折线或多边形几何配置
 * @param s 两轴缩放系数
 */
function polyAttrs(
  shape: Extract<Twin2dShape, { kind: 'poly' }>,
  s: Scale,
): Record<string, string> {
  const points = shape.points
    .map(([x, y]) => `${num(x * s.sx)},${num(y * s.sy)}`)
    .join(' ')
  return { points }
}

/**
 * 将几何配置映射为对应的 SVG 元素标签名。
 * @param shape 矢量几何配置
 */
export function svgShapeTag(shape: Twin2dShape): Twin2dSvgTag {
  if (shape.kind === 'poly') return shape.closed ? 'polygon' : 'polyline'
  return shape.kind
}

/**
 * 将几何配置转换为缩放后的 SVG 几何属性。
 * @param shape 矢量几何配置
 * @param coord 坐标口径
 * @param boxW 盒宽
 * @param boxH 盒高
 */
export function svgShapeAttrs(
  shape: Twin2dShape,
  coord: Twin2dVecCoord,
  boxW: number,
  boxH: number,
): Record<string, string> {
  const s = scaleOf(coord, boxW, boxH)
  switch (shape.kind) {
    case 'path': {
      const attrs: Record<string, string> = { d: shape.d }
      if (coord === 'unit') {
        attrs['transform'] = `scale(${num(s.sx)}, ${num(s.sy)})`
      }
      return attrs
    }
    case 'rect':
      return rectAttrs(shape, s)
    case 'ellipse':
      return ellipseAttrs(shape, s)
    case 'line':
      return lineAttrs(shape, s)
    case 'poly':
      return polyAttrs(shape, s)
  }
}

/**
 * 将标识片段中的非法字符替换为安全字符。
 * @param raw 原始标识片段
 */
function safeIdPart(raw: string): string {
  return raw.replace(UNSAFE_ID_CHAR_RE, SAFE_ID_CHAR)
}

/**
 * 生成局部渐变的文档级唯一标识。
 * @param idPrefix 实例标识前缀
 * @param id 图元内渐变标识
 */
export function svgGradientDomId(idPrefix: string, id: string): string {
  return `${GRADIENT_ID_PREFIX}${safeIdPart(idPrefix)}${ID_SEP}${safeIdPart(id)}`
}

/**
 * 生成单个矢量图元的局部标识前缀。
 * @param idPrefix 实例标识前缀
 * @param primId 图元标识
 */
export function svgPrimIdPrefix(idPrefix: string, primId: string): string {
  return `${idPrefix}${ID_SEP}${primId}`
}

/**
 * 将局部渐变配置转换为 SVG 渐变元素属性。
 * @param gradient 局部渐变配置
 * @param idPrefix 实例标识前缀
 */
export function svgGradientAttrs(
  gradient: Twin2dGradient,
  idPrefix: string,
): Record<string, string> {
  const id = svgGradientDomId(idPrefix, gradient.id)
  if (gradient.kind === 'linear') {
    return {
      id,
      x1: num(gradient.x1),
      y1: num(gradient.y1),
      x2: num(gradient.x2),
      y2: num(gradient.y2),
    }
  }
  return {
    id,
    cx: num(gradient.cx),
    cy: num(gradient.cy),
    r: num(gradient.r),
    fx: num(gradient.fx),
    fy: num(gradient.fy),
  }
}

/**
 * 将渐变色标配置转换为 SVG 色标元素属性。
 * @param stop 渐变色标配置
 */
export function svgStopAttrs(stop: Twin2dGradientStop): Record<string, string> {
  return {
    offset: num(stop.at),
    'stop-color': sanitizeCssValue(stop.color, INHERITED_COLOR),
  }
}

/**
 * 将单遍描边配置转换为 SVG 描边属性。
 * @param stroke 描边配置
 */
export function svgStrokeAttrs(
  stroke: Twin2dStrokePass,
): Record<string, string> {
  const attrs: Record<string, string> = {
    fill: NO_PAINT,
    stroke: sanitizeCssValue(stroke.color, INHERITED_COLOR),
    'stroke-width': num(stroke.width),
    'stroke-linecap': stroke.cap,
    'stroke-linejoin': stroke.join,
    'stroke-opacity': String(stroke.opacity),
  }
  if (stroke.dash.length > 0) {
    attrs['stroke-dasharray'] = stroke.dash.map(num).join(' ')
  }
  if (stroke.nonScaling) attrs['vector-effect'] = NON_SCALING_STROKE
  return attrs
}

/** 有效填充配置联合类型。 */
type Twin2dSvgFill = Exclude<Twin2dPaint, { kind: 'none' }>

/**
 * 解析填充配置为 SVG 填充属性值，引用缺失渐变时返回不上色。
 * @param fill 有效填充配置
 * @param gradients 图元局部渐变定义列表
 * @param idPrefix 实例标识前缀
 */
function fillAttr(
  fill: Twin2dSvgFill,
  gradients: readonly Twin2dGradient[],
  idPrefix: string,
): string {
  if (fill.kind === 'color') {
    return sanitizeCssValue(fill.color, INHERITED_COLOR)
  }
  const found = gradients.some((gradient) => gradient.id === fill.id)
  if (!found) return NO_PAINT
  return `url(#${svgGradientDomId(idPrefix, fill.id)})`
}

/**
 * 按绘制层序生成填充层与多遍描边层属性列表。
 * @param fill 填充配置
 * @param strokes 多遍描边配置列表
 * @param gradients 图元局部渐变定义列表
 * @param idPrefix 实例标识前缀
 */
export function svgPaintLayers(
  fill: Twin2dPaint,
  strokes: readonly Twin2dStrokePass[],
  gradients: readonly Twin2dGradient[],
  idPrefix: string,
): readonly Twin2dSvgLayer[] {
  const layers: Twin2dSvgLayer[] = []
  if (fill.kind !== 'none') {
    layers.push({
      key: FILL_LAYER_KEY,
      attrs: { fill: fillAttr(fill, gradients, idPrefix) },
    })
  }
  for (const stroke of strokes) {
    layers.push({
      key: `${STROKE_LAYER_KEY}${stroke.id}`,
      attrs: svgStrokeAttrs(stroke),
    })
  }
  return layers
}

/**
 * 生成 vec 图元根元素样式及 SVG 视口属性。
 * @param prim 已归一化的矢量图元配置
 * @param ctx 绘制上下文信息
 */
export function paintVec(
  prim: Twin2dVecPrim,
  ctx: Twin2dPaintCtx,
): Twin2dPaintOut {
  const base = paintBase(prim, ctx)
  if (prim.hidden) return base
  const w = posDim(ctx.boxW, MIN_BOX)
  const h = posDim(ctx.boxH, MIN_BOX)
  const attrs: Record<string, string> = { viewBox: `0 0 ${num(w)} ${num(h)}` }
  if (prim.stretch) attrs['preserveAspectRatio'] = FREE_ASPECT
  return {
    style: { ...base.style, overflow: 'visible' },
    classes: base.classes,
    attrs,
  }
}
