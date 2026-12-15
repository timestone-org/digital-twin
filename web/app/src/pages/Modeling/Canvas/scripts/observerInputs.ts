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

function nodeSignature(
  node: ModelingGraph['nodes'][number] | undefined,
  incoming: readonly string[],
): string {
  return node === undefined
    ? ''
    : JSON.stringify([node.operator, canonicalValue(node.config), incoming])
}

/** 计算相较上次运行已发生配置或上游拓扑变更的节点集合（含全部下游传导）。 */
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

function definition(item: ModelingObservation | undefined): string {
  return JSON.stringify(
    item && [item.kind, item.source_node, item.source_port, item.columns],
  )
}

/** 计算能力可以复用，挂载错误只沿用到相同的观察定义。 */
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

function timeIndex(
  raw: Record<string, unknown>,
  preview: FramePreview,
  output: ModelingObservationOutput | undefined,
): boolean | null {
  if (raw['index_head'] === null) return false
  if (preview.indexHead.length) return preview.indexHead.some(Boolean)
  return output?.has_time_index ?? null
}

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

/** 寻找源卡右下方的空白位置，已有卡片保持原位。 */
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
