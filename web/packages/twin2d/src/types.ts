/**
 * @fileoverview 2D 孪生文档契约类型，定义画布、槽位、变体、端口、节点/连线样式及实例结构。
 */
import type {
  Twin2dBackgroundFit,
  Twin2dBadgeShape,
  Twin2dDefaultStatus,
  Twin2dEdgeRoute,
  Twin2dLabelPos,
  Twin2dMarkAlignH,
  Twin2dMarkAlignV,
  Twin2dMarkKind,
  Twin2dMarkLabelPos,
  Twin2dMarkZOrder,
  Twin2dNodeRotation,
  Twin2dOutlineKind,
  Twin2dPattern,
  Twin2dPortDir,
  Twin2dPortSide,
  Twin2dSlotKind,
  Twin2dStatus,
  Twin2dValueFormat,
} from './kinds'
import type {
  Twin2dBorder,
  Twin2dCondition,
  Twin2dExpr,
  Twin2dPad,
  Twin2dPaint,
  Twin2dPrim,
  Twin2dPrimPatch,
  Twin2dRadius,
  Twin2dRootPatch,
  Twin2dShape,
  Twin2dStrokePass,
} from './typesPrim'
import type { BindingDataType, FontValue } from '@dt/contracts'

/** 画布坐标系与背景、底纹配置。 */
export interface Twin2dCanvas {
  width: number
  height: number
  grid: number
  showGrid: boolean
  /** 背景地址或 CSS 背景简写值。 */
  background: string
  backgroundFit: Twin2dBackgroundFit
  pattern: Twin2dPattern
  patternColor: string
  patternGap: number
  patternWidth: number
}

/** 槽位读数定义、格式口径与占位符配置。 */
export interface Twin2dSlot {
  key: string
  label: string
  kind: Twin2dSlotKind
  dataType: BindingDataType
  unit: string
  /** 固定小数位数，null 表示自动精度。 */
  precision: number | null
  /** 读数格式化模式。 */
  format: Twin2dValueFormat
  /** 数值字符串到展示文案的映射表。 */
  enumMap: Record<string, string>
  /** 空值占位符。 */
  placeholder: string
  primary: boolean
  /** 派生槽位的计算表达式，非派生槽为 null。 */
  expr: Twin2dExpr | null
}

/** 条件命中后按图元 id 应用的变体补丁。 */
export interface Twin2dVariant {
  id: string
  when: Twin2dCondition
  patch: Record<string, Twin2dPrimPatch>
  rootPatch: Twin2dRootPatch
}

/** 引脚符号：一个受限的 vec，必须带线宽与颜色。 */
export interface Twin2dPinMarker {
  shape: Twin2dShape
  strokes: readonly Twin2dStrokePass[]
  fill: Twin2dPaint
  /** 沿 `side` 方向伸出多长（设计像素）。 */
  length: number
}

/** 引脚落点：周长参数或本节点盒内的 0..1 归一坐标。 */
export type Twin2dPortAt =
  { kind: 'perim'; t: number } | { kind: 'xy'; x: number; y: number }

/** 一个端口（引脚）：连线按 `id` 挂。 */
export interface Twin2dPort {
  id: string
  /** 引脚名：1 / 2 / A / K / VCC / GND。 */
  name: string
  at: Twin2dPortAt
  dir: Twin2dPortDir
  /** 端口出线方向。 */
  side: Twin2dPortSide
  showName: boolean
  marker: Twin2dPinMarker | null
}

/** 节点在画布上的整数尺寸（设计坐标）。 */
export interface Twin2dNodeSize {
  w: number
  h: number
}

/** 节点外缘轮廓配置，用于端口与连线端点贴边计算。 */
export interface Twin2dOutline {
  kind: Twin2dOutlineKind
  /** 圆角矩形外缘的圆角半径。 */
  r: number
}

/** 节点样式定义，包含图元树、端口、槽位与变体集合。 */
export interface Twin2dNodeStyle {
  id: string
  name: string
  /** 调色板分类名。 */
  category: string
  accent: string
  /** 默认节点状态。 */
  defaultStatus: Twin2dDefaultStatus
  /** 初始默认尺寸。 */
  size: Twin2dNodeSize
  /** 节点外缘轮廓形状。 */
  outline: Twin2dOutline
  prims: readonly Twin2dPrim[]
  ports: readonly Twin2dPort[]
  slots: readonly Twin2dSlot[]
  variants: readonly Twin2dVariant[]
}

/** 连线端点标记：末端箭头或没有。 */
export type Twin2dEdgeMarker =
  | { kind: 'none' }
  | {
      kind: 'arrow'
      size: number
      /** 张开半角，弧度。 */
      spread: number
      filled: boolean
      opacity: number
    }

/** 连线流动动画配置。 */
export interface Twin2dEdgeFlow {
  enabled: boolean
  dash: readonly number[]
  durationMs: number
}

/** 非活跃边的画法；`color` 为空串时沿用边色。 */
export interface Twin2dEdgeInactive {
  opacity: number
  /** 真 = 虚线拉直成实线。 */
  dashOff: boolean
  color: string
}

/** 连线标签底板。 */
export interface Twin2dEdgeLabelBox {
  fill: string
  border: Twin2dBorder
  radius: Twin2dRadius
  pad: Twin2dPad
}

/** 连线标签的排版；`box` 为 null 时不画底板。 */
export interface Twin2dEdgeLabel {
  font: FontValue
  box: Twin2dEdgeLabelBox | null
}

/** 一个连线样式。 */
export interface Twin2dEdgeStyle {
  id: string
  name: string
  accent: string
  /** 多遍描边，从下往上：宽底窄芯 = 双线，单遍大 width = 母线。 */
  strokes: readonly Twin2dStrokePass[]
  route: Twin2dEdgeRoute
  /** 圆角折线的拐角半径。 */
  cornerRadius: number
  startMarker: Twin2dEdgeMarker
  endMarker: Twin2dEdgeMarker
  flow: Twin2dEdgeFlow
  inactive: Twin2dEdgeInactive
  label: Twin2dEdgeLabel
}

/** 节点实例定义。 */
export interface Twin2dNode {
  id: string
  styleId: string
  x: number
  y: number
  w: number
  h: number
  rotate: Twin2dNodeRotation
  flipX: boolean
  flipY: boolean
  label: string
  labelPos: Twin2dLabelPos
  /** 静态状态，空串表示跟随样式默认状态。 */
  status: Twin2dStatus | ''
  /** 节点强调色，空串表示跟随样式强调色。 */
  accent: string
  badge: string
  badgeColor: string
  badgeShape: Twin2dBadgeShape
  /** 节点自定义标签键值对。 */
  tags: Record<string, string>
  /** 追加槽位。 */
  slots: readonly Twin2dSlot[]
  /** 追加图元。 */
  layers: readonly Twin2dPrim[]
  /** 按图元 id 覆盖样式里的图元。 */
  patch: Record<string, Twin2dPrimPatch>
  /** 追加或按 id 覆盖样式里的端口。 */
  ports: readonly Twin2dPort[]
}

/** 连线端点配置。 */
export interface Twin2dEndpoint {
  nodeId: string
  portId: string
  t: number | null
}

/** 画布上的一个拐点。 */
export interface Twin2dWaypoint {
  x: number
  y: number
}

/** 一条连线实例。 */
export interface Twin2dEdge {
  id: string
  styleId: string
  from: Twin2dEndpoint
  to: Twin2dEndpoint
  route: Twin2dEdgeRoute
  waypoints: readonly Twin2dWaypoint[]
  accent: string
  label: string
  /** 标签沿折线弧长的位置比例。 */
  labelAt: number
}

/** 一条标注。`rect` 用 `w/h`，`line` 用 `x2/y2`，`text` 只用 `text`。 */
export interface Twin2dMark {
  id: string
  kind: Twin2dMarkKind
  x: number
  y: number
  w: number
  h: number
  x2: number
  y2: number
  text: string
  font: FontValue
  labelPos: Twin2dMarkLabelPos
  labelAlignH: Twin2dMarkAlignH
  labelAlignV: Twin2dMarkAlignV
  stroke: string
  fill: string
  strokeWidth: number
  strokeDash: boolean
  opacity: number
  zOrder: Twin2dMarkZOrder
  /** 是否启用不随舞台缩放的固定描边宽度。 */
  nonScalingStroke: boolean
}

/** 一份 2D 孪生文档。 */
export interface Twin2dConfig {
  version: number
  canvas: Twin2dCanvas
  /** 用户新建或改过的节点样式；未出现在这里的 id 落回预置库。 */
  styles: readonly Twin2dNodeStyle[]
  edgeStyles: readonly Twin2dEdgeStyle[]
  nodes: readonly Twin2dNode[]
  edges: readonly Twin2dEdge[]
  marks: readonly Twin2dMark[]
}
