/** @fileoverview 2D 孪生图配置与画布的归一化入口，将原始输入转为合法文档结构。 */
import {
  TWIN_2D_CONFIG_VERSION,
  TWIN_2D_DEFAULT_CANVAS_HEIGHT,
  TWIN_2D_DEFAULT_CANVAS_WIDTH,
  TWIN_2D_DEFAULT_GRID,
  TWIN_2D_DEFAULT_PATTERN_GAP,
  TWIN_2D_DEFAULT_PATTERN_WIDTH,
  TWIN_2D_MAX_CANVAS_SIZE,
  TWIN_2D_MAX_GRID,
  TWIN_2D_MIN_CANVAS_SIZE,
  TWIN_2D_MIN_GRID,
} from './constants'
import { TWIN_2D_BACKGROUND_FITS, TWIN_2D_PATTERNS } from './kinds'
import { normalizeEdges } from './normalizeEdges'
import { normalizeMarks } from './normalizeMarks'
import { normalizeNodes } from './normalizeNodes'
import { normalizeEdgeStyles, normalizeNodeStyles } from './normalizeStyles'
import {
  boolOr,
  clamp,
  intIn,
  isRecord,
  oneOf,
  posDim,
  toFiniteNumber,
  trimmedString,
} from './sanitize'
import type { Twin2dCanvas, Twin2dConfig } from './types'

const FIRST_VERSION = 1 // 最小合法文档版本号

/**
 * 归一化画布单边尺寸并限制在允许范围内。
 * @param value 原始尺寸值
 * @param fallback 缺省尺寸值
 */
function canvasSide(value: unknown, fallback: number): number {
  return clamp(
    posDim(value, fallback),
    TWIN_2D_MIN_CANVAS_SIZE,
    TWIN_2D_MAX_CANVAS_SIZE,
  )
}

/**
 * 解析文档版本号，无效时回落到当前默认版本。
 * @param value 原始版本号
 */
function configVersion(value: unknown): number {
  const parsed = toFiniteNumber(value)
  if (parsed === null || !Number.isInteger(parsed) || parsed < FIRST_VERSION) {
    return TWIN_2D_CONFIG_VERSION
  }
  return parsed
}

/**
 * 归一化画布尺寸、网格、底图与底纹配置。
 * @param raw 原始画布配置
 */
export function normalizeCanvas(raw: unknown): Twin2dCanvas {
  const source = isRecord(raw) ? raw : {}
  return {
    width: canvasSide(source.width, TWIN_2D_DEFAULT_CANVAS_WIDTH),
    height: canvasSide(source.height, TWIN_2D_DEFAULT_CANVAS_HEIGHT),
    grid: intIn(
      source.grid,
      TWIN_2D_MIN_GRID,
      TWIN_2D_MAX_GRID,
      TWIN_2D_DEFAULT_GRID,
    ),
    showGrid: boolOr(source.showGrid, false),
    background: trimmedString(source.background),
    backgroundFit: oneOf(
      source.backgroundFit,
      TWIN_2D_BACKGROUND_FITS,
      'cover',
    ),
    pattern: oneOf(source.pattern, TWIN_2D_PATTERNS, 'none'),
    patternColor: trimmedString(source.patternColor),
    patternGap: posDim(source.patternGap, TWIN_2D_DEFAULT_PATTERN_GAP),
    patternWidth: posDim(source.patternWidth, TWIN_2D_DEFAULT_PATTERN_WIDTH),
  }
}

/**
 * 将原始配置对象归一化为合法的 2D 孪生图配置。
 * @param raw 原始配置对象
 */
export function normalizeTwin2dConfig(raw: unknown): Twin2dConfig {
  const source = isRecord(raw) ? raw : {}
  const nodes = normalizeNodes(source.nodes)
  const nodeIds = new Set(nodes.map((node) => node.id))
  return {
    version: configVersion(source.version),
    canvas: normalizeCanvas(source.canvas),
    styles: normalizeNodeStyles(source.styles),
    edgeStyles: normalizeEdgeStyles(source.edgeStyles),
    nodes,
    edges: normalizeEdges(source.edges, nodeIds),
    marks: normalizeMarks(source.marks),
  }
}
