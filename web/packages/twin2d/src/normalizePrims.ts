/** @fileoverview 2D 孪生图图元树及其浅覆盖补丁的归一化处理。 */
import { TWIN_2D_MAX_PRIM_DEPTH } from './constants'
import {
  TWIN_2D_CURSORS,
  TWIN_2D_ICO_SRC_KINDS,
  TWIN_2D_POINTER_EVENTS,
  TWIN_2D_PRIM_KINDS,
  TWIN_2D_TEXT_ALIGNS,
  TWIN_2D_TEXT_BASELINES,
  TWIN_2D_TXT_SRC_KINDS,
  TWIN_2D_VEC_COORDS,
} from './kinds'
import { normalizeCondition } from './normalizeExprs'
import {
  colorOr,
  normalizeFills,
  normalizeGradients,
  normalizePaint,
  normalizeShadows,
  normalizeStrokes,
  unitOr,
} from './normalizePaint'
import {
  normalizeAnim,
  normalizeBorder,
  normalizeFont,
  normalizeIcoSrc,
  normalizeLayout,
  normalizeLineHeight,
  normalizeOutline,
  normalizePlacement,
  normalizeRadius,
  normalizeSize,
  normalizeTransition,
  normalizeTxtSrc,
  optionalLen,
} from './normalizePieces'
import { normalizeShape } from './normalizeShape'
import {
  boolOr,
  finiteOr,
  idOf,
  isRecord,
  oneOf,
  posDim,
  toArray,
  trimmedString,
  uniqueBy,
} from './sanitize'
import type { Twin2dPrimKind } from './kinds'
import type {
  Twin2dBoxPrim,
  Twin2dIcoPrim,
  Twin2dIcoSrc,
  Twin2dPrim,
  Twin2dPrimBase,
  Twin2dPrimPatch,
  Twin2dShape,
  Twin2dTxtPrim,
  Twin2dTxtSrc,
  Twin2dVecPrim,
} from './typesPrim'

export {
  colorOr,
  normalizeFills,
  normalizeGradients,
  normalizePaint,
  normalizeShadows,
  normalizeStops,
  normalizeStrokes,
  unitOr,
} from './normalizePaint'
export {
  normalizeAnim,
  normalizeBorder,
  normalizeDrawParts,
  normalizeFont,
  normalizeIcoSrc,
  normalizeLayout,
  normalizeLineHeight,
  normalizeOutline,
  normalizePad,
  normalizePlacement,
  normalizeRadius,
  normalizeSize,
  normalizeTransition,
  normalizeTxtSrc,
  optionalLen,
} from './normalizePieces'
export { normalizeShape } from './normalizeShape'

const CENTER_ORIGIN = '50% 50%' // 默认变换中心点

// 矢量几何无效时的默认单位矩形
const UNIT_RECT: Twin2dShape = Object.freeze({
  kind: 'rect',
  x: 0,
  y: 0,
  w: 1,
  h: 1,
  rx: 0,
})

/**
 * 归一化变换中心点，空值时回落到中心位置。
 * @param value 原始变换中心点
 */
function originOr(value: unknown): string {
  const text = trimmedString(value)
  return text === '' ? CENTER_ORIGIN : text
}

/**
 * 归一化所有图元类型共有的基础字段。
 * @param raw 原始图元记录
 * @param id 已解析的图元标识
 */
function normalizeBase(
  raw: Record<string, unknown>,
  id: string,
): Twin2dPrimBase {
  return {
    id,
    at: normalizePlacement(raw['at']),
    size: normalizeSize(raw['size']),
    minWidth: optionalLen(raw['minWidth']),
    maxWidth: optionalLen(raw['maxWidth']),
    z: finiteOr(raw['z'], 0),
    opacity: unitOr(raw['opacity'], 1),
    hidden: boolOr(raw['hidden'], false),
    when: normalizeCondition(raw['when']),
    anim: normalizeAnim(raw['anim']),
    transition: normalizeTransition(raw['transition']),
    rotate: finiteOr(raw['rotate'], 0),
    scale: posDim(raw['scale'], 1),
    transformOrigin: originOr(raw['transformOrigin']),
    pointerEvents: oneOf(raw['pointerEvents'], TWIN_2D_POINTER_EVENTS, 'auto'),
    keepUpright: boolOr(raw['keepUpright'], false),
  }
}

/**
 * 归一化盒图元的专属属性及子图元列表。
 * @param base 公共基础属性
 * @param raw 原始图元记录
 * @param depth 当前层深度
 */
function boxPrim(
  base: Twin2dPrimBase,
  raw: Record<string, unknown>,
  depth: number,
): Twin2dBoxPrim {
  return {
    ...base,
    kind: 'box',
    layout: normalizeLayout(raw['layout']),
    fills: normalizeFills(raw['fills']),
    border: normalizeBorder(raw['border']),
    radius: normalizeRadius(raw['radius']),
    shadows: normalizeShadows(raw['shadows']),
    backdropBlur: Math.max(0, finiteOr(raw['backdropBlur'], 0)),
    clip: boolOr(raw['clip'], false),
    cursor: oneOf(raw['cursor'], TWIN_2D_CURSORS, 'default'),
    children: normalizePrims(raw['children'], depth + 1),
  }
}

/**
 * 归一化矢量图元的专属属性。
 * @param base 公共基础属性
 * @param raw 原始图元记录
 */
function vecPrim(
  base: Twin2dPrimBase,
  raw: Record<string, unknown>,
): Twin2dVecPrim {
  return {
    ...base,
    kind: 'vec',
    coord: oneOf(raw['coord'], TWIN_2D_VEC_COORDS, 'unit'),
    shape: normalizeShape(raw['shape']) ?? UNIT_RECT,
    fill: normalizePaint(raw['fill']),
    strokes: normalizeStrokes(raw['strokes']),
    gradients: normalizeGradients(raw['gradients']),
    stretch: boolOr(raw['stretch'], false),
  }
}

/**
 * 归一化图标图元的专属属性。
 * @param base 公共基础属性
 * @param raw 原始图元记录
 */
function icoPrim(
  base: Twin2dPrimBase,
  raw: Record<string, unknown>,
): Twin2dIcoPrim {
  return {
    ...base,
    kind: 'ico',
    src: normalizeIcoSrc(raw['src']),
    color: colorOr(raw['color']),
  }
}

/**
 * 归一化文本图元的专属属性。
 * @param base 公共基础属性
 * @param raw 原始图元记录
 */
function txtPrim(
  base: Twin2dPrimBase,
  raw: Record<string, unknown>,
): Twin2dTxtPrim {
  return {
    ...base,
    kind: 'txt',
    src: normalizeTxtSrc(raw['src']),
    font: normalizeFont(raw['font']),
    lineHeight: normalizeLineHeight(raw['lineHeight']),
    align: oneOf(raw['align'], TWIN_2D_TEXT_ALIGNS, 'start'),
    baseline: oneOf(raw['baseline'], TWIN_2D_TEXT_BASELINES, 'auto'),
    nowrap: boolOr(raw['nowrap'], false),
    ellipsis: boolOr(raw['ellipsis'], false),
    titleAttr: boolOr(raw['titleAttr'], false),
    shadows: normalizeShadows(raw['shadows']),
    outline: normalizeOutline(raw['outline']),
  }
}

/**
 * 归一化单个图元配置，缺少标识或类型无效时返回 null。
 * @param raw 原始图元配置
 * @param depth 当前层深度
 */
export function normalizePrim(raw: unknown, depth: number): Twin2dPrim | null {
  if (!isRecord(raw)) return null
  const id = idOf(raw['id'])
  if (id === '') return null
  const kind = oneOf<Twin2dPrimKind | ''>(raw['kind'], TWIN_2D_PRIM_KINDS, '')
  if (kind === '') return null
  const base = normalizeBase(raw, id)
  switch (kind) {
    case 'box':
      return boxPrim(base, raw, depth)
    case 'vec':
      return vecPrim(base, raw)
    case 'ico':
      return icoPrim(base, raw)
    case 'txt':
      return txtPrim(base, raw)
  }
}

/**
 * 归一化单层图元数组，超过深度上限时截断并按同层标识去重。
 * @param raw 原始图元数组
 * @param depth 当前层深度
 */
export function normalizePrims(raw: unknown, depth: number): Twin2dPrim[] {
  if (depth >= TWIN_2D_MAX_PRIM_DEPTH) return []
  const prims: Twin2dPrim[] = []
  for (const item of toArray(raw)) {
    const prim = normalizePrim(item, depth)
    if (prim !== null) prims.push(prim)
  }
  return uniqueBy(prims, (prim) => prim.id)
}

/**
 * 将位姿与可见性相关的补丁字段写入目标补丁对象。
 * @param raw 原始补丁记录
 * @param patch 目标补丁对象
 */
function applyGeometryPatch(
  raw: Record<string, unknown>,
  patch: Twin2dPrimPatch,
): void {
  if ('at' in raw) patch.at = normalizePlacement(raw['at'])
  if ('size' in raw) patch.size = normalizeSize(raw['size'])
  if ('minWidth' in raw) patch.minWidth = optionalLen(raw['minWidth'])
  if ('maxWidth' in raw) patch.maxWidth = optionalLen(raw['maxWidth'])
  if ('z' in raw) patch.z = finiteOr(raw['z'], 0)
  if ('opacity' in raw) patch.opacity = unitOr(raw['opacity'], 1)
  if ('rotate' in raw) patch.rotate = finiteOr(raw['rotate'], 0)
  if ('scale' in raw) patch.scale = posDim(raw['scale'], 1)
  if ('hidden' in raw) patch.hidden = boolOr(raw['hidden'], false)
}

/**
 * 将条件、动效与交互相关的补丁字段写入目标补丁对象。
 * @param raw 原始补丁记录
 * @param patch 目标补丁对象
 */
function applyBehaviorPatch(
  raw: Record<string, unknown>,
  patch: Twin2dPrimPatch,
): void {
  if ('when' in raw) patch.when = normalizeCondition(raw['when'])
  if ('anim' in raw) patch.anim = normalizeAnim(raw['anim'])
  if ('transition' in raw) {
    patch.transition = normalizeTransition(raw['transition'])
  }
  if ('transformOrigin' in raw) {
    patch.transformOrigin = originOr(raw['transformOrigin'])
  }
  if ('pointerEvents' in raw) {
    patch.pointerEvents = oneOf(
      raw['pointerEvents'],
      TWIN_2D_POINTER_EVENTS,
      'auto',
    )
  }
  if ('keepUpright' in raw) {
    patch.keepUpright = boolOr(raw['keepUpright'], false)
  }
}

/**
 * 将盒图元外观相关的补丁字段写入目标补丁对象。
 * @param raw 原始补丁记录
 * @param patch 目标补丁对象
 */
function applyBoxPatch(
  raw: Record<string, unknown>,
  patch: Twin2dPrimPatch,
): void {
  if ('layout' in raw) patch.layout = normalizeLayout(raw['layout'])
  if ('fills' in raw) patch.fills = normalizeFills(raw['fills'])
  if ('border' in raw) patch.border = normalizeBorder(raw['border'])
  if ('radius' in raw) patch.radius = normalizeRadius(raw['radius'])
  if ('shadows' in raw) patch.shadows = normalizeShadows(raw['shadows'])
  if ('backdropBlur' in raw) {
    patch.backdropBlur = Math.max(0, finiteOr(raw['backdropBlur'], 0))
  }
  if ('clip' in raw) patch.clip = boolOr(raw['clip'], false)
  if ('cursor' in raw) {
    patch.cursor = oneOf(raw['cursor'], TWIN_2D_CURSORS, 'default')
  }
}

/**
 * 将矢量图元相关的补丁字段写入目标补丁对象。
 * @param raw 原始补丁记录
 * @param patch 目标补丁对象
 */
function applyVecPatch(
  raw: Record<string, unknown>,
  patch: Twin2dPrimPatch,
): void {
  if ('coord' in raw) {
    patch.coord = oneOf(raw['coord'], TWIN_2D_VEC_COORDS, 'unit')
  }
  if ('shape' in raw) {
    const shape = normalizeShape(raw['shape'])
    if (shape !== null) patch.shape = shape
  }
  if ('fill' in raw) patch.fill = normalizePaint(raw['fill'])
  if ('strokes' in raw) patch.strokes = normalizeStrokes(raw['strokes'])
  if ('gradients' in raw) patch.gradients = normalizeGradients(raw['gradients'])
  if ('stretch' in raw) patch.stretch = boolOr(raw['stretch'], false)
}

/**
 * 归一化图元补丁中的图标或文本来源字段。
 * @param raw 原始来源配置
 */
function patchSrc(raw: unknown): Twin2dIcoSrc | Twin2dTxtSrc | null {
  if (!isRecord(raw)) return null
  const kind = trimmedString(raw['kind'])
  if (TWIN_2D_TXT_SRC_KINDS.some((item) => item === kind)) {
    return normalizeTxtSrc(raw)
  }
  if (TWIN_2D_ICO_SRC_KINDS.some((item) => item === kind)) {
    return normalizeIcoSrc(raw)
  }
  return null
}

/**
 * 将来源、颜色与字体相关的补丁字段写入目标补丁对象。
 * @param raw 原始补丁记录
 * @param patch 目标补丁对象
 */
function applyTextPatch(
  raw: Record<string, unknown>,
  patch: Twin2dPrimPatch,
): void {
  if ('src' in raw) {
    const src = patchSrc(raw['src'])
    if (src !== null) patch.src = src
  }
  if ('color' in raw) patch.color = colorOr(raw['color'])
  if ('font' in raw) patch.font = normalizeFont(raw['font'])
  if ('lineHeight' in raw) {
    patch.lineHeight = normalizeLineHeight(raw['lineHeight'])
  }
  if ('align' in raw) {
    patch.align = oneOf(raw['align'], TWIN_2D_TEXT_ALIGNS, 'start')
  }
  if ('baseline' in raw) {
    patch.baseline = oneOf(raw['baseline'], TWIN_2D_TEXT_BASELINES, 'auto')
  }
}

/**
 * 将文本排版开关相关的补丁字段写入目标补丁对象。
 * @param raw 原始补丁记录
 * @param patch 目标补丁对象
 */
function applyTextFlagsPatch(
  raw: Record<string, unknown>,
  patch: Twin2dPrimPatch,
): void {
  if ('nowrap' in raw) patch.nowrap = boolOr(raw['nowrap'], false)
  if ('ellipsis' in raw) patch.ellipsis = boolOr(raw['ellipsis'], false)
  if ('titleAttr' in raw) patch.titleAttr = boolOr(raw['titleAttr'], false)
  if ('outline' in raw) patch.outline = normalizeOutline(raw['outline'])
}

/**
 * 归一化图元浅覆盖补丁，仅保留显式提供的合法字段。
 * @param raw 原始补丁配置
 */
export function normalizePrimPatch(raw: unknown): Twin2dPrimPatch {
  const patch: Twin2dPrimPatch = {}
  if (!isRecord(raw)) return patch
  applyGeometryPatch(raw, patch)
  applyBehaviorPatch(raw, patch)
  applyBoxPatch(raw, patch)
  applyVecPatch(raw, patch)
  applyTextPatch(raw, patch)
  applyTextFlagsPatch(raw, patch)
  return patch
}
