/** @fileoverview 观察选择器的时序列、计算图匹配和可用落点。 */
import type {
  ModelingGraph,
  ModelingGraphCheck,
  ModelingObservation,
  ModelingNodeRun,
  ModelingObservationOutput,
} from '@dt/contracts'

import type { CanvasPoint } from './useCanvasViewport'
import type { NodeRect } from './nodeLayout'
import type { FramePreview } from './preview'
import { previewOf } from './preview'
import { recordOf } from './reportBlocks'

/**
 * 将值规范化为键有序的结构以便稳定比较。
 * @param value 待规范化的值
 */
function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonicalValue(item)]),
    )
  return value
}
/**
 * 生成计算节点与拓扑连线的规范化结构指纹。
 * @param graph 建模流程图
 */
export function computationShape(graph: ModelingGraph): string {
  const nodes = graph.nodes
    .map(({ id, operator, config }) =>
      JSON.stringify([id, operator, canonicalValue(config)]),
    )
    .sort()
  const edges = graph.edges
    .map(({ from_node, from_port, to_node, to_port }) =>
      JSON.stringify([from_node, from_port, to_node, to_port]),
    )
    .sort()
  return JSON.stringify([nodes, edges])
}

/**
 * 按目标节点汇总规范化后的入边描述。
 * @param graph 建模流程图
 */
function incomingOf(graph: ModelingGraph): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const edge of graph.edges) {
    const list = map.get(edge.to_node) ?? []
    list.push(JSON.stringify([edge.from_node, edge.from_port, edge.to_port]))
    map.set(edge.to_node, list)
  }
  for (const list of map.values()) list.sort()
  return map
}

/**
 * 生成单个节点的配置与入边指纹。
 * @param node 目标节点
 * @param incoming 该节点的入边描述列表
 */
function nodeSignature(
  node: ModelingGraph['nodes'][number] | undefined,
  incoming: readonly string[],
): string {
  return node === undefined
    ? ''
    : JSON.stringify([node.operator, canonicalValue(node.config), incoming])
}

/**
 * 计算相较基线图已发生变更或受上游传导影响的节点编号集合。
 * @param current 当前建模流程图
 * @param baseline 基线建模流程图
 */
export function staleNodeIdsOf(
  current: ModelingGraph,
  baseline: ModelingGraph | undefined,
): ReadonlySet<string> {
  if (baseline === undefined) return new Set(current.nodes.map((n) => n.id))
  const prevNodes = new Map(baseline.nodes.map((node) => [node.id, node]))
  const currIn = incomingOf(current)
  const prevIn = incomingOf(baseline)
  const stale = new Set<string>()
  for (const node of current.nodes) {
    const prev = prevNodes.get(node.id)
    if (
      nodeSignature(node, currIn.get(node.id) ?? []) !==
      nodeSignature(prev, prevIn.get(node.id) ?? [])
    ) {
      stale.add(node.id)
    }
  }
  const queue = [...stale]
  while (queue.length > 0) {
    const id = queue.pop()
    for (const edge of current.edges) {
      if (edge.from_node !== id || stale.has(edge.to_node)) continue
      stale.add(edge.to_node)
      queue.push(edge.to_node)
    }
  }
  return stale
}

/**
 * 生成单个观察定义的序列化摘要。
 * @param item 观察项定义
 */
function definition(item: ModelingObservation | undefined): string {
  return JSON.stringify(
    item && [item.kind, item.source_node, item.source_port, item.columns],
  )
}

/**
 * 将已有图校验结果中仍匹配的观察问题过滤到当前图。
 * @param checked 先前已校验的图与校验结果
 * @param graph 当前建模流程图
 */
export function matchingObservationCheck(
  checked: { graph: ModelingGraph; result: ModelingGraphCheck },
  graph: ModelingGraph,
): ModelingGraphCheck {
  const issues = (checked.result.observation_issues ?? []).filter((issue) => {
    const current = graph.observations?.find(
      (o) => o.id === issue.observation_id,
    )
    return (
      current &&
      definition(current) ===
        definition(checked.graph.observations?.find((o) => o.id === current.id))
    )
  })
  return { ...checked.result, observation_issues: issues }
}

/**
 * 判断输出预览是否包含时间索引。
 * @param raw 原始预览载荷
 * @param preview 解析后的表格预览
 * @param output 观察输出元信息
 */
function timeIndex(
  raw: Record<string, unknown>,
  preview: FramePreview,
  output: ModelingObservationOutput | undefined,
): boolean | null {
  if (raw['index_head'] === null) return false
  if (preview.indexHead.length) return preview.indexHead.some(Boolean)
  return output?.has_time_index ?? null
}

/**
 * 提取指定输出口的时间索引标识与可用数值列。
 * @param output 观察输出元信息
 * @param detail 节点运行详情
 * @param port 输出端口名称
 */
export function timeColumns(
  output: ModelingObservationOutput | undefined,
  detail: ModelingNodeRun | undefined,
  port: string,
) {
  const raw = recordOf(detail?.preview[port])
  const preview = previewOf(raw)
  if (preview.kind === 'frame') {
    return {
      hasIndex: timeIndex(raw, preview, output),
      columns: preview.columns
        .filter((column) => column.dtype === 'number')
        .map((column) => ({
          key: column.key,
          label: column.name || column.key,
          unit: column.unit,
        })),
    }
  }
  return {
    hasIndex: output?.has_time_index ?? null,
    columns: (output?.columns ?? [])
      .filter((column) => column.dtype === 'number')
      .map((column) => ({
        key: column.key,
        label: column.key,
        unit: column.unit ?? '',
      })),
  }
}

/**
 * 为新增观察卡片计算源节点右下方不重叠的放置坐标。
 * @param sourceId 源节点编号
 * @param nodes 现有卡片矩形区域列表
 * @param fallback 缺省锚点坐标
 */
export function observerPosition(
  sourceId: string,
  nodes: readonly NodeRect[],
  fallback: CanvasPoint,
): CanvasPoint {
  const source = nodes.find((node) => node.id === sourceId) ?? {
    ...fallback,
    height: 180,
  }
  const left = source.left + 48
  let top = source.top + source.height + 52
  for (const node of [...nodes].sort((a, b) => a.top - b.top)) {
    if (
      node.left < left + 352 &&
      node.left + node.width > left &&
      node.top < top + 224 &&
      node.top + node.height > top
    )
      top = node.top + node.height + 40
  }
  return { left, top }
}
