/** @fileoverview 提供针对建模图草稿的纯函数编辑操作（撤销压栈、增删节点与边、更新配置、移动、复制粘贴及观察定义管理）。 */
import type {
  ModelingGraph,
  ModelingGraphEdge,
  ModelingGraphNode,
  ModelingObservation,
} from '@dt/contracts'

import type { CanvasPoint } from './useCanvasViewport'

const MAX_HISTORY = 50 // 撤销历史栈保留的最大快照数

/**
 * 将当前图快照压入撤销历史栈并按上限截断。
 *
 * @param history 既有历史快照列表
 * @param current 当前待压栈的图快照
 */
export function pushHistory(
  history: readonly ModelingGraph[],
  current: ModelingGraph,
): ModelingGraph[] {
  return [...history, current].slice(-MAX_HISTORY)
}

/**
 * 在图草稿副本上执行修改并返回新图。
 *
 * @param current 当前建模图
 * @param change 对草稿执行修改的回调
 */
export function advance(
  current: ModelingGraph,
  change: (draft: ModelingGraph) => void,
): ModelingGraph {
  const draft = structuredClone(current)
  change(draft)
  return draft
}

/**
 * 在指定位置向图草稿添加节点并返回新节点 ID。
 *
 * @param draft 目标图草稿
 * @param operator 算子编码
 * @param at 节点放置坐标
 * @param config 节点初始配置
 */
export function pushNode(
  draft: ModelingGraph,
  operator: string,
  at: CanvasPoint,
  config: Record<string, unknown>,
): string {
  const node = newNode(operator, at)
  node.config = config
  draft.nodes.push(node)
  return node.id
}

/**
 * 删除指定节点及其关联连线和观察定义。
 *
 * @param draft 目标图草稿
 * @param ids 待删除节点 ID 列表
 */
export function dropNodes(draft: ModelingGraph, ids: readonly string[]): void {
  const gone = new Set(ids)
  draft.nodes = draft.nodes.filter((item) => !gone.has(item.id))
  draft.edges = draft.edges.filter(
    (edge) => !gone.has(edge.from_node) && !gone.has(edge.to_node),
  )
  if (draft.observations)
    draft.observations = draft.observations.filter(
      (item) => !gone.has(item.id) && !gone.has(item.source_node),
    )
}

/**
 * 删除指定 ID 列表对应的连线。
 *
 * @param draft 目标图草稿
 * @param ids 待删除连线 ID 列表
 */
export function dropEdges(draft: ModelingGraph, ids: readonly string[]): void {
  const gone = new Set(ids)
  draft.edges = draft.edges.filter((edge) => !gone.has(edge.id))
}

/**
 * 更新指定节点的配置对象。
 *
 * @param draft 目标图草稿
 * @param id 目标节点 ID
 * @param config 新的配置对象
 */
export function applyConfig(
  draft: ModelingGraph,
  id: string,
  config: Record<string, unknown>,
): void {
  const node = draft.nodes.find((item) => item.id === id)
  if (node !== undefined) node.config = config
}

/**
 * 更新指定节点的显示名称。
 *
 * @param draft 目标图草稿
 * @param id 目标节点 ID
 * @param alias 新显示名称，空串表示恢复默认名称
 */
export function applyAlias(
  draft: ModelingGraph,
  id: string,
  alias: string,
): void {
  const node = draft.nodes.find((item) => item.id === id)
  if (node !== undefined) node.alias = alias
}

/**
 * 批量更新节点与观察卡片的位置坐标。
 *
 * @param draft 目标图草稿
 * @param moves 节点或观察 ID 到新坐标的映射
 */
export function applyMoves(
  draft: ModelingGraph,
  moves: ReadonlyMap<string, CanvasPoint>,
): void {
  for (const node of [...draft.nodes, ...(draft.observations ?? [])]) {
    const at = moves.get(node.id)
    if (at !== undefined) node.position = { ...at }
  }
}

/**
 * 将一批节点及其内部连线和关联观察卡片按偏移复制到草稿中，返回新增 ID 列表。
 *
 * @param draft 目标图草稿
 * @param nodes 待复制的节点列表
 * @param edges 候选连线列表
 * @param offset 新位置相对原位置的坐标偏移
 * @param observations 待复制的观察定义列表
 */
export function pasteInto(
  draft: ModelingGraph,
  nodes: readonly ModelingGraphNode[],
  edges: readonly ModelingGraphEdge[],
  offset: CanvasPoint,
  observations: readonly ModelingObservation[] = [],
): string[] {
  const remap = new Map<string, string>()
  for (const node of nodes) {
    const copy = structuredClone(node)
    copy.id = newNodeId()
    copy.position = {
      left: node.position.left + offset.left,
      top: node.position.top + offset.top,
    }
    remap.set(node.id, copy.id)
    draft.nodes.push(copy)
  }
  for (const edge of edges) {
    const from = remap.get(edge.from_node)
    const to = remap.get(edge.to_node)
    if (from === undefined || to === undefined) continue
    draft.edges.push({
      id: `${from}:${edge.from_port}->${to}:${edge.to_port}`,
      from_node: from,
      from_port: edge.from_port,
      to_node: to,
      to_port: edge.to_port,
    })
  }
  const added: string[] = []
  for (const item of observations) {
    const source = remap.get(item.source_node)
    if (!source) continue
    added.push(
      putObservation(draft, {
        ...item,
        source_node: source,
        columns: [...item.columns],
        position: {
          left: item.position.left + offset.left,
          top: item.position.top + offset.top,
        },
      }),
    )
  }
  return [...remap.values(), ...added]
}

/**
 * 在图草稿中新增或更新一条观察定义并返回其 ID。
 *
 * @param draft 目标图草稿
 * @param item 观察定义内容
 * @param existingId 待更新的观察 ID，省略时新建
 */
export function putObservation(
  draft: ModelingGraph,
  item: Omit<ModelingObservation, 'id'>,
  existingId?: string,
): string {
  const id = existingId ?? newNodeId()
  draft.format_version = '1.1'
  const entries = draft.observations ?? []
  const next = {
    ...item,
    columns: [...item.columns],
    position: { ...item.position },
    id,
  }
  draft.observations =
    existingId === undefined
      ? [...entries, next]
      : entries.map((entry) => (entry.id === id ? next : entry))
  return id
}

/**
 * 创建带新 ID 的空配置节点对象。
 *
 * @param operator 算子编码
 * @param at 节点放置坐标
 */
function newNode(operator: string, at: CanvasPoint): ModelingGraphNode {
  return { id: newNodeId(), operator, alias: '', config: {}, position: at }
}

/** 生成新的十六进制节点 ID。 */
function newNodeId(): string {
  const bytes = new Uint8Array(8)
  crypto.getRandomValues(bytes)
  return [...bytes].map((item) => item.toString(16).padStart(2, '0')).join('')
}
