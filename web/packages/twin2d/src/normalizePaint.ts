/** @fileoverview 2D 孪生图填充、描边、渐变、色标、阴影与矢量上色配置的归一化处理。 */
import {
  TWIN_2D_BACKGROUND_FITS,
  TWIN_2D_FILL_KINDS,
  TWIN_2D_GRADIENT_KINDS,
  TWIN_2D_PAINT_KINDS,
  TWIN_2D_STROKE_CAPS,
  TWIN_2D_STROKE_JOINS,
} from './kinds'
import {
  boolOr,
  clamp,
  finiteOr,
  idOf,
  isRecord,
  oneOf,
  posDim,
  toArray,
  toFiniteNumber,
  trimmedString,
  uniqueBy,
} from './sanitize'
import type {
  Twin2dFillKind,
  Twin2dGradientKind,
  Twin2dPaintKind,
} from './kinds'
import type {
  Twin2dFill,
  Twin2dGradient,
  Twin2dGradientStop,
  Twin2dPaint,
  Twin2dShadow,
  Twin2dStrokePass,
} from './typesPrim'

const INHERITED_COLOR = 'currentColor' // 默认继承色值
const HALF = 0.5 // 归一坐标中点值
const REPEAT_GAP = 4 // 条纹填充默认间距
const STROKE_WIDTH = 1 // 描边默认线宽

const NO_PAINT: Twin2dPaint = Object.freeze({ kind: 'none' }) // 空上色配置

/**
 * 归一化单位区间比例值并夹取到合法范围。
 * @param value 原始数值
 * @param fallback 缺省值
 */
export function unitOr(value: unknown, fallback: number): number {
  return clamp(finiteOr(value, fallback), 0, 1)
}

/**
 * 归一化颜色字符串，空值时回落到继承色。
 * @param value 原始颜色值
 */
export function colorOr(value: unknown): string {
  const text = trimmedString(value)
  return text === '' ? INHERITED_COLOR : text
}

/**
 * 归一化阴影层列表并按标识去重。
 * @param raw 原始阴影配置数组
 */
export function normalizeShadows(raw: unknown): Twin2dShadow[] {
  const shadows: Twin2dShadow[] = []
  for (const item of toArray(raw)) {
    if (!isRecord(item)) continue
    shadows.push({
      id: idOf(item['id']),
      inset: boolOr(item['inset'], false),
      x: finiteOr(item['x'], 0),
      y: finiteOr(item['y'], 0),
      blur: Math.max(0, finiteOr(item['blur'], 0)),
      spread: finiteOr(item['spread'], 0),
      color: colorOr(item['color']),
    })
  }
  return uniqueBy(shadows, (shadow) => shadow.id)
}

/**
 * 归一化渐变色标列表并按标识去重。
 * @param raw 原始色标配置数组
 */
export function normalizeStops(raw: unknown): Twin2dGradientStop[] {
  const stops: Twin2dGradientStop[] = []
  for (const item of toArray(raw)) {
    if (!isRecord(item)) continue
    stops.push({
      id: idOf(item['id']),
      color: colorOr(item['color']),
      at: unitOr(item['at'], 0),
    })
  }
  return uniqueBy(stops, (stop) => stop.id)
}

/**
 * 归一化图片填充层配置，缺少引用时返回 null。
 * @param raw 原始填充记录
 * @param id 填充层标识
 * @param opacity 不透明度
 */
function imageFill(
  raw: Record<string, unknown>,
  id: string,
  opacity: number,
): Twin2dFill | null {
  const ref = trimmedString(raw['ref'])
  if (ref === '') return null
  return {
    kind: 'image',
    id,
    ref,
    fit: oneOf(raw['fit'], TWIN_2D_BACKGROUND_FITS, 'cover'),
    opacity,
  }
}

/**
 * 归一化单层填充配置，无效时返回 null。
 * @param raw 原始填充配置
 */
function fillOf(raw: unknown): Twin2dFill | null {
  if (!isRecord(raw)) return null
  const id = idOf(raw['id'])
  if (id === '') return null
  const opacity = unitOr(raw['opacity'], 1)
  switch (oneOf<Twin2dFillKind | ''>(raw['kind'], TWIN_2D_FILL_KINDS, '')) {
    case 'solid':
      return { kind: 'solid', id, color: colorOr(raw['color']), opacity }
    case 'linear':
      return {
        kind: 'linear',
        id,
        angle: finiteOr(raw['angle'], 0),
        stops: normalizeStops(raw['stops']),
        opacity,
      }
    case 'radial':
      return {
        kind: 'radial',
        id,
        cx: finiteOr(raw['cx'], HALF),
        cy: finiteOr(raw['cy'], HALF),
        r: finiteOr(raw['r'], HALF),
        stops: normalizeStops(raw['stops']),
        opacity,
      }
    case 'repeat':
      return {
        kind: 'repeat',
        id,
        angle: finiteOr(raw['angle'], 0),
        color: colorOr(raw['color']),
        width: posDim(raw['width'], STROKE_WIDTH),
        gap: posDim(raw['gap'], REPEAT_GAP),
        opacity,
      }
    case 'image':
      return imageFill(raw, id, opacity)
    default:
      return null
  }
}

/**
 * 归一化多层填充列表并按标识去重。
 * @param raw 原始填充配置数组
 */
export function normalizeFills(raw: unknown): Twin2dFill[] {
  const fills: Twin2dFill[] = []
  for (const item of toArray(raw)) {
    const fill = fillOf(item)
    if (fill !== null) fills.push(fill)
  }
  return uniqueBy(fills, (fill) => fill.id)
}

/**
 * 归一化虚线间隔数组，忽略负数与非有限值。
 * @param raw 原始虚线配置
 */
function dashOf(raw: unknown): number[] {
  const dash: number[] = []
  for (const item of toArray(raw)) {
    const length = toFiniteNumber(item)
    if (length === null || length < 0) continue
    dash.push(length)
  }
  return dash
}

/**
 * 归一化多遍描边列表并按标识去重。
 * @param raw 原始描边配置数组
 */
export function normalizeStrokes(raw: unknown): Twin2dStrokePass[] {
  const strokes: Twin2dStrokePass[] = []
  for (const item of toArray(raw)) {
    if (!isRecord(item)) continue
    strokes.push({
      id: idOf(item['id']),
      width: posDim(item['width'], STROKE_WIDTH),
      color: colorOr(item['color']),
      dash: dashOf(item['dash']),
      cap: oneOf(item['cap'], TWIN_2D_STROKE_CAPS, 'butt'),
      join: oneOf(item['join'], TWIN_2D_STROKE_JOINS, 'miter'),
      opacity: unitOr(item['opacity'], 1),
      nonScaling: boolOr(item['nonScaling'], false),
    })
  }
  return uniqueBy(strokes, (stroke) => stroke.id)
}

/**
 * 归一化单个局部渐变定义，无效时返回 null。
 * @param raw 原始渐变配置
 */
function gradientOf(raw: unknown): Twin2dGradient | null {
  if (!isRecord(raw)) return null
  const id = idOf(raw['id'])
  if (id === '') return null
  const stops = normalizeStops(raw['stops'])
  const kind = oneOf<Twin2dGradientKind | ''>(
    raw['kind'],
    TWIN_2D_GRADIENT_KINDS,
    '',
  )
  if (kind === 'linear') {
    return {
      kind,
      id,
      x1: finiteOr(raw['x1'], 0),
      y1: finiteOr(raw['y1'], 0),
      x2: finiteOr(raw['x2'], 1),
      y2: finiteOr(raw['y2'], 0),
      stops,
    }
  }
  if (kind === '') return null
  return {
    kind,
    id,
    cx: finiteOr(raw['cx'], HALF),
    cy: finiteOr(raw['cy'], HALF),
    r: finiteOr(raw['r'], HALF),
    fx: finiteOr(raw['fx'], HALF),
    fy: finiteOr(raw['fy'], HALF),
    stops,
  }
}

/**
 * 归一化图元局部渐变列表并按标识去重。
 * @param raw 原始渐变配置数组
 */
export function normalizeGradients(raw: unknown): Twin2dGradient[] {
  const gradients: Twin2dGradient[] = []
  for (const item of toArray(raw)) {
    const gradient = gradientOf(item)
    if (gradient !== null) gradients.push(gradient)
  }
  return uniqueBy(gradients, (gradient) => gradient.id)
}

/**
 * 归一化矢量上色配置，无效时返回不上色。
 * @param raw 原始上色配置
 */
export function normalizePaint(raw: unknown): Twin2dPaint {
  if (!isRecord(raw)) return NO_PAINT
  switch (oneOf<Twin2dPaintKind | ''>(raw['kind'], TWIN_2D_PAINT_KINDS, '')) {
    case 'color':
      return { kind: 'color', color: colorOr(raw['color']) }
    case 'gradient': {
      const id = idOf(raw['id'])
      return id === '' ? NO_PAINT : { kind: 'gradient', id }
    }
    default:
      return NO_PAINT
  }
}
