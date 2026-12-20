/** @fileoverview 2D 孪生图矢量几何形状配置的归一化处理。 */
import { TWIN_2D_SHAPE_KINDS } from './kinds'
import {
  boolOr,
  finiteOr,
  isRecord,
  oneOf,
  toArray,
  toFiniteNumber,
  trimmedString,
} from './sanitize'
import type { Twin2dShapeKind } from './kinds'
import type { Twin2dShape } from './typesPrim'

/**
 * 提取一对必须为正的几何参数，无效时返回 null。
 * @param raw 原始几何记录
 * @param first 首个字段名
 * @param second 第二个字段名
 */
function posPair(
  raw: Record<string, unknown>,
  first: string,
  second: string,
): readonly [number, number] | null {
  const a = toFiniteNumber(raw[first])
  const b = toFiniteNumber(raw[second])
  if (a === null || a <= 0 || b === null || b <= 0) return null
  return [a, b]
}

/**
 * 归一化矩形几何配置，宽高无效时返回 null。
 * @param raw 原始几何记录
 */
function rectShape(raw: Record<string, unknown>): Twin2dShape | null {
  const size = posPair(raw, 'w', 'h')
  if (size === null) return null
  return {
    kind: 'rect',
    x: finiteOr(raw['x'], 0),
    y: finiteOr(raw['y'], 0),
    w: size[0],
    h: size[1],
    rx: Math.max(0, finiteOr(raw['rx'], 0)),
  }
}

/**
 * 归一化椭圆几何配置，半径无效时返回 null。
 * @param raw 原始几何记录
 */
function ellipseShape(raw: Record<string, unknown>): Twin2dShape | null {
  const radii = posPair(raw, 'rx', 'ry')
  if (radii === null) return null
  return {
    kind: 'ellipse',
    cx: finiteOr(raw['cx'], 0),
    cy: finiteOr(raw['cy'], 0),
    rx: radii[0],
    ry: radii[1],
  }
}

/**
 * 归一化折线或多边形几何配置，有效顶点不足两点时返回 null。
 * @param raw 原始几何记录
 */
function polyShape(raw: Record<string, unknown>): Twin2dShape | null {
  const points: (readonly [number, number])[] = []
  for (const item of toArray(raw['points'])) {
    const pair = toArray(item)
    const x = toFiniteNumber(pair[0])
    const y = toFiniteNumber(pair[1])
    if (x === null || y === null) continue
    points.push([x, y])
  }
  if (points.length < 2) return null
  return { kind: 'poly', points, closed: boolOr(raw['closed'], false) }
}

/**
 * 归一化矢量几何形状配置，无效时返回 null。
 * @param raw 原始几何配置
 */
export function normalizeShape(raw: unknown): Twin2dShape | null {
  if (!isRecord(raw)) return null
  switch (oneOf<Twin2dShapeKind | ''>(raw['kind'], TWIN_2D_SHAPE_KINDS, '')) {
    case 'path': {
      const d = trimmedString(raw['d'])
      return d === '' ? null : { kind: 'path', d }
    }
    case 'rect':
      return rectShape(raw)
    case 'ellipse':
      return ellipseShape(raw)
    case 'line':
      return {
        kind: 'line',
        x1: finiteOr(raw['x1'], 0),
        y1: finiteOr(raw['y1'], 0),
        x2: finiteOr(raw['x2'], 0),
        y2: finiteOr(raw['y2'], 0),
      }
    case 'poly':
      return polyShape(raw)
    default:
      return null
  }
}
