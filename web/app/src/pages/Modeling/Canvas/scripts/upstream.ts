/** @fileoverview 解析节点上游取数台账与实际观测列候选的工具函数。 */
import type {
  ModelingGraph,
  ModelingGraphEdge,
  ModelingNodeRun,
  ModelingOperator,
} from '@dt/contracts'

import { portPreviewsOf } from './preview'

/** 上游取数节点摘要。 */
export interface UpstreamSource {
  nodeId: string
  /** 选中的台账编码。 */
  code: string
  /** 选中的列键列表，空数组表示全部列。 */
  picked: readonly string[]
}

/**
 * 收集指定节点及其全部上游可达节点标识。
 * @param graph 建模工作流图
 * @param nodeId 目标节点标识
 */
export function withAncestorsOf(
  graph: ModelingGraph,
  nodeId: string,
): Set<string> {
  const seen = new Set<string>()
  const queue = [nodeId]
  while (queue.length > 0) {
    const current = queue.pop()
    if (current === undefined || seen.has(current)) continue
    seen.add(current)
    for (const edge of graph.edges) {
      if (edge.to_node === current) queue.push(edge.from_node)
    }
  }
  return seen
}

/**
 * 从未知值中提取字符串数组。
 * @param value 原始配置值
 */
function textList(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

/**
 * 获取指定节点上游（含自身）的取数节点清单。
 * @param graph 建模工作流图
 * @param operators 算子目录映射
 * @param nodeId 目标节点标识；传 null 时覆盖整张图
 */
export function upstreamSourcesFor(
  graph: ModelingGraph,
  operators: ReadonlyMap<string, ModelingOperator>,
  nodeId: string | null,
): UpstreamSource[] {
  const reach = nodeId === null ? null : withAncestorsOf(graph, nodeId)
  return graph.nodes
    .filter((node) => reach === null || reach.has(node.id))
    .filter((node) => operators.get(node.operator)?.category === 'source')
    .map((node) => ({
      nodeId: node.id,
      code:
        typeof node.config['table_code'] === 'string'
          ? node.config['table_code']
          : '',
      picked: textList(node.config['columns']),
    }))
    .filter((source) => source.code !== '')
}

/**
 * 获取指定节点上游涉及的台账编码清单。
 * @param graph 建模工作流图
 * @param operators 算子目录映射
 * @param nodeId 目标节点标识；传 null 时覆盖整张图
 */
export function sourceTablesFor(
  graph: ModelingGraph,
  operators: ReadonlyMap<string, ModelingOperator>,
  nodeId: string | null,
): string[] {
  return [
    ...new Set(
      upstreamSourcesFor(graph, operators, nodeId).map((item) => item.code),
    ),
  ]
}

/** 列选择器候选项。 */
export interface ColumnOption {
  readonly key: string
  readonly name: string
}

/**
 * 读取单条入边上游最近运行摘要中的列候选。
 * @param edge 指向当前节点的连线
 * @param previews 各节点运行结果摘要映射
 */
function edgeObservedColumns(
  edge: ModelingGraphEdge,
  previews: ReadonlyMap<string, ModelingNodeRun>,
): ColumnOption[] {
  const upstream = previews.get(edge.from_node)
  if (upstream === undefined) return []
  const ports = portPreviewsOf(upstream.preview)
  const matched =
    ports.find((item) => item.port === edge.from_port) ??
    ports.find((item) => item.preview.kind === 'frame')
  if (matched?.preview.kind !== 'frame') return []
  return matched.preview.columns
    .filter((column) => column.key !== '')
    .map((column) => ({ key: column.key, name: column.name || column.key }))
}

/**
 * 按列键去重合并两份列候选清单，优先保留主列表顺序与名称。
 * @param primary 优先保留的列清单
 * @param fallback 补充的列清单
 */
export function mergeColumnOptions(
  primary: readonly ColumnOption[],
  fallback: readonly ColumnOption[],
): readonly ColumnOption[] {
  const seen = new Map<string, string>()
  for (const item of [...primary, ...fallback]) {
    if (!seen.has(item.key)) seen.set(item.key, item.name || item.key)
  }
  return [...seen.entries()].map(([key, name]) => ({ key, name }))
}

/**
 * 从直接上游最近运行的帧摘要中提取实际产出的列清单。
 * @param graph 建模工作流图
 * @param previews 各节点运行结果摘要映射
 * @param nodeId 目标节点标识
 */
export function observedColumnsFor(
  graph: ModelingGraph,
  previews: ReadonlyMap<string, ModelingNodeRun> | undefined,
  nodeId: string | null,
): readonly ColumnOption[] {
  if (nodeId === null || previews === undefined || previews.size === 0) {
    return []
  }
  const incoming = graph.edges.filter((edge) => edge.to_node === nodeId)
  return mergeColumnOptions(
    incoming.flatMap((edge) => edgeObservedColumns(edge, previews)),
    [],
  )
}
