/** @fileoverview 层级图文档的纯编辑与内容摘要操作。 */
import { validate } from './graph'
import type { GraphDocument, GraphNode, NodeKind } from './types'

/**
 * 深拷贝层级图文档。
 * @param document 待拷贝的层级图文档
 */
export function clone(document: GraphDocument): GraphDocument {
  return structuredClone(document)
}

/**
 * 创建空白层级图文档。
 * @param title 文档标题
 */
export function blank(title: string): GraphDocument {
  return {
    schemaVersion: 1,
    templateId: 'case-v1',
    title,
    paper: { width: 1516 },
    nodes: [],
    edges: [],
    viewport: { x: 50, y: 40, zoom: 1 },
  }
}

/**
 * 在指定位置插入新节点并返回校验后的文档。
 * @param document 当前层级图文档
 * @param kind 节点类型
 * @param position 期望放置位置
 * @param id 新节点标识
 */
export function insertNode(
  document: GraphDocument,
  kind: NodeKind,
  position: GraphNode['position'],
  id: string,
): GraphDocument {
  const result = clone(document)
  const prefix = kind === 'meter' ? 'N-' : 'J-'
  let index = 1
  while (
    result.nodes.some(
      (node) => node.code === prefix + String(index).padStart(3, '0'),
    )
  )
    index++
  let slot = 0
  const location = { ...position }
  while (
    result.nodes.some(
      (node) =>
        Math.abs(node.position.x - location.x) < 220 &&
        Math.abs(node.position.y - location.y) < 160,
    )
  ) {
    slot++
    location.x = position.x + (slot % 3) * 240
    location.y = position.y + Math.floor(slot / 3) * 180
  }
  result.nodes.push({
    id,
    kind,
    code: prefix + String(index).padStart(3, '0'),
    name: kind === 'meter' ? '新计量节点' : '新汇流点',
    parameter: kind === 'meter' ? '1.0级' : '',
    order: Math.min(
      99999,
      Math.max(0, ...result.nodes.map((node) => node.order)) + 1,
    ),
    position: location,
  })
  return validate(result)
}
/**
 * 在两个节点间添加连线并返回校验后的文档。
 * @param document 当前层级图文档
 * @param source 起始节点标识
 * @param target 目标节点标识
 * @param id 新连线标识
 */
export function connectNodes(
  document: GraphDocument,
  source: string,
  target: string,
  id: string,
): GraphDocument {
  return validate({
    ...clone(document),
    edges: [...document.edges, { id, source, target }],
  })
}

/**
 * 删除选中的节点、相关连线及指定连线。
 * @param document 当前层级图文档
 * @param ids 待删除节点标识列表
 * @param edgeId 待删除连线标识
 */
export function removeSelection(
  document: GraphDocument,
  ids: readonly string[],
  edgeId: string,
): GraphDocument {
  const selected = new Set(ids)
  return {
    ...clone(document),
    nodes: document.nodes.filter((node) => !selected.has(node.id)),
    edges: document.edges.filter(
      (edge) =>
        edge.id !== edgeId &&
        !selected.has(edge.source) &&
        !selected.has(edge.target),
    ),
  }
}

/**
 * 批量更新节点位置并返回校验后的文档。
 * @param document 当前层级图文档
 * @param positions 节点标识与新位置列表
 */
export function moveNodes(
  document: GraphDocument,
  positions: readonly Pick<GraphNode, 'id' | 'position'>[],
): GraphDocument {
  const byId = new Map(positions.map((node) => [node.id, node.position]))
  return validate({
    ...clone(document),
    nodes: document.nodes.map((node) => ({
      ...node,
      position: byId.get(node.id) ?? node.position,
    })),
  })
}

/**
 * 计算用于判断内容是否变化的文档签名（忽略视口变化）。
 * @param document 待计算签名的层级图文档
 */
export function signature(document: GraphDocument | null): string {
  if (!document) return ''
  return JSON.stringify([
    document.schemaVersion,
    document.templateId,
    document.title,
    document.paper.width,
    document.nodes.map((node) => [
      node.id,
      node.kind,
      node.code,
      node.name,
      node.parameter,
      node.order,
      node.position.x,
      node.position.y,
    ]),
    document.edges.map((edge) => [edge.id, edge.source, edge.target]),
  ])
}

/**
 * 计算用于判断绘图内容是否变化的文档签名。
 * @param document 待计算签名的层级图文档
 */
export function drawingSignature(document: GraphDocument | null): string {
  if (!document) return ''
  return JSON.stringify([
    document.title,
    document.paper.width,
    document.nodes.map((node) => [
      node.id,
      node.kind,
      node.code,
      node.name,
      node.parameter,
      node.order,
    ]),
    document.edges.map((edge) => [edge.id, edge.source, edge.target]),
  ])
}
