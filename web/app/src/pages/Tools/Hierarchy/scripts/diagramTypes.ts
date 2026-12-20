/** @fileoverview 标准图内部几何与走线形状。 */
import type { GraphNode } from './types'
/** 二维坐标点元组。 */
export type Point = [number, number]
/** 一组共用源节点与目标节点的连接关系。 */
export type Group = {
  sources: string[]
  targets: string[]
}
/** 一条正交连接线段定义。 */
export type Segment = {
  group: number
  start: Point
  end: Point
  arrow: boolean
}
/** 节点文字标注的测量尺寸与分行文本。 */
export interface Metrics {
  labelWidth: number
  labelHeight: number
  lines: string[]
}
/** 节点在标准图中的布局位置与所属行列信息。 */
export interface Position extends Metrics {
  x: number
  y: number
  rank: number
  row: number
  labelTop: number
  bottom: number
}
/** 标准图中的单个折返展示行。 */
export interface Row {
  rank: number
  nodes: GraphNode[]
  wrap: number
}
export const MARGIN = 48, // 图纸左右边距
  GAP = 24, // 同行节点水平间距
  TRACK = 12 // 走线通道间距
