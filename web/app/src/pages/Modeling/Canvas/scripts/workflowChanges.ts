/** @fileoverview 将工作流提案转换为可审阅的节点与端口变更。 */
import type {
  ModelingGraph,
  ModelingGraphEdge,
  ModelingGraphNode,
  ModelingOperator,
} from '@dt/contracts'
import { fieldsOf } from '@/features/modeling-config/scripts/schemaForm'
import type { WorkflowCopilotChange } from './workflowCopilotView'

/** 算子标识到定义的只读映射。 */
type Operators = ReadonlyMap<string, ModelingOperator>
/** 节点标识到图节点对象的只读映射。 */
type Nodes = ReadonlyMap<string, ModelingGraphNode>

/**
 * 将任意值序列化为字段顺序稳定的 JSON 字符串。
 * @param value 待序列化的值
 */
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

/**
 * 获取节点在变更摘要中展示的显示名称。
 * @param node 目标图节点
 * @param operators 算子定义映射
 */
function nodeLabel(node: ModelingGraphNode, operators: Operators): string {
  return node.alias || operators.get(node.operator)?.name || node.operator
}

/**
 * 将参数值格式化为适合变更摘要展示的简短文案。
 * @param value 待格式化的参数值
 */
function valueLabel(value: unknown): string {
  if (value === null || value === undefined || value === '') return '未填写'
  if (typeof value === 'boolean') return value ? '开启' : '关闭'
  const text = typeof value === 'string' ? value : stableJson(value)
  return text.length > 56 ? `${text.slice(0, 55)}…` : text
}

/**
 * 生成两个节点版本间的变更说明文本。
 * @param base 变更前的节点
 * @param next 变更后的节点
 * @param operators 算子定义映射
 */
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

/**
 * 对比节点配置并生成可读的参数变更条目列表。
 * @param base 变更前的节点
 * @param next 变更后的节点
 * @param operators 算子定义映射
 */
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

/**
 * 计算前后节点集合之间新增、更新与移除的变更项。
 * @param before 变更前的节点映射
 * @param after 变更后的节点映射
 * @param operators 算子定义映射
 */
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

/**
 * 生成用于比对连线唯一性的序列化键值。
 * @param edge 目标连线
 */
function edgeKey(edge: ModelingGraphEdge): string {
  return JSON.stringify([
    edge.from_node,
    edge.from_port,
    edge.to_node,
    edge.to_port,
  ])
}

/**
 * 生成连线两端节点与端口的可读名称。
 * @param edge 目标连线
 * @param nodes 连线所属图的节点映射
 * @param operators 算子定义映射
 */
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

/**
 * 计算前后工作流图之间新增与移除的连线变更项。
 * @param before 变更前的工作流图
 * @param after 变更后的工作流图
 * @param operators 算子定义映射
 */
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

/**
 * 对比两份工作流图并返回供审阅的节点与连线变更列表。
 * @param before 变更前的工作流图
 * @param after 变更后的工作流图
 * @param operators 算子定义映射
 */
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
