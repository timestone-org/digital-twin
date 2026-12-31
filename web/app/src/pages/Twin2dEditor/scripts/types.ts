/**
 * @fileoverview 2D 孪生编辑器选中状态与五类实体集合名称定义，供大纲、画布拾取与检查器共用。
 */
import type {
  Twin2dEdge,
  Twin2dEdgeStyle,
  Twin2dMark,
  Twin2dNode,
  Twin2dNodeStyle,
} from '@dt/twin2d'

/** 五类可编辑实体集合的类型映射。 */
export interface Twin2dEntityLists {
  nodes: Twin2dNode
  edges: Twin2dEdge
  marks: Twin2dMark
  styles: Twin2dNodeStyle
  edgeStyles: Twin2dEdgeStyle
}

/** 实体集合名称类型。 */
export type Twin2dEntityKind = keyof Twin2dEntityLists

// 五类实体的显示名称映射
export const TWIN_2D_ENTITY_LABELS: Readonly<Record<Twin2dEntityKind, string>> =
  {
    nodes: '节点',
    edges: '连线',
    marks: '标注',
    styles: '节点样式',
    edgeStyles: '连线样式',
  }

/** 当前选中目标联合类型。 */
export type Twin2dSelection =
  { kind: 'canvas' } | { kind: Twin2dEntityKind; id: string }

export const TWIN_2D_SELECT_CANVAS: Twin2dSelection = { kind: 'canvas' } // 画布选中值常量
