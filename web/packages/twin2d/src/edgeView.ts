/**
 * @fileoverview 2D 孪生连线层与端口引脚符号的绘制视图计算模块，生成纯属性描述供渲染层消费。
 */
import {
  TWIN_2D_DEFAULT_FLOW_SPEED,
  TWIN_2D_MAX_FLOW_SPEED,
  TWIN_2D_MIN_FLOW_SPEED,
} from './constants'
import { resolveAccent, sanitizeCssValue } from './cssValue'
import { edgePath } from './edgePath'
import type { EdgePathResult } from './edgePath'
import type { OrthogonalEnd } from './orthogonalObstacles'
import {
  perimTToSide,
  perimeterPoint,
  projectToPerimT,
  sideNormal,
} from './geometry'
import { twin2dOutlinePoint } from './outline'
import {
  svgPaintLayers,
  svgShapeAttrs,
  svgShapeTag,
  svgStrokeAttrs,
} from './paintVec'
import { clamp, finiteOr, uniqueBy } from './sanitize'
import {
  applyNodeTransform,
  centerBoxOf,
  portWorldPos,
  portWorldSide,
} from './transform'
import type { Box, Pt } from './geometry'
import type { Twin2dRouteKind, Twin2dSide } from './kinds'
import type { Twin2dSvgTag } from './paintVec'
import type {
  Twin2dEdge,
  Twin2dEdgeInactive,
  Twin2dEdgeLabelBox,
  Twin2dEdgeMarker,
  Twin2dEdgeStyle,
  Twin2dEndpoint,
  Twin2dNode,
  Twin2dNodeStyle,
  Twin2dPort,
} from './types'
import type { Twin2dBorder, Twin2dRadius, Twin2dStrokePass } from './typesPrim'
import type { FontValue } from '@dt/contracts'

const COORD_DIGITS = 2 // 输出坐标小数位数
const INHERITED_COLOR = 'currentColor' // 继承描边与填充色值
const NO_PAINT = 'none' // 无填充与无描边标记
const FALLBACK_ROUTE: Twin2dRouteKind = 'orthogonal' // 默认回退走线类型
// 出线方向到旋转角度的映射
const SIDE_TURN: Readonly<Record<Twin2dSide, number>> = Object.freeze({
  right: 0,
  bottom: 90,
  left: 180,
  top: 270,
})
const PIN_ID_PREFIX = 'pin' // 引脚符号局部标识前缀
export const TWIN_2D_START_MARKER = 'start' // 起点箭头标记标识
export const TWIN_2D_END_MARKER = 'end' // 终点箭头标记标识
const FALLBACK_OUTLINE_WIDTH = 1 // 空心箭头默认描边宽度
const LABEL_FONT_SIZE = 12 // 标签默认字号
const LABEL_EM_RATIO = 0.62 // 窄字符宽估算系数
const LABEL_WIDE_EM_RATIO = 1 // 宽字符宽估算系数
const WIDE_CODE_POINT = 0x2e80 // 宽字符起始码位
const LABEL_LINE_RATIO = 1.2 // 标签底板行高系数

/** 归一化后的单条连线运行态。 */
export interface Twin2dEdgeState {
  active: boolean
  reversed: boolean
  label: string
}

/** 流动动画控制参数。 */
export interface Twin2dFlowInput {
  animate: boolean
  speed: number
}

/** 单遍连线描边的绘制视图描述。 */
export interface Twin2dEdgeStrokeView {
  id: string
  attrs: Record<string, string>
  flowing: boolean
}

/** 单个 SVG 图元的属性描述。 */
export interface Twin2dEdgePart {
  id: string
  attrs: Record<string, string>
}

/** 连线标签及可选底板的绘制视图描述。 */
export interface Twin2dEdgeLabelView {
  text: string
  attrs: Record<string, string>
  style: Record<string, string>
  box: Record<string, string> | null
}

/** 流动动画周期与位移参数。 */
export interface Twin2dEdgeFlowTiming {
  durationMs: number
  /** 虚线偏移终点值。 */
  dashEnd: number
}

/** 单条连线的完整绘制视图描述。 */
export interface Twin2dEdgeView {
  id: string
  /** 连线强调色表达式。 */
  accent: string
  /** 非活跃状态的整组透明度，活跃时为 null。 */
  opacity: number | null
  /** 流动动画参数，静止时为 null。 */
  flow: Twin2dEdgeFlowTiming | null
  path: string
  strokes: readonly Twin2dEdgeStrokeView[]
  markers: readonly Twin2dEdgePart[]
  label: Twin2dEdgeLabelView | null
}

/** 单个端口引脚符号的绘制视图描述。 */
export interface Twin2dPinView {
  id: string
  tag: Twin2dSvgTag
  transform: string
  layers: readonly Twin2dEdgePart[]
}

/** 连线层视图构建输入参数。 */
export interface Twin2dEdgeLayerInput {
  edges: readonly Twin2dEdge[]
  /** 可用连线样式列表。 */
  edgeStyles: readonly Twin2dEdgeStyle[]
  nodes: readonly Twin2dNode[]
  nodeStyles: readonly Twin2dNodeStyle[]
  /** 按连线标识索引的运行态表。 */
  states: Readonly<Record<string, Twin2dEdgeState>>
  flow: Twin2dFlowInput
}

/** 解析后的连线端点坐标与出线方向。 */
interface EndView {
  point: Pt
  side: Twin2dSide
}

/** 节点实例及其关联样式。 */
interface NodePair {
  node: Twin2dNode
  style: Twin2dNodeStyle
}

// 缺失运行态时的默认连线状态
const DEFAULT_STATE: Twin2dEdgeState = Object.freeze({
  active: true,
  reversed: false,
  label: '',
})

/**
 * 格式化输出坐标数值并去除尾随零。
 * @param value 原始数值
 */
function num(value: number): string {
  return String(Number(finiteOr(value, 0).toFixed(COORD_DIGITS)))
}

/**
 * 计算节点应用旋转后的轴对齐世界包围盒。
 * @param pair 节点与样式对
 */
function worldBoxOf(pair: NodePair): Box {
  const box = centerBoxOf(pair.node, pair.style.size)
  const turned = pair.node.rotate === 90 || pair.node.rotate === 270
  return turned ? { x: box.x, y: box.y, w: box.h, h: box.w } : box
}

/**
 * 合并节点实例与样式的端口列表，实例端口优先。
 * @param pair 节点与样式对
 */
function portsOf(pair: NodePair): Twin2dPort[] {
  return uniqueBy([...pair.node.ports, ...pair.style.ports], (port) => port.id)
}

/**
 * 计算端口对应的连线端点位置与出线方向。
 * @param pair 节点与样式对
 * @param portId 端口标识
 */
function portEnd(pair: NodePair, portId: string): EndView | null {
  const pos = portWorldPos(pair.node, pair.style, portId)
  if (pos === null) return null
  const side = portWorldSide(pair.node, pair.style, portId)
  const marker = portsOf(pair).find((port) => port.id === portId)?.marker
  const reach = marker === undefined || marker === null ? 0 : marker.length
  const normal = sideNormal(side)
  return {
    point: { x: pos.x + normal.x * reach, y: pos.y + normal.y * reach },
    side,
  }
}

/**
 * 解析连线单端的世界落点与出线方向。
 * @param end 端点配置
 * @param pair 节点与样式对
 * @param toward 对端中心参考点
 */
function endOf(end: Twin2dEndpoint, pair: NodePair, toward: Pt): EndView {
  const box = worldBoxOf(pair)
  if (end.t !== null) {
    const own = centerBoxOf(pair.node, pair.style.size)
    const local = twin2dOutlinePoint(
      own,
      pair.style.outline,
      perimeterPoint(own, end.t),
    )
    const point = applyNodeTransform(local.point, pair.node, pair.style.size)
    return { point, side: perimTToSide(projectToPerimT(box, point)) }
  }
  if (end.portId !== '') {
    const port = portEnd(pair, end.portId)
    if (port !== null) return port
  }
  const facing = projectToPerimT(box, toward)
  return {
    point: twin2dOutlinePoint(
      box,
      pair.style.outline,
      perimeterPoint(box, facing),
    ).point,
    side: perimTToSide(facing),
  }
}

/**
 * 按节点标识查找节点及其关联样式。
 * @param nodeId 节点标识
 * @param nodes 节点映射表
 * @param styles 节点样式映射表
 */
function pairOf(
  nodeId: string,
  nodes: ReadonlyMap<string, Twin2dNode>,
  styles: ReadonlyMap<string, Twin2dNodeStyle>,
): NodePair | null {
  const node = nodes.get(nodeId)
  if (node === undefined) return null
  const style = styles.get(node.styleId)
  return style === undefined ? null : { node, style }
}

/**
 * 同时解析连线起点与终点的几何信息与包围盒。
 * @param edge 连线实例
 * @param nodes 节点映射表
 * @param styles 节点样式映射表
 */
function endsOf(
  edge: Twin2dEdge,
  nodes: ReadonlyMap<string, Twin2dNode>,
  styles: ReadonlyMap<string, Twin2dNodeStyle>,
): readonly [OrthogonalEnd, OrthogonalEnd] | null {
  const from = pairOf(edge.from.nodeId, nodes, styles)
  const to = pairOf(edge.to.nodeId, nodes, styles)
  if (from === null || to === null) return null
  const fromBox = worldBoxOf(from)
  const toBox = worldBoxOf(to)
  return [
    { ...endOf(edge.from, from, toBox), box: fromBox },
    { ...endOf(edge.to, to, fromBox), box: toBox },
  ]
}

/**
 * 解析连线最终采用的走线路由类型。
 * @param edge 连线实例
 * @param style 连线样式
 */
function routeOf(edge: Twin2dEdge, style: Twin2dEdgeStyle): Twin2dRouteKind {
  if (edge.route !== 'auto') return edge.route
  return style.route === 'auto' ? FALLBACK_ROUTE : style.route
}

/**
 * 计算虚线图案的完整周期长度。
 * @param dash 虚线段长序列
 */
function dashPeriod(dash: readonly number[]): number {
  const sum = dash.reduce((total, seg) => total + seg, 0)
  return dash.length % 2 === 0 ? sum : sum * 2
}

/**
 * 计算连线流动动画的时长与虚线偏移终点，静止时返回 null。
 * @param style 连线样式
 * @param state 连线运行态
 * @param flow 全局流动动画控制参数
 */
function flowTimingOf(
  style: Twin2dEdgeStyle,
  state: Twin2dEdgeState,
  flow: Twin2dFlowInput,
): Twin2dEdgeFlowTiming | null {
  if (!flow.animate || !style.flow.enabled || !state.active) return null
  const speed = clamp(
    finiteOr(flow.speed, TWIN_2D_DEFAULT_FLOW_SPEED),
    TWIN_2D_MIN_FLOW_SPEED,
    TWIN_2D_MAX_FLOW_SPEED,
  )
  return {
    durationMs: style.flow.durationMs / speed,
    dashEnd: -dashPeriod(style.flow.dash),
  }
}

/**
 * 根据非活跃状态与流动虚线设置生成单遍描边配置。
 * @param pass 原始描边遍配置
 * @param inactive 非活跃态覆盖配置，活跃时为 null
 * @param dash 流动虚线配置，静止时为 null
 */
function passFor(
  pass: Twin2dStrokePass,
  inactive: Twin2dEdgeInactive | null,
  dash: readonly number[] | null,
): Twin2dStrokePass {
  const color =
    inactive !== null && inactive.color !== '' ? inactive.color : pass.color
  const off = inactive !== null && inactive.dashOff
  return { ...pass, color, dash: dash ?? (off ? [] : pass.dash) }
}

/**
 * 构建连线的多遍描边绘制视图列表。
 * @param style 连线样式
 * @param active 是否处于活跃状态
 * @param dash 流动虚线配置，静止时为 null
 */
function strokeViewsOf(
  style: Twin2dEdgeStyle,
  active: boolean,
  dash: readonly number[] | null,
): Twin2dEdgeStrokeView[] {
  const top = style.strokes.length - 1
  return style.strokes.map((pass, order) => ({
    id: pass.id,
    attrs: svgStrokeAttrs(
      passFor(
        pass,
        active ? null : style.inactive,
        order === top ? dash : null,
      ),
    ),
    flowing: dash !== null && order === top,
  }))
}

/**
 * 获取空心端点箭头应跟随的描边线宽。
 * @param strokes 连线描边遍列表
 */
function outlineWidthOf(strokes: readonly Twin2dStrokePass[]): number {
  return strokes[strokes.length - 1]?.width ?? FALLBACK_OUTLINE_WIDTH
}

/**
 * 生成单个端点箭头的 SVG 多边形属性。
 * @param marker 箭头标记配置
 * @param tip 箭头尖端坐标
 * @param from 箭头朝向参考点
 * @param outline 空心箭头的描边宽度
 */
function arrowAttrs(
  marker: Extract<Twin2dEdgeMarker, { kind: 'arrow' }>,
  tip: Pt,
  from: Pt,
  outline: number,
): Record<string, string> {
  const angle = Math.atan2(tip.y - from.y, tip.x - from.x)
  /**
   * 计算箭头单翼端点坐标字符串。
   * @param turn 相对行进方向的偏转角
   */
  const wing = (turn: number): string => {
    const at = angle + turn
    const x = tip.x - Math.cos(at) * marker.size
    const y = tip.y - Math.sin(at) * marker.size
    return `${num(x)},${num(y)}`
  }
  const tail = `${wing(-marker.spread)} ${wing(marker.spread)}`
  const attrs: Record<string, string> = {
    points: `${num(tip.x)},${num(tip.y)} ${tail}`,
    fill: marker.filled ? INHERITED_COLOR : NO_PAINT,
    opacity: String(marker.opacity),
  }
  if (!marker.filled) {
    attrs['stroke'] = INHERITED_COLOR
    attrs['stroke-width'] = num(outline)
  }
  return attrs
}

/**
 * 构建连线起点与终点的标记视图列表。
 * @param style 连线样式
 * @param geom 连线路径计算结果
 */
function markerViewsOf(
  style: Twin2dEdgeStyle,
  geom: EdgePathResult,
): Twin2dEdgePart[] {
  const outline = outlineWidthOf(style.strokes)
  const first = geom.points[0]
  const last = geom.points[geom.points.length - 1]
  const slots = [
    [TWIN_2D_START_MARKER, style.startMarker, geom.startFrom, first],
    [TWIN_2D_END_MARKER, style.endMarker, geom.endFrom, last],
  ] as const
  const views: Twin2dEdgePart[] = []
  for (const [id, marker, from, tip] of slots) {
    if (marker.kind !== 'arrow' || tip === undefined) continue
    views.push({ id, attrs: arrowAttrs(marker, tip, from, outline) })
  }
  return views
}

/**
 * 将标签字体配置转换为 SVG 文本内联样式。
 * @param font 字体配置
 */
function labelFontCss(font: FontValue): Record<string, string> {
  const style: Record<string, string> = {
    fill: sanitizeCssValue(font.color, INHERITED_COLOR),
  }
  const family = sanitizeCssValue(font.family, '')
  if (family !== '') style['font-family'] = family
  style['font-size'] = `${font.size ?? LABEL_FONT_SIZE}px`
  if (font.weight !== undefined) style['font-weight'] = String(font.weight)
  if (font.letterSpacing !== undefined) {
    style['letter-spacing'] = `${font.letterSpacing}px`
  }
  return style
}

/**
 * 计算标签底板圆角半径。
 * @param radius 圆角配置
 * @param height 底板总高度
 */
function labelRadiusOf(radius: Twin2dRadius, height: number): number {
  if (radius === 'pill') return height / 2
  return typeof radius === 'number' ? radius : radius[0]
}

/**
 * 生成标签底板边框的 SVG 描边属性。
 * @param border 边框配置
 */
function labelBorderAttrs(border: Twin2dBorder): Record<string, string> {
  if (border.style === 'none' || border.width <= 0) return {}
  return {
    stroke: sanitizeCssValue(border.color, INHERITED_COLOR),
    'stroke-width': num(border.width),
  }
}

/**
 * 估算标签文本的相对宽度（以字号为单位）。
 * @param text 标签文本
 */
function labelEms(text: string): number {
  let ems = 0
  for (const char of text) {
    const wide = (char.codePointAt(0) ?? 0) >= WIDE_CODE_POINT
    ems += wide ? LABEL_WIDE_EM_RATIO : LABEL_EM_RATIO
  }
  return ems
}

/**
 * 生成标签背景底板的 SVG 矩形属性，无底板时返回 null。
 * @param box 底板配置
 * @param at 标签锚点坐标
 * @param size 标签字号
 * @param text 标签文本
 */
function labelBoxAttrs(
  box: Twin2dEdgeLabelBox | null,
  at: Pt,
  size: number,
  text: string,
): Record<string, string> | null {
  if (box === null) return null
  const [top, right, bottom, left] = box.pad
  const width = labelEms(text) * size + left + right
  const height = size * LABEL_LINE_RATIO + top + bottom
  return {
    x: num(at.x - width / 2),
    y: num(at.y - height / 2),
    width: num(width),
    height: num(height),
    rx: num(labelRadiusOf(box.radius, height)),
    fill: sanitizeCssValue(box.fill, NO_PAINT),
    ...labelBorderAttrs(box.border),
  }
}

/**
 * 构建连线标签绘制视图，文本为空时返回 null。
 * @param style 连线样式
 * @param at 标签锚点坐标
 * @param text 标签文本
 */
function labelViewOf(
  style: Twin2dEdgeStyle,
  at: Pt,
  text: string,
): Twin2dEdgeLabelView | null {
  if (text === '') return null
  const size = style.label.font.size ?? LABEL_FONT_SIZE
  return {
    text,
    attrs: {
      x: num(at.x),
      y: num(at.y),
      'text-anchor': 'middle',
      'dominant-baseline': 'central',
    },
    style: labelFontCss(style.label.font),
    box: labelBoxAttrs(style.label.box, at, size, text),
  }
}

/**
 * 构建单条连线的完整绘制视图对象。
 * @param edge 连线实例
 * @param style 连线样式
 * @param ends 已解析的两端几何信息
 * @param state 连线运行态
 * @param flow 全局流动动画控制参数
 */
function edgeViewOf(
  edge: Twin2dEdge,
  style: Twin2dEdgeStyle,
  ends: readonly [OrthogonalEnd, OrthogonalEnd],
  state: Twin2dEdgeState,
  flow: Twin2dFlowInput,
): Twin2dEdgeView {
  const geom = edgePath({
    start: ends[0].point,
    end: ends[1].point,
    startSide: ends[0].side,
    endSide: ends[1].side,
    endpointBoxes: [ends[0].box, ends[1].box],
    waypoints: edge.waypoints,
    route: routeOf(edge, style),
    radius: style.cornerRadius,
    labelAt: edge.labelAt,
    reversed: state.reversed,
  })
  const timing = flowTimingOf(style, state, flow)
  const dash = timing === null ? null : style.flow.dash
  return {
    id: edge.id,
    accent: resolveAccent(edge.accent, style.accent),
    opacity: state.active ? null : style.inactive.opacity,
    flow: timing,
    path: geom.path,
    strokes: strokeViewsOf(style, state.active, dash),
    markers: markerViewsOf(style, geom),
    label: labelViewOf(style, geom.label, state.label || edge.label),
  }
}

/**
 * 构建整层连线的绘制视图列表，忽略无法解析样式或端点的连线。
 * @param input 连线层绘制输入参数
 */
export function buildEdgeViews(input: Twin2dEdgeLayerInput): Twin2dEdgeView[] {
  const nodes = new Map(input.nodes.map((node) => [node.id, node]))
  const styles = new Map(input.nodeStyles.map((style) => [style.id, style]))
  const edgeStyles = new Map(input.edgeStyles.map((one) => [one.id, one]))
  const views: Twin2dEdgeView[] = []
  for (const edge of input.edges) {
    const style = edgeStyles.get(edge.styleId)
    const ends = endsOf(edge, nodes, styles)
    if (style === undefined || ends === null) continue
    const state = Object.hasOwn(input.states, edge.id)
      ? (input.states[edge.id] ?? DEFAULT_STATE)
      : DEFAULT_STATE
    views.push(edgeViewOf(edge, style, ends, state, input.flow))
  }
  return views
}

/**
 * 构建单个端口引脚符号的绘制视图，无标记时返回 null。
 * @param pair 节点与样式对
 * @param port 端口配置
 */
function pinViewOf(pair: NodePair, port: Twin2dPort): Twin2dPinView | null {
  const marker = port.marker
  if (marker === null) return null
  const pos = portWorldPos(pair.node, pair.style, port.id)
  if (pos === null) return null
  const turn = SIDE_TURN[portWorldSide(pair.node, pair.style, port.id)]
  const shape = svgShapeAttrs(
    marker.shape,
    'unit',
    marker.length,
    marker.length,
  )
  const layers = svgPaintLayers(marker.fill, marker.strokes, [], PIN_ID_PREFIX)
  return {
    id: `${pair.node.id}:${port.id}`,
    tag: svgShapeTag(marker.shape),
    transform: `translate(${num(pos.x)} ${num(pos.y)}) rotate(${turn})`,
    layers: layers.map((layer) => ({
      id: layer.key,
      attrs: { ...shape, ...layer.attrs },
    })),
  }
}

/**
 * 构建所有节点端口引脚符号的绘制视图列表。
 * @param nodes 节点实例列表
 * @param nodeStyles 可用节点样式列表
 */
export function buildPinViews(
  nodes: readonly Twin2dNode[],
  nodeStyles: readonly Twin2dNodeStyle[],
): Twin2dPinView[] {
  const styles = new Map(nodeStyles.map((style) => [style.id, style]))
  const views: Twin2dPinView[] = []
  for (const node of nodes) {
    const style = styles.get(node.styleId)
    if (style === undefined) continue
    for (const port of portsOf({ node, style })) {
      const view = pinViewOf({ node, style }, port)
      if (view !== null) views.push(view)
    }
  }
  return views
}
