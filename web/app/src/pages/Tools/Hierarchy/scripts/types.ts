/** @fileoverview 层级图绘图结果与编辑器内部类型定义。 */
import type {
  HierarchyDocument,
  HierarchyEdge,
  HierarchyNode,
} from '@dt/contracts'

/** 层级图文档类型别名。 */
export type GraphDocument = HierarchyDocument
/** 层级图节点类型别名。 */
export type GraphNode = HierarchyNode
/** 层级图连线类型别名。 */
export type GraphEdge = HierarchyEdge
/** 节点种类。 */
export type NodeKind = GraphNode['kind']
/** 支持的导出文件格式。 */
export type ExportFormat = 'svg' | 'png' | 'pdf' | 'json' | 'xlsx'

/** 层级图校验或绘图问题项。 */
export interface Issue {
  nodeId: string | null
  message: string
}

/** 层级图排版与绘图结果。 */
export interface Drawing {
  svg: string
  width: number
  height: number
  nodeCount: number
  levelCount: number
  rows: { rank: number; row: number; centerY: number; count: number }[]
  warnings: Issue[]
  positions: Record<string, { x: number; y: number; rank: number; row: number }>
}
