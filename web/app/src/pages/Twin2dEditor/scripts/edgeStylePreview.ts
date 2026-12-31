/** @fileoverview 连线样式工作台与样式库缩略图的预览场景及视图构造器。 */
import {
  buildEdgeViews,
  clamp,
  normalizeEdges,
  normalizeNodeStyles,
  normalizeNodes,
} from '@dt/twin2d'
import type {
  Pt,
  Twin2dEdge,
  Twin2dEdgeState,
  Twin2dEdgeStyle,
  Twin2dEdgeView,
  Twin2dNode,
  Twin2dNodeStyle,
} from '@dt/twin2d'
import type { ResizablePane } from '@dt/ui'

export const EDGE_PREVIEW_STAGE = { width: 420, height: 240 } as const // 预览舞台设计尺寸

export const EDGE_PREVIEW_NODE_SIZE = { w: 72, h: 40 } as const // 预览演示节点默认宽高

export const EDGE_PREVIEW_ID = 'preview-edge' // 预览连线标识

// 连线样式工作台两栏布局配置
export const TWIN_2D_EDGE_STUDIO_PANES: readonly ResizablePane[] = [
  { id: 'canvas', label: '连线预览', size: 62, minSize: 400 },
  { id: 'inspector', label: '连线属性', size: 38, minSize: 300, maxSize: 520 },
]

/** 典型走线拓扑预设类型。 */
export type Twin2dEdgePreviewLayout = 'diagonal' | 'horizontal' | 'loop'

/** 连线预览拓扑预设配置。 */
export interface Twin2dEdgeLayoutPreset {
  key: Twin2dEdgePreviewLayout
  label: string
  from: Pt
  to: Pt
  fromPort: string
  toPort: string
}

// 默认演示拓扑预设
export const DEFAULT_EDGE_PREVIEW_LAYOUT: Twin2dEdgeLayoutPreset =
  Object.freeze({
    key: 'diagonal',
    label: '错位拐角',
    from: { x: 96, y: 74 },
    to: { x: 324, y: 166 },
    fromPort: 'right',
    toPort: 'left',
  })

// 常用走线拓扑预设列表
export const TWIN_2D_EDGE_PREVIEW_LAYOUTS: readonly Twin2dEdgeLayoutPreset[] =
  Object.freeze([
    DEFAULT_EDGE_PREVIEW_LAYOUT,
    {
      key: 'horizontal',
      label: '水平对连',
      from: { x: 86, y: 120 },
      to: { x: 334, y: 120 },
      fromPort: 'right',
      toPort: 'left',
    },
    {
      key: 'loop',
      label: '折返绕行',
      from: { x: 320, y: 72 },
      to: { x: 100, y: 168 },
      fromPort: 'right',
      toPort: 'left',
    },
  ])

/** 连线预览场景构造入参。 */
export interface Twin2dEdgePreviewInput {
  edgeStyle: Twin2dEdgeStyle
  from: Pt
  to: Pt
  fromPort: string
  toPort: string
  label: string
  active: boolean
  reversed: boolean
}

/** 连线预览场景构造结果。 */
export interface Twin2dEdgePreviewScene {
  nodes: readonly Twin2dNode[]
  nodeStyles: readonly Twin2dNodeStyle[]
  edges: readonly Twin2dEdge[]
  edgeStyles: readonly Twin2dEdgeStyle[]
  states: Readonly<Record<string, Twin2dEdgeState>>
}

const DEMO_NODE_STYLE_ID = 'edge-demo-node' // 演示节点样式标识

// 工作台演示节点样式列表
const DEMO_NODE_STYLES: readonly Twin2dNodeStyle[] = normalizeNodeStyles([
  {
    id: DEMO_NODE_STYLE_ID,
    name: '演示节点',
    size: EDGE_PREVIEW_NODE_SIZE,
    ports: [
      { id: 'left', name: '左', side: 'left', at: { kind: 'perim', t: 0.875 } },
      {
        id: 'right',
        name: '右',
        side: 'right',
        at: { kind: 'perim', t: 0.375 },
      },
      { id: 'top', name: '上', side: 'top', at: { kind: 'perim', t: 0.125 } },
      {
        id: 'bottom',
        name: '下',
        side: 'bottom',
        at: { kind: 'perim', t: 0.625 },
      },
    ],
  },
])

/**
 * 把拖动后的演示节点中心钳位在预览舞台安全边界内。
 * @param pt 原始中心坐标
 */
export function clampEdgePreviewPos(pt: Pt): Pt {
  const halfW = EDGE_PREVIEW_NODE_SIZE.w / 2 + 8
  const halfH = EDGE_PREVIEW_NODE_SIZE.h / 2 + 8
  return {
    x: Math.round(clamp(pt.x, halfW, EDGE_PREVIEW_STAGE.width - halfW)),
    y: Math.round(clamp(pt.y, halfH, EDGE_PREVIEW_STAGE.height - halfH)),
  }
}

/**
 * 构造连线样式工作台的实时预览场景。
 * @param input 当前样式、两端位置与模拟态开关
 */
export function buildEdgeStudioScene(
  input: Twin2dEdgePreviewInput,
): Twin2dEdgePreviewScene {
  const halfW = EDGE_PREVIEW_NODE_SIZE.w / 2
  const halfH = EDGE_PREVIEW_NODE_SIZE.h / 2
  const nodes = normalizeNodes([
    {
      id: 'src',
      styleId: DEMO_NODE_STYLE_ID,
      x: input.from.x - halfW,
      y: input.from.y - halfH,
      label: '源设备',
    },
    {
      id: 'dst',
      styleId: DEMO_NODE_STYLE_ID,
      x: input.to.x - halfW,
      y: input.to.y - halfH,
      label: '目标设备',
    },
  ])
  const edges = normalizeEdges(
    [
      {
        id: EDGE_PREVIEW_ID,
        styleId: input.edgeStyle.id,
        from: { nodeId: 'src', portId: input.fromPort },
        to: { nodeId: 'dst', portId: input.toPort },
        label: input.label,
        labelAt: 0.5,
      },
    ],
    new Set(['src', 'dst']),
  )
  return {
    nodes,
    nodeStyles: DEMO_NODE_STYLES,
    edges,
    edgeStyles: [input.edgeStyle],
    states: {
      [EDGE_PREVIEW_ID]: {
        active: input.active,
        reversed: input.reversed,
        label: input.label,
      },
    },
  }
}

// 缩略图端点节点样式列表
const THUMB_NODE_STYLES: readonly Twin2dNodeStyle[] = normalizeNodeStyles([
  {
    id: 'thumb-pt',
    name: '缩略端点',
    size: { w: 4, h: 4 },
    ports: [
      { id: 'r', name: '右', side: 'right', at: { kind: 'perim', t: 0.375 } },
      { id: 'l', name: '左', side: 'left', at: { kind: 'perim', t: 0.875 } },
    ],
  },
])

// 缩略图演示端点节点列表
const THUMB_NODES: readonly Twin2dNode[] = normalizeNodes([
  { id: 'a', styleId: 'thumb-pt', x: 4, y: 15 },
  { id: 'b', styleId: 'thumb-pt', x: 44, y: 15 },
])

/**
 * 为样式库生成连线缩略视图数据。
 * @param edgeStyle 连线样式
 */
export function buildEdgeStyleThumb(
  edgeStyle: Twin2dEdgeStyle,
): Twin2dEdgeView | null {
  const edges = normalizeEdges(
    [
      {
        id: 'thumb',
        styleId: edgeStyle.id,
        from: { nodeId: 'a', portId: 'r' },
        to: { nodeId: 'b', portId: 'l' },
      },
    ],
    new Set(['a', 'b']),
  )
  return (
    buildEdgeViews({
      edges,
      edgeStyles: [edgeStyle],
      nodes: THUMB_NODES,
      nodeStyles: THUMB_NODE_STYLES,
      states: {},
      flow: { animate: false, speed: 1 },
    })[0] ?? null
  )
}
