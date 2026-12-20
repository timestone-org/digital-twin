/** @fileoverview 2D 孪生图连线、端点与拐点的归一化处理。 */
import { TWIN_2D_EDGE_ROUTES } from './kinds'
import {
  clamp,
  finiteOr,
  idOf,
  isRecord,
  oneOf,
  toArray,
  toFiniteNumber,
  trimmedString,
  uniqueBy,
} from './sanitize'
import type { Twin2dEdge, Twin2dEndpoint, Twin2dWaypoint } from './types'

const DEFAULT_LABEL_AT = 0.5 // 连线标签默认相对位置

/**
 * 归一化单个连线端点，目标节点不存在时返回 null。
 * @param raw 原始端点配置
 * @param nodeIds 有效节点标识集合
 */
export function normalizeEndpoint(
  raw: unknown,
  nodeIds: ReadonlySet<string>,
): Twin2dEndpoint | null {
  if (!isRecord(raw)) return null
  const nodeId = idOf(raw.nodeId)
  if (nodeId === '' || !nodeIds.has(nodeId)) return null
  const t = toFiniteNumber(raw.t)
  return {
    nodeId,
    portId: idOf(raw.portId),
    t: t === null ? null : clamp(t, 0, 1),
  }
}

/**
 * 归一化连线拐点列表，跳过坐标无效的条目。
 * @param raw 原始拐点数组
 */
export function normalizeWaypoints(raw: unknown): Twin2dWaypoint[] {
  const kept: Twin2dWaypoint[] = []
  for (const item of toArray(raw)) {
    if (!isRecord(item)) continue
    const x = toFiniteNumber(item.x)
    const y = toFiniteNumber(item.y)
    if (x === null || y === null) continue
    kept.push({ x, y })
  }
  return kept
}

/**
 * 归一化单条连线配置，缺少标识或端点无效时返回 null。
 * @param raw 原始连线配置
 * @param nodeIds 有效节点标识集合
 */
export function normalizeEdge(
  raw: unknown,
  nodeIds: ReadonlySet<string>,
): Twin2dEdge | null {
  if (!isRecord(raw)) return null
  const id = idOf(raw.id)
  if (id === '') return null
  const from = normalizeEndpoint(raw.from, nodeIds)
  const to = normalizeEndpoint(raw.to, nodeIds)
  if (from === null || to === null) return null
  return {
    id,
    styleId: idOf(raw.styleId),
    from,
    to,
    route: oneOf(raw.route, TWIN_2D_EDGE_ROUTES, 'auto'),
    waypoints: normalizeWaypoints(raw.waypoints),
    accent: trimmedString(raw.accent),
    label: trimmedString(raw.label),
    labelAt: clamp(finiteOr(raw.labelAt, DEFAULT_LABEL_AT), 0, 1),
  }
}

/**
 * 归一化连线列表，丢弃无效或悬空项并按标识去重。
 * @param raw 原始连线数组
 * @param nodeIds 有效节点标识集合
 */
export function normalizeEdges(
  raw: unknown,
  nodeIds: ReadonlySet<string>,
): Twin2dEdge[] {
  const kept: Twin2dEdge[] = []
  for (const item of toArray(raw)) {
    const edge = normalizeEdge(item, nodeIds)
    if (edge !== null) kept.push(edge)
  }
  return uniqueBy(kept, (edge) => edge.id)
}
