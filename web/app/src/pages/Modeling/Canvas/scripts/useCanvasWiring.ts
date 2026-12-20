/** @fileoverview 提供建模画布连线的端口契约匹配、落点解析与连接校验规则。 */
import type {
  ModelingGraph,
  ModelingGraphEdge,
  ModelingOperator,
} from '@dt/contracts'

import type { WireEnd } from './portHits'
import { nodeIdOf, portHitOf } from './portHits'

/** 端口所在方向。 */
type Side = 'in' | 'out'
/** 按算子标识索引的算子定义映射。 */
type Operators = ReadonlyMap<string, ModelingOperator>

/** 连线校验结论及不可连原因说明。 */
export interface WireVerdict {
  ok: boolean
  reason: string
}

/**
 * 查询指定端口的数据契约名称。
 * @param graph 当前建模图
 * @param operators 算子定义映射
 * @param at 目标端口端点
 */
export function contractOf(
  graph: ModelingGraph,
  operators: Operators,
  at: WireEnd,
): string | null {
  const node = graph.nodes.find((item) => item.id === at.node)
  const spec = node === undefined ? undefined : operators.get(node.operator)
  const ports = at.side === 'in' ? spec?.inputs : spec?.outputs
  return ports?.find((item) => item.name === at.port)?.contract ?? null
}

/**
 * 判断指定输入端口是否已被连线占用。
 * @param graph 当前建模图
 * @param at 待检查的端口端点
 */
function isTaken(graph: ModelingGraph, at: WireEnd): boolean {
  if (at.side !== 'in') return false
  return graph.edges.some(
    (edge) => edge.to_node === at.node && edge.to_port === at.port,
  )
}

/**
 * 在目标节点上挑选与起点契约兼容且空闲的端口端点。
 * @param graph 当前建模图
 * @param operators 算子定义映射
 * @param source 连线起点端点
 * @param nodeId 目标节点标识
 */
export function autoEndOf(
  graph: ModelingGraph,
  operators: Operators,
  source: WireEnd,
  nodeId: string,
): WireEnd | null {
  const wanted = contractOf(graph, operators, source)
  const node = graph.nodes.find((item) => item.id === nodeId)
  const spec = node === undefined ? undefined : operators.get(node.operator)
  const side: Side = source.side === 'out' ? 'in' : 'out'
  const ports = (side === 'in' ? spec?.inputs : spec?.outputs) ?? []
  for (const port of ports) {
    const end: WireEnd = { node: nodeId, port: port.name, side }
    if (port.contract === wanted && !isTaken(graph, end)) return end
  }
  return null
}

/**
 * 根据松手位置解析目标连线端点。
 * @param graph 当前建模图
 * @param operators 算子定义映射
 * @param source 连线起点端点
 * @param element 松手时命中的元素
 */
export function dropEndOf(
  graph: ModelingGraph,
  operators: Operators,
  source: WireEnd,
  element: HTMLElement | null,
): WireEnd | null {
  const hit = portHitOf(element)
  if (hit !== null) return hit
  const nodeId = nodeIdOf(element)
  if (nodeId === null || nodeId === source.node) return null
  return autoEndOf(graph, operators, source, nodeId)
}

/**
 * 将一对端点规范化为出口到入口的方向。
 * @param from 起始端点
 * @param to 目标端点
 */
export function orderEnds(
  from: WireEnd,
  to: WireEnd,
): { out: WireEnd; into: WireEnd } | null {
  if (from.side === 'out' && to.side === 'in') return { out: from, into: to }
  if (from.side === 'in' && to.side === 'out') return { out: to, into: from }
  return null
}

/**
 * 校验从输出端口连接到输入端口是否合法。
 * @param graph 当前建模图
 * @param operators 算子定义映射
 * @param out 输出端口端点
 * @param into 输入端口端点
 */
export function verdictOf(
  graph: ModelingGraph,
  operators: Operators,
  out: WireEnd,
  into: WireEnd,
): WireVerdict {
  if (out.node === into.node) return { ok: false, reason: '不能接到自己身上' }
  const source = contractOf(graph, operators, out)
  const target = contractOf(graph, operators, into)
  if (source === null || target === null) {
    return { ok: false, reason: '指定端口不存在' }
  }
  if (source !== target) {
    return { ok: false, reason: '两个端口的数据契约不匹配' }
  }
  if (isTaken(graph, into)) {
    return { ok: false, reason: '当前输入端口已有连线' }
  }
  if (reaches(graph, into.node, out.node)) {
    return { ok: false, reason: '这样连会绕成一个环' }
  }
  return { ok: true, reason: '' }
}

/**
 * 查找指定输入端口当前连接的入边。
 * @param graph 当前建模图
 * @param into 输入端口端点
 */
export function existingIncomingEdge(
  graph: ModelingGraph,
  into: WireEnd,
): ModelingGraphEdge | undefined {
  if (into.side !== 'in') return undefined
  return graph.edges.find(
    (edge) => edge.to_node === into.node && edge.to_port === into.port,
  )
}

/**
 * 校验将输入端口现有连线替换为新上游端口时是否合法。
 * @param graph 当前建模图
 * @param operators 算子定义映射
 * @param out 新的输出端口端点
 * @param into 待替换的输入端口端点
 */
export function replaceVerdictOf(
  graph: ModelingGraph,
  operators: Operators,
  out: WireEnd,
  into: WireEnd,
): WireVerdict {
  const withoutOld: ModelingGraph = {
    ...graph,
    edges: graph.edges.filter(
      (edge) => !(edge.to_node === into.node && edge.to_port === into.port),
    ),
  }
  return verdictOf(withoutOld, operators, out, into)
}

/**
 * 判断目标端口是否可与当前连线起点建立合法连接。
 * @param graph 当前建模图
 * @param operators 算子定义映射
 * @param source 连线起点端点或空值
 * @param target 候选目标端口端点
 */
export function isReachableFrom(
  graph: ModelingGraph,
  operators: Operators,
  source: WireEnd | null,
  target: WireEnd,
): boolean {
  if (source === null) return false
  const ends = orderEnds(source, target)
  if (ends === null) return false
  return verdictOf(graph, operators, ends.out, ends.into).ok
}

/**
 * 根据出口与入口端点构造连线对象。
 * @param out 输出端口端点
 * @param into 输入端口端点
 */
export function edgeOf(out: WireEnd, into: WireEnd): ModelingGraphEdge {
  return {
    id: `${out.node}:${out.port}->${into.node}:${into.port}`,
    from_node: out.node,
    from_port: out.port,
    to_node: into.node,
    to_port: into.port,
  }
}

/**
 * 判断从起始节点沿现有有向边是否可到达目标节点。
 * @param graph 当前建模图
 * @param start 起始节点标识
 * @param target 目标节点标识
 */
function reaches(graph: ModelingGraph, start: string, target: string): boolean {
  const seen = new Set<string>()
  const queue = [start]
  while (queue.length > 0) {
    const current = queue.pop()
    if (current === undefined || seen.has(current)) continue
    if (current === target) return true
    seen.add(current)
    for (const edge of graph.edges) {
      if (edge.from_node === current) queue.push(edge.to_node)
    }
  }
  return false
}
