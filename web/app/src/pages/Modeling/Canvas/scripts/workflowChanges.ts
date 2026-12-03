/** @fileoverview 将工作流提案转换为可审阅的节点与端口变更。 */
import type {
  ModelingGraph,
  ModelingGraphEdge,
  ModelingGraphNode,
  ModelingOperator,
} from '@dt/contracts'
import { fieldsOf } from '@/features/modeling-config/scripts/schemaForm'
import type { WorkflowCopilotChange } from './workflowCopilotView'

type Operators = ReadonlyMap<string, ModelingOperator>
type Nodes = ReadonlyMap<string, ModelingGraphNode>

/** 将图参数转换成与对象字段顺序无关的 JSON。 */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, nested: unknown) => {
    if (nested === null || typeof nested !== 'object' || Array.isArray(nested))
      return nested
    return Object.fromEntries(
      Object.entries(nested).sort(([left], [right]) =>
        left.localeCompare(right),
      ),
    )
  })
}

function nodeLabel(node: ModelingGraphNode, operators: Operators): string {
  return node.alias || operators.get(node.operator)?.name || node.operator
}

function valueLabel(value: unknown): string {
  if (value === null || value === undefined || value === '') return '未填写'
  if (typeof value === 'boolean') return value ? '开启' : '关闭'
  const text = typeof value === 'string' ? value : stableJson(value)
  return text.length > 56 ? `${text.slice(0, 55)}…` : text
}

function editsOf(
  base: ModelingGraphNode,
  next: ModelingGraphNode,
  operators: Operators,
): string {
  const changes: string[] = []
  if (base.operator !== next.operator)
    changes.push(
      `更换为 ${operators.get(next.operator)?.name ?? next.operator}`,
    )
  if (base.alias !== next.alias) changes.push('调整名称')
  return [...changes, ...parameterChanges(base, next, operators)].join(' · ')
}

function parameterChanges(
  base: ModelingGraphNode,
  next: ModelingGraphNode,
  operators: Operators,
): string[] {
  const keys = new Set([
    ...Object.keys(base.config),
    ...Object.keys(next.config),
  ])
  const params = [...keys].filter(
    (key) => stableJson(base.config[key]) !== stableJson(next.config[key]),
  )
  if (params.length === 0) return []
  const fields = fieldsOf(operators.get(next.operator)?.config_schema ?? {})
  const labels = new Map(fields.map((field) => [field.key, field.label]))
  const changes = params
    .slice(0, 4)
    .map(
      (key) =>
        `${labels.get(key) ?? key}：${valueLabel(base.config[key])} → ${valueLabel(next.config[key])}`,
    )
  if (params.length > 4) changes.push(`另有 ${params.length - 4} 项参数`)
  return changes
}

function nodeChanges(
  before: Nodes,
  after: Nodes,
  operators: Operators,
): WorkflowCopilotChange[] {
  const changes: WorkflowCopilotChange[] = []
  for (const [id, node] of after) {
    const old = before.get(id)
    const label = nodeLabel(node, operators)
    if (old === undefined) {
      changes.push({ id: `node:${id}`, label, detail: '添加算子', kind: 'add' })
    } else {
      const detail = editsOf(old, node, operators)
      if (detail)
        changes.push({ id: `node:${id}`, label, detail, kind: 'update' })
    }
  }
  for (const [id, node] of before) {
    if (!after.has(id))
      changes.push({
        id: `node:${id}`,
        label: nodeLabel(node, operators),
        detail: '移除算子',
        kind: 'remove',
      })
  }
  return changes
}

function edgeKey(edge: ModelingGraphEdge): string {
  return JSON.stringify([
    edge.from_node,
    edge.from_port,
    edge.to_node,
    edge.to_port,
  ])
}

function edgeName(
  edge: ModelingGraphEdge,
  nodes: Nodes,
  operators: Operators,
): string {
  const source = nodes.get(edge.from_node)
  const destination = nodes.get(edge.to_node)
  const out = source ? nodeLabel(source, operators) : edge.from_node
  const into = destination ? nodeLabel(destination, operators) : edge.to_node
  return `${out} · ${edge.from_port} → ${into} · ${edge.to_port}`
}

function edgeChanges(
  before: ModelingGraph,
  after: ModelingGraph,
  operators: Operators,
): WorkflowCopilotChange[] {
  const old = new Map(before.edges.map((edge) => [edgeKey(edge), edge]))
  const next = new Map(after.edges.map((edge) => [edgeKey(edge), edge]))
  const oldNodes = new Map(before.nodes.map((node) => [node.id, node]))
  const nextNodes = new Map(after.nodes.map((node) => [node.id, node]))
  const changes: WorkflowCopilotChange[] = []
  for (const [key, edge] of old) {
    if (!next.has(key))
      changes.push({
        id: `edge:${key}`,
        label: edgeName(edge, oldNodes, operators),
        detail: '移除连线',
        kind: 'remove',
      })
  }
  for (const [key, edge] of next) {
    if (!old.has(key))
      changes.push({
        id: `edge:${key}`,
        label: edgeName(edge, nextNodes, operators),
        detail: '添加连线',
        kind: 'connect',
      })
  }
  return changes
}

export function workflowChanges(
  before: ModelingGraph,
  after: ModelingGraph,
  operators: Operators,
): WorkflowCopilotChange[] {
  const old = new Map(before.nodes.map((node) => [node.id, node]))
  const next = new Map(after.nodes.map((node) => [node.id, node]))
  return [
    ...nodeChanges(old, next, operators),
    ...edgeChanges(before, after, operators),
  ]
}
