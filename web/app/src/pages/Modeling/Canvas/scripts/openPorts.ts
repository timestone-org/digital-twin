/** @fileoverview 计算拉线过程中画布各节点当前可连接的端口集合。 */
import type { ModelingGraph, ModelingOperator } from '@dt/contracts'

import type { WireEnd } from './portHits'
import { isReachableFrom } from './useCanvasWiring'

/**
 * 生成端口在查找表中的唯一键。
 *
 * @param side 端口方向
 * @param name 端口名称
 */
export function portKey(side: 'in' | 'out', name: string): string {
  return `${side}:${name}`
}

/**
 * 计算指定节点上可与起点相连的端口键集合。
 *
 * @param graph 当前建模图
 * @param operators 算子定义映射表
 * @param from 拉线起点端口
 * @param nodeId 目标节点 ID
 */
function openOn(
  graph: ModelingGraph,
  operators: ReadonlyMap<string, ModelingOperator>,
  from: WireEnd,
  nodeId: string,
): Set<string> {
  const node = graph.nodes.find((item) => item.id === nodeId)
  const spec = node === undefined ? undefined : operators.get(node.operator)
  const open = new Set<string>()
  const sides: ['in' | 'out', readonly { name: string }[]][] = [
    ['in', spec?.inputs ?? []],
    ['out', spec?.outputs ?? []],
  ]
  for (const [side, ports] of sides) {
    for (const port of ports) {
      const end: WireEnd = { node: nodeId, port: port.name, side }
      if (isReachableFrom(graph, operators, from, end)) {
        open.add(portKey(side, port.name))
      }
    }
  }
  return open
}

/**
 * 计算图中所有节点当前可接收连线的端口映射表。
 *
 * @param graph 当前建模图
 * @param operators 算子定义映射表
 * @param from 拉线起点端口，未拉线时为 null
 */
export function openPortsOf(
  graph: ModelingGraph,
  operators: ReadonlyMap<string, ModelingOperator>,
  from: WireEnd | null,
): Map<string, ReadonlySet<string>> {
  const table = new Map<string, ReadonlySet<string>>()
  if (from === null) return table
  for (const node of graph.nodes) {
    table.set(node.id, openOn(graph, operators, from, node.id))
  }
  return table
}
