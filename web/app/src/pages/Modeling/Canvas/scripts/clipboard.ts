/** @fileoverview 画布剪贴板模块，提供节点、内部边及观察器的子图快照构建与跨页面读写。 */
import type {
  ModelingGraphEdge,
  ModelingGraphNode,
  ModelingObservation,
} from '@dt/contracts'
import { isObserverKind } from './observerCatalog'

const STORAGE_KEY = 'dt.modeling.clipboard.v1' // 画布剪贴板存储键

/** 剪贴板载荷，包含复制的节点、内部边及可选观察器。 */
export interface GraphClip {
  nodes: ModelingGraphNode[]
  edges: ModelingGraphEdge[]
  observations?: ModelingObservation[]
}

/**
 * 将未知值规范化为键值对象。
 * @param value 待转换的原始值
 */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * 将未知值规范化为字符串。
 * @param value 待转换的原始值
 */
function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 将未知值规范化为有限数值。
 * @param value 待转换的原始值
 */
function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * 解析并校验单个剪贴板节点。
 * @param raw 原始节点数据
 */
function nodeOf(raw: unknown): ModelingGraphNode | null {
  const item = asRecord(raw)
  const id = asText(item['id'])
  const operator = asText(item['operator'])
  if (id === '' || operator === '') return null
  const at = asRecord(item['position'])
  return {
    id,
    operator,
    alias: asText(item['alias']),
    config: asRecord(item['config']),
    position: { left: asNumber(at['left']), top: asNumber(at['top']) },
  }
}

/**
 * 解析并校验单条剪贴板边。
 * @param raw 原始边数据
 */
function edgeOf(raw: unknown): ModelingGraphEdge | null {
  const item = asRecord(raw)
  const fields = {
    id: asText(item['id']),
    from_node: asText(item['from_node']),
    from_port: asText(item['from_port']),
    to_node: asText(item['to_node']),
    to_port: asText(item['to_port']),
  }
  return Object.values(fields).some((value) => value === '') ? null : fields
}

/**
 * 解析并校验单个观察器对象。
 * @param raw 原始观察器数据
 */
function observationOf(raw: unknown): ModelingObservation | null {
  const item = asRecord(raw)
  const id = asText(item['id'])
  const source = asText(item['source_node'])
  const port = asText(item['source_port'])
  const kind = item['kind']
  const columns = item['columns']
  if (
    !id ||
    !source ||
    !port ||
    !isObserverKind(kind) ||
    !Array.isArray(columns) ||
    !columns.every((key): key is string => typeof key === 'string')
  )
    return null
  const at = asRecord(item['position'])
  return {
    id,
    kind,
    source_node: source,
    source_port: port,
    columns,
    position: { left: asNumber(at['left']), top: asNumber(at['top']) },
  }
}

/**
 * 按选中节点集合构建可复制的剪贴板载荷。
 * @param nodes 当前画布的全部节点
 * @param edges 当前画布的全部边
 * @param nodeIds 选中的节点标识列表
 * @param observations 当前画布的观察器列表
 */
export function clipOf(
  nodes: readonly ModelingGraphNode[],
  edges: readonly ModelingGraphEdge[],
  nodeIds: readonly string[],
  observations: readonly ModelingObservation[] = [],
): GraphClip | null {
  const wanted = new Set(nodeIds)
  const picked = nodes.filter((node) => wanted.has(node.id))
  if (picked.length === 0) return null
  const extras = observations.filter(
    (item) => wanted.has(item.id) && wanted.has(item.source_node),
  )
  return {
    ...(extras.length ? { observations: structuredClone(extras) } : {}),
    nodes: picked.map((node) => structuredClone(node)),
    edges: edges.filter(
      (edge) => wanted.has(edge.from_node) && wanted.has(edge.to_node),
    ),
  }
}

/**
 * 将剪贴板载荷持久化保存，写入失败时忽略异常。
 * @param clip 待写入的剪贴板载荷
 */
export function writeClip(clip: GraphClip): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(clip))
    // eslint-disable-next-line no-empty
  } catch {}
}

/** 读取并校验已保存的剪贴板载荷，无效或不可读时返回 null。 */
export function readClip(): GraphClip | null {
  let raw: string | null = null
  try {
    raw = window.localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
  if (raw === null) return null
  let parsed: unknown = null
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  const bag = asRecord(parsed)
  const nodes = (Array.isArray(bag['nodes']) ? bag['nodes'] : [])
    .map(nodeOf)
    .filter((node): node is ModelingGraphNode => node !== null)
  if (nodes.length === 0) return null
  const edges = (Array.isArray(bag['edges']) ? bag['edges'] : [])
    .map(edgeOf)
    .filter((edge): edge is ModelingGraphEdge => edge !== null)
  const extras: unknown = bag['observations']
  const observations = Array.isArray(extras)
    ? extras.map(observationOf).filter((item) => item !== null)
    : []
  return { nodes, edges, ...(observations.length ? { observations } : {}) }
}
