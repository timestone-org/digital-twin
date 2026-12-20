/** @fileoverview 连线实例的纯函数变更工具，提供增删改、复制、层序调整及标签分布。 */
import { normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dConfig, Twin2dEdge } from '@dt/twin2d'

import {
  TWIN_2D_NOTHING_REMOVED,
  freshTwin2dId,
  newTwin2dId,
  orderList,
  twin2dRemoval,
} from './nodeOps'
import type {
  Twin2dAdded,
  Twin2dCopied,
  Twin2dIdFactory,
  Twin2dOrderMove,
  Twin2dRemoval,
} from './nodeOps'

export const TWIN_2D_EDGE_ID_PREFIX = 'edge' // 连线标识前缀

/**
 * 提取列表项的标识集合。
 * @param list 包含 id 的条目列表
 */
function idsOf(list: readonly { id: string }[]): Set<string> {
  return new Set(list.map((item) => item.id))
}

/**
 * 新增一条连线并返回新配置及标识，两端无效时返回原配置与 null。
 * @param config 当前配置
 * @param seed 新连线初始字段
 * @param makeId 标识生成函数
 */
export function addEdge(
  config: Twin2dConfig,
  seed: Partial<Omit<Twin2dEdge, 'id'>>,
  makeId: Twin2dIdFactory = newTwin2dId,
): Twin2dAdded {
  const id = freshTwin2dId(TWIN_2D_EDGE_ID_PREFIX, idsOf(config.edges), makeId)
  const next = normalizeTwin2dConfig({
    ...config,
    edges: [...config.edges, { ...seed, id }],
  })
  const landed = next.edges.some((edge) => edge.id === id)
  return landed ? { config: next, id } : { config, id: null }
}

/**
 * 更新指定连线的部分字段，不存在时返回原配置。
 * @param config 当前配置
 * @param id 目标连线标识
 * @param patch 待更新字段
 */
export function updateEdge(
  config: Twin2dConfig,
  id: string,
  patch: Partial<Omit<Twin2dEdge, 'id'>>,
): Twin2dConfig {
  if (!config.edges.some((edge) => edge.id === id)) return config
  return {
    ...config,
    edges: config.edges.map((edge) =>
      edge.id === id ? { ...edge, ...patch } : edge,
    ),
  }
}

/**
 * 复制指定连线并在各自后方插入副本。
 * @param config 当前配置
 * @param ids 待复制的连线标识列表
 * @param makeId 标识生成函数
 */
export function duplicateEdges(
  config: Twin2dConfig,
  ids: readonly string[],
  makeId: Twin2dIdFactory = newTwin2dId,
): Twin2dCopied {
  const picked = new Set(ids)
  const taken = idsOf(config.edges)
  const copies: string[] = []
  const edges: Twin2dEdge[] = []
  for (const edge of config.edges) {
    edges.push(edge)
    if (!picked.has(edge.id)) continue
    const id = freshTwin2dId(TWIN_2D_EDGE_ID_PREFIX, taken, makeId)
    taken.add(id)
    copies.push(id)
    edges.push({ ...edge, id })
  }
  if (copies.length === 0) return { config, ids: [] }
  return { config: normalizeTwin2dConfig({ ...config, edges }), ids: copies }
}

/**
 * 删除指定连线列表。
 * @param config 当前配置
 * @param ids 待删除的连线标识列表
 */
export function removeEdges(
  config: Twin2dConfig,
  ids: readonly string[],
): Twin2dRemoval {
  const doomed = new Set(ids)
  const kept = config.edges.filter((edge) => !doomed.has(edge.id))
  if (kept.length === config.edges.length) {
    return { config, removed: TWIN_2D_NOTHING_REMOVED }
  }
  return twin2dRemoval(
    config,
    normalizeTwin2dConfig({ ...config, edges: kept }),
  )
}

/**
 * 调整指定连线的绘制层序。
 * @param config 当前配置
 * @param ids 待调整的连线标识列表
 * @param move 层序移动方向
 */
export function orderEdges(
  config: Twin2dConfig,
  ids: readonly string[],
  move: Twin2dOrderMove,
): Twin2dConfig {
  const edges = orderList(config.edges, ids, move)
  return edges === config.edges ? config : { ...config, edges }
}

/**
 * 将指定连线的标签位置沿路径均匀错开。
 * @param config 当前配置
 * @param ids 待分布标签的连线标识列表
 */
export function spreadEdgeLabels(
  config: Twin2dConfig,
  ids: readonly string[],
): Twin2dConfig {
  const picked = new Set(ids)
  const inside = config.edges.filter((edge) => picked.has(edge.id))
  if (inside.length === 0) return config
  const step = 1 / (inside.length + 1)
  const wanted = new Map(
    inside.map((edge, index) => [edge.id, (index + 1) * step]),
  )
  if (inside.every((edge) => wanted.get(edge.id) === edge.labelAt)) {
    return config
  }
  return {
    ...config,
    edges: config.edges.map((edge) => {
      const labelAt = wanted.get(edge.id)
      return labelAt === undefined ? edge : { ...edge, labelAt }
    }),
  }
}
