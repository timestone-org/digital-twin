/**
 * @fileoverview 预置节点样式与传感器药丸的等比缩放工具及出厂形态工厂。
 */
import { twin2dSensorPill } from './sensors'
import type { Twin2dSensorDef } from './sensors'
import type { Twin2dVecCoord } from '../kinds'
import type {
  Twin2dNodeStyle,
  Twin2dOutline,
  Twin2dPinMarker,
  Twin2dPort,
  Twin2dVariant,
} from '../types'
import type {
  Twin2dBoxPrim,
  Twin2dFill,
  Twin2dIcoPrim,
  Twin2dInset,
  Twin2dLen,
  Twin2dPad,
  Twin2dPlacement,
  Twin2dPrim,
  Twin2dPrimBase,
  Twin2dPrimPatch,
  Twin2dRadius,
  Twin2dRootPatch,
  Twin2dShadow,
  Twin2dShape,
  Twin2dSize,
  Twin2dStrokePass,
  Twin2dTxtPrim,
  Twin2dVecPrim,
} from '../typesPrim'
import type { FontValue } from '@dt/contracts'

export const TWIN_2D_PRESET_SCALE = 0.75 // 预置样式默认出厂缩放比
export const TWIN_2D_PRESET_MIN_FONT_SIZE = 12 // 预置缩放字号下限
export const TWIN_2D_TIP_SCALE = 1.5 // 悬浮卡相对出厂尺度的放大倍数
const TIP_PRIM_ID = 'energy-tip' // 能源源悬浮卡图元标识
const LENGTH_DIGITS = 2 // 缩放长度保留的小数位
const MIN_NODE_SIDE = 1 // 节点盒最小边长

/**
 * 按比例缩放数值并保留固定小数位。
 * @param value 原始数值
 * @param scale 缩放比例
 */
function scaled(value: number, scale: number): number {
  return Number((value * scale).toFixed(LENGTH_DIGITS))
}

/**
 * 按比例缩放绝对长度值，相对单位与关键字保持不变。
 * @param len 长度值
 * @param scale 缩放比例
 */
function scaleLen(len: Twin2dLen, scale: number): Twin2dLen {
  return typeof len === 'number' ? scaled(len, scale) : len
}

/**
 * 按比例缩放可空长度值。
 * @param len 可空长度值
 * @param scale 缩放比例
 */
function scaleLenOrNull(
  len: Twin2dLen | null,
  scale: number,
): Twin2dLen | null {
  return len === null ? null : scaleLen(len, scale)
}

/**
 * 按比例缩放尺寸对象。
 * @param size 尺寸对象
 * @param scale 缩放比例
 */
function scaleSize(size: Twin2dSize, scale: number): Twin2dSize {
  return { w: scaleLen(size.w, scale), h: scaleLen(size.h, scale) }
}

/**
 * 按比例缩放四边内嵌偏移元组。
 * @param inset 四边偏移
 * @param scale 缩放比例
 */
function scaleInset(inset: Twin2dInset, scale: number): Twin2dInset {
  return [
    scaleLen(inset[0], scale),
    scaleLen(inset[1], scale),
    scaleLen(inset[2], scale),
    scaleLen(inset[3], scale),
  ]
}

/**
 * 按比例缩放四边内边距元组。
 * @param pad 四边内边距
 * @param scale 缩放比例
 */
function scalePad(pad: Twin2dPad, scale: number): Twin2dPad {
  return [
    scaled(pad[0], scale),
    scaled(pad[1], scale),
    scaled(pad[2], scale),
    scaled(pad[3], scale),
  ]
}

/**
 * 按比例缩放圆角配置，药丸圆角关键字保持不变。
 * @param radius 圆角配置
 * @param scale 缩放比例
 */
function scaleRadius(radius: Twin2dRadius, scale: number): Twin2dRadius {
  if (typeof radius === 'number') return scaled(radius, scale)
  if (radius === 'pill') return radius
  return [
    scaled(radius[0], scale),
    scaled(radius[1], scale),
    scaled(radius[2], scale),
    scaled(radius[3], scale),
  ]
}

/**
 * 按比例缩放定位配置中的长度分量。
 * @param at 定位配置
 * @param scale 缩放比例
 */
function scalePlacement(
  at: Twin2dPrimBase['at'],
  scale: number,
): Twin2dPrimBase['at'] {
  switch (at.kind) {
    case 'flow':
      return at
    case 'fill':
      return { kind: 'fill', inset: scaleInset(at.inset, scale) }
    case 'abs':
      return {
        ...at,
        left: scaleLenOrNull(at.left, scale),
        right: scaleLenOrNull(at.right, scale),
        top: scaleLenOrNull(at.top, scale),
        bottom: scaleLenOrNull(at.bottom, scale),
      }
    case 'anchor':
      return { ...at, dx: scaled(at.dx, scale), dy: scaled(at.dy, scale) }
    case 'perim':
      return {
        ...at,
        gap: scaled(at.gap, scale),
        dx: scaled(at.dx, scale),
        dy: scaled(at.dy, scale),
      }
  }
}

/**
 * 按比例缩放重复条纹填充中的宽度与间距。
 * @param fill 填充配置
 * @param scale 缩放比例
 */
function scaleFill(fill: Twin2dFill, scale: number): Twin2dFill {
  if (fill.kind !== 'repeat') return fill
  return {
    ...fill,
    width: scaled(fill.width, scale),
    gap: scaled(fill.gap, scale),
  }
}

/**
 * 按比例缩放阴影偏移、模糊与扩散半径。
 * @param shadow 阴影配置
 * @param scale 缩放比例
 */
function scaleShadow(shadow: Twin2dShadow, scale: number): Twin2dShadow {
  return {
    ...shadow,
    x: scaled(shadow.x, scale),
    y: scaled(shadow.y, scale),
    blur: scaled(shadow.blur, scale),
    spread: scaled(shadow.spread, scale),
  }
}

/**
 * 批量缩放阴影配置列表。
 * @param shadows 阴影列表
 * @param scale 缩放比例
 */
function scaleShadows(
  shadows: readonly Twin2dShadow[],
  scale: number,
): readonly Twin2dShadow[] {
  return shadows.map((shadow) => scaleShadow(shadow, scale))
}

/**
 * 按比例缩放容器布局间距与内边距。
 * @param layout 布局配置
 * @param scale 缩放比例
 */
function scaleLayout(
  layout: Twin2dBoxPrim['layout'],
  scale: number,
): Twin2dBoxPrim['layout'] {
  return {
    ...layout,
    gap: scaled(layout.gap, scale),
    pad: scalePad(layout.pad, scale),
  }
}

/**
 * 按比例缩放像素坐标系下的矢量几何尺寸。
 * @param shape 矢量几何配置
 * @param coord 坐标系类型
 * @param scale 缩放比例
 */
function scaleShape(
  shape: Twin2dShape,
  coord: Twin2dVecCoord,
  scale: number,
): Twin2dShape {
  if (coord === 'unit') return shape
  switch (shape.kind) {
    case 'path':
      return shape
    case 'rect':
      return {
        ...shape,
        x: scaled(shape.x, scale),
        y: scaled(shape.y, scale),
        w: scaled(shape.w, scale),
        h: scaled(shape.h, scale),
        rx: scaled(shape.rx, scale),
      }
    case 'ellipse':
      return {
        ...shape,
        cx: scaled(shape.cx, scale),
        cy: scaled(shape.cy, scale),
        rx: scaled(shape.rx, scale),
        ry: scaled(shape.ry, scale),
      }
    case 'line':
      return {
        ...shape,
        x1: scaled(shape.x1, scale),
        y1: scaled(shape.y1, scale),
        x2: scaled(shape.x2, scale),
        y2: scaled(shape.y2, scale),
      }
    case 'poly':
      return {
        ...shape,
        points: shape.points.map(([x, y]) => [
          scaled(x, scale),
          scaled(y, scale),
        ]),
      }
  }
}

/**
 * 按比例缩放描边虚线段长。
 * @param stroke 描边配置
 * @param scale 缩放比例
 */
function scaleStroke(
  stroke: Twin2dStrokePass,
  scale: number,
): Twin2dStrokePass {
  return { ...stroke, dash: stroke.dash.map((seg) => scaled(seg, scale)) }
}

/**
 * 按比例缩放字号并受字号下限保护。
 * @param size 原始字号
 * @param scale 缩放比例
 */
function scaleFontSize(size: number, scale: number): number {
  const floor = Math.min(size, TWIN_2D_PRESET_MIN_FONT_SIZE)
  return Math.max(scaled(size, scale), floor)
}

/**
 * 按比例缩放字体配置中的字号与字距。
 * @param font 字体配置
 * @param scale 缩放比例
 */
function scaleFont(font: FontValue, scale: number): FontValue {
  const out: FontValue = { ...font }
  if (font.size !== undefined) out.size = scaleFontSize(font.size, scale)
  if (font.letterSpacing !== undefined) {
    out.letterSpacing = scaled(font.letterSpacing, scale)
  }
  return out
}

/**
 * 提取并缩放图元基础字段中的长度属性。
 * @param prim 图元基础字段
 * @param scale 缩放比例
 */
function scaleBaseFields(
  prim: Twin2dPrimBase,
  scale: number,
): Pick<Twin2dPrimBase, 'at' | 'size' | 'minWidth' | 'maxWidth'> {
  return {
    at: scalePlacement(prim.at, scale),
    size: scaleSize(prim.size, scale),
    minWidth: scaleLenOrNull(prim.minWidth, scale),
    maxWidth: scaleLenOrNull(prim.maxWidth, scale),
  }
}

/**
 * 缩放容器图元及其子树中的长度属性。
 * @param prim 容器图元
 * @param scale 缩放比例
 */
function scaleBoxPrim(prim: Twin2dBoxPrim, scale: number): Twin2dBoxPrim {
  return {
    ...prim,
    ...scaleBaseFields(prim, scale),
    layout: scaleLayout(prim.layout, scale),
    fills: prim.fills.map((fill) => scaleFill(fill, scale)),
    radius: scaleRadius(prim.radius, scale),
    shadows: scaleShadows(prim.shadows, scale),
    backdropBlur: scaled(prim.backdropBlur, scale),
    children: prim.children.map((child) => scalePrim(child, scale)),
  }
}

/**
 * 缩放矢量图元中的几何与虚线属性。
 * @param prim 矢量图元
 * @param scale 缩放比例
 */
function scaleVecPrim(prim: Twin2dVecPrim, scale: number): Twin2dVecPrim {
  return {
    ...prim,
    ...scaleBaseFields(prim, scale),
    shape: scaleShape(prim.shape, prim.coord, scale),
    strokes: prim.strokes.map((stroke) => scaleStroke(stroke, scale)),
  }
}

/**
 * 缩放图标图元的基础尺寸与定位属性。
 * @param prim 图标图元
 * @param scale 缩放比例
 */
function scaleIcoPrim(prim: Twin2dIcoPrim, scale: number): Twin2dIcoPrim {
  return { ...prim, ...scaleBaseFields(prim, scale) }
}

/**
 * 缩放文本图元中的字体与阴影属性。
 * @param prim 文本图元
 * @param scale 缩放比例
 */
function scaleTxtPrim(prim: Twin2dTxtPrim, scale: number): Twin2dTxtPrim {
  return {
    ...prim,
    ...scaleBaseFields(prim, scale),
    font: scaleFont(prim.font, scale),
    shadows: scaleShadows(prim.shadows, scale),
  }
}

/**
 * 按图元类型分发执行等比缩放。
 * @param prim 待缩放图元
 * @param scale 缩放比例
 */
function scalePrim(prim: Twin2dPrim, scale: number): Twin2dPrim {
  switch (prim.kind) {
    case 'box':
      return scaleBoxPrim(prim, scale)
    case 'vec':
      return scaleVecPrim(prim, scale)
    case 'ico':
      return scaleIcoPrim(prim, scale)
    case 'txt':
      return scaleTxtPrim(prim, scale)
  }
}

/**
 * 原地缩放图元补丁中的基础长度字段。
 * @param patch 图元补丁
 * @param scale 缩放比例
 */
function applyBasePatchScale(patch: Twin2dPrimPatch, scale: number): void {
  if (patch.at !== undefined) patch.at = scalePlacement(patch.at, scale)
  if (patch.size !== undefined) patch.size = scaleSize(patch.size, scale)
  if (patch.minWidth !== undefined) {
    patch.minWidth = scaleLenOrNull(patch.minWidth, scale)
  }
  if (patch.maxWidth !== undefined) {
    patch.maxWidth = scaleLenOrNull(patch.maxWidth, scale)
  }
}

/**
 * 原地缩放图元补丁中的容器布局与装饰长度字段。
 * @param patch 图元补丁
 * @param scale 缩放比例
 */
function applyBoxPatchScale(patch: Twin2dPrimPatch, scale: number): void {
  if (patch.layout !== undefined) {
    patch.layout = scaleLayout(patch.layout, scale)
  }
  if (patch.fills !== undefined) {
    patch.fills = patch.fills.map((fill) => scaleFill(fill, scale))
  }
  if (patch.radius !== undefined) {
    patch.radius = scaleRadius(patch.radius, scale)
  }
  if (patch.shadows !== undefined) {
    patch.shadows = scaleShadows(patch.shadows, scale)
  }
  if (patch.backdropBlur !== undefined) {
    patch.backdropBlur = scaled(patch.backdropBlur, scale)
  }
}

/**
 * 原地缩放图元补丁中的矢量与文本属性。
 * @param patch 图元补丁
 * @param coord 目标矢量图元的坐标系类型
 * @param scale 缩放比例
 */
function applyLeafPatchScale(
  patch: Twin2dPrimPatch,
  coord: Twin2dVecCoord,
  scale: number,
): void {
  if (patch.shape !== undefined) {
    patch.shape = scaleShape(patch.shape, patch.coord ?? coord, scale)
  }
  if (patch.strokes !== undefined) {
    patch.strokes = patch.strokes.map((stroke) => scaleStroke(stroke, scale))
  }
  if (patch.font !== undefined) patch.font = scaleFont(patch.font, scale)
}

/**
 * 缩放单条图元浅覆盖补丁。
 * @param patch 图元补丁
 * @param coord 目标矢量图元的坐标系类型
 * @param scale 缩放比例
 */
function scalePrimPatch(
  patch: Twin2dPrimPatch,
  coord: Twin2dVecCoord,
  scale: number,
): Twin2dPrimPatch {
  const out: Twin2dPrimPatch = { ...patch }
  applyBasePatchScale(out, scale)
  applyBoxPatchScale(out, scale)
  applyLeafPatchScale(out, coord, scale)
  return out
}

/**
 * 缩放节点根覆盖中的抬升量与阴影长度。
 * @param root 节点根覆盖配置
 * @param scale 缩放比例
 */
function scaleRootPatch(root: Twin2dRootPatch, scale: number): Twin2dRootPatch {
  const out: Twin2dRootPatch = { ...root }
  if (root.lift !== undefined) out.lift = scaled(root.lift, scale)
  if (root.shadows !== undefined) {
    out.shadows = scaleShadows(root.shadows, scale)
  }
  return out
}

/**
 * 缩放单条样式变体及其补丁。
 * @param variant 样式变体
 * @param coords 图元标识到矢量坐标系的映射表
 * @param scale 缩放比例
 */
function scaleVariant(
  variant: Twin2dVariant,
  coords: ReadonlyMap<string, Twin2dVecCoord>,
  scale: number,
): Twin2dVariant {
  const patch: Record<string, Twin2dPrimPatch> = {}
  for (const [id, one] of Object.entries(variant.patch)) {
    patch[id] = scalePrimPatch(one, coords.get(id) ?? 'px', scale)
  }
  return {
    ...variant,
    patch,
    rootPatch: scaleRootPatch(variant.rootPatch, scale),
  }
}

/**
 * 缩放端口引脚标记的长度与虚线配置。
 * @param marker 引脚标记配置
 * @param scale 缩放比例
 */
function scalePinMarker(
  marker: Twin2dPinMarker,
  scale: number,
): Twin2dPinMarker {
  return {
    ...marker,
    strokes: marker.strokes.map((stroke) => scaleStroke(stroke, scale)),
    length: scaled(marker.length, scale),
  }
}

/**
 * 缩放连接端口中的引脚标记。
 * @param port 连接端口配置
 * @param scale 缩放比例
 */
function scalePort(port: Twin2dPort, scale: number): Twin2dPort {
  if (port.marker === null) return port
  return { ...port, marker: scalePinMarker(port.marker, scale) }
}

/**
 * 缩放节点外轮廓圆角半径。
 * @param outline 节点外轮廓配置
 * @param scale 缩放比例
 */
function scaleOutline(outline: Twin2dOutline, scale: number): Twin2dOutline {
  return { ...outline, r: scaled(outline.r, scale) }
}

/**
 * 缩放节点盒边长并取正整数。
 * @param side 原始边长
 * @param scale 缩放比例
 */
function scaleNodeSide(side: number, scale: number): number {
  return Math.max(MIN_NODE_SIDE, Math.round(side * scale))
}

/**
 * 递归收集图元树中所有矢量图元的坐标系类型映射。
 * @param prims 图元列表
 * @param into 结果映射表
 */
function vecCoordsOf(
  prims: readonly Twin2dPrim[],
  into: Map<string, Twin2dVecCoord>,
): Map<string, Twin2dVecCoord> {
  for (const prim of prims) {
    if (prim.kind === 'vec') into.set(prim.id, prim.coord)
    if (prim.kind === 'box') vecCoordsOf(prim.children, into)
  }
  return into
}

/**
 * 对节点样式中的长度类属性执行整体等比缩放。
 * @param style 原始节点样式
 * @param scale 缩放比例
 */
export function twin2dScaleNodeStyle(
  style: Twin2dNodeStyle,
  scale: number,
): Twin2dNodeStyle {
  const coords = vecCoordsOf(style.prims, new Map<string, Twin2dVecCoord>())
  return {
    ...style,
    size: {
      w: scaleNodeSide(style.size.w, scale),
      h: scaleNodeSide(style.size.h, scale),
    },
    outline: scaleOutline(style.outline, scale),
    prims: style.prims.map((prim) => scalePrim(prim, scale)),
    ports: style.ports.map((port) => scalePort(port, scale)),
    variants: style.variants.map((one) => scaleVariant(one, coords, scale)),
  }
}

/**
 * 递归收集指定图元及其子树中的全部图元标识。
 * @param prim 根图元
 * @param into 结果集合
 */
function primIdsOf(prim: Twin2dPrim, into: Set<string>): Set<string> {
  into.add(prim.id)
  if (prim.kind === 'box') {
    for (const child of prim.children) primIdsOf(child, into)
  }
  return into
}

/**
 * 等比缩放指定顶层图元子树及指向该子树的变体补丁。
 * @param style 节点样式
 * @param primId 顶层图元标识
 * @param scale 缩放比例
 */
export function twin2dScalePrimTree(
  style: Twin2dNodeStyle,
  primId: string,
  scale: number,
): Twin2dNodeStyle {
  const target = style.prims.find((prim) => prim.id === primId)
  if (target === undefined) return style
  const ids = primIdsOf(target, new Set<string>())
  const coords = vecCoordsOf([target], new Map<string, Twin2dVecCoord>())
  const variants = style.variants.map((variant): Twin2dVariant => {
    const patch: Record<string, Twin2dPrimPatch> = {}
    for (const [id, one] of Object.entries(variant.patch)) {
      patch[id] = ids.has(id)
        ? scalePrimPatch(one, coords.get(id) ?? 'px', scale)
        : one
    }
    return { ...variant, patch }
  })
  return {
    ...style,
    prims: style.prims.map((prim) =>
      prim.id === primId ? scalePrim(prim, scale) : prim,
    ),
    variants,
  }
}

/**
 * 生成节点样式的出厂缩放形态并放大悬浮卡图元。
 * @param style 原始节点样式
 */
export function twin2dShipNodeStyle(style: Twin2dNodeStyle): Twin2dNodeStyle {
  return twin2dScalePrimTree(
    twin2dScaleNodeStyle(style, TWIN_2D_PRESET_SCALE),
    TIP_PRIM_ID,
    TWIN_2D_TIP_SCALE,
  )
}

/**
 * 构建按出厂比例缩放且保留调用方定位的传感器药丸图元。
 * @param def 传感器定义
 * @param at 药丸定位方式
 * @param idPrefix 内部图元标识前缀
 */
export function twin2dShippedSensorPill(
  def: Twin2dSensorDef,
  at: Twin2dPlacement,
  idPrefix: string,
): Twin2dBoxPrim {
  const pill = twin2dSensorPill(def, at, idPrefix)
  return { ...scaleBoxPrim(pill, TWIN_2D_PRESET_SCALE), at }
}
