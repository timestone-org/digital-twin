/**
 * @fileoverview 节点实体的纯变更操作及通用实体辅助工具，涵盖标识生成、删除差集、层序重排以及对齐分布计算。
 */
import { normalizeTwin2dConfig } from '@dt/twin2d'
import type { Pt, Twin2dConfig, Twin2dNode, Twin2dNodeStyle } from '@dt/twin2d'

import { nodeSnapBox } from './entityBoxes'
import type { Twin2dSnapBox } from './snapping'

/** 实体标识生成函数类型。 */
export type Twin2dIdFactory = (prefix: string) => string

export const TWIN_2D_NODE_ID_PREFIX = 'node' // 节点 id 前缀
const ID_RANDOM_LEN = 6 // 随机标识后缀长度
const ID_ATTEMPTS = 100 // 生成去重标识的最大随机尝试次数

// 层序调整操作档位
export const TWIN_2D_ORDER_MOVES = [
  'front',
  'forward',
  'backward',
  'back',
] as const
/** 层序调整方式类型。 */
export type Twin2dOrderMove = (typeof TWIN_2D_ORDER_MOVES)[number]

// 对齐边档位
export const TWIN_2D_ALIGN_EDGES = [
  'left',
  'hcenter',
  'right',
  'top',
  'vcenter',
  'bottom',
] as const
/** 对齐边类型。 */
export type Twin2dAlignEdge = (typeof TWIN_2D_ALIGN_EDGES)[number]

export const TWIN_2D_DISTRIBUTE_AXES = ['x', 'y'] as const // 分布轴档位
/** 分布轴向类型。 */
export type Twin2dDistributeAxis = (typeof TWIN_2D_DISTRIBUTE_AXES)[number]

const ZERO_DELTA: Pt = Object.freeze({ x: 0, y: 0 }) // 零位移常量

// 空删除结果常量
export const TWIN_2D_NOTHING_REMOVED: Twin2dRemovedIds = Object.freeze({
  nodes: Object.freeze([]),
  edges: Object.freeze([]),
  marks: Object.freeze([]),
})

/** 按实体类别分组的已删除 id 集合。 */
export interface Twin2dRemovedIds {
  nodes: readonly string[]
  edges: readonly string[]
  marks: readonly string[]
}

/** 删除操作的结果，包含新配置及各已删除 id。 */
export interface Twin2dRemoval {
  config: Twin2dConfig
  removed: Twin2dRemovedIds
}

/** 新增或复制单个实体的结果，未落地时 id 为 null。 */
export interface Twin2dAdded {
  config: Twin2dConfig
  id: string | null
}

/** 批量复制操作的结果，包含新配置及副本 id 列表。 */
export interface Twin2dCopied {
  config: Twin2dConfig
  ids: readonly string[]
}

/**
 * 生成带指定前缀的本地实体标识。
 * @param prefix 标识前缀
 */
export function newTwin2dId(prefix: string): string {
  const random = Math.random()
    .toString(16)
    .slice(2, 2 + ID_RANDOM_LEN)
    .padEnd(ID_RANDOM_LEN, '0')
  return `${prefix}-${random}`
}

/**
 * 生成不与已占用集合冲突的实体标识。
 * @param prefix 标识前缀
 * @param taken 已占用的标识集合
 * @param makeId 可选的标识生成函数
 */
export function freshTwin2dId(
  prefix: string,
  taken: ReadonlySet<string>,
  makeId: Twin2dIdFactory = newTwin2dId,
): string {
  for (let attempt = 0; attempt < ID_ATTEMPTS; attempt += 1) {
    const candidate = makeId(prefix)
    if (!taken.has(candidate)) return candidate
  }
  let index = taken.size
  while (taken.has(`${prefix}-${index}`)) index += 1
  return `${prefix}-${index}`
}

/**
 * 收集列表中的全部标识集合。
 * @param list 含 id 字段的条目列表
 */
function idsOf(list: readonly { id: string }[]): Set<string> {
  return new Set(list.map((item) => item.id))
}

/**
 * 计算从变更前列表中移除的条目标识。
 * @param before 变更前列表
 * @param after 变更后列表
 */
function goneIds(
  before: readonly { id: string }[],
  after: readonly { id: string }[],
): readonly string[] {
  const kept = idsOf(after)
  return before.filter((item) => !kept.has(item.id)).map((item) => item.id)
}

/**
 * 计算两份配置之间的删除差集并封装结果。
 * @param before 删除前配置
 * @param after 删除后配置
 */
export function twin2dRemoval(
  before: Twin2dConfig,
  after: Twin2dConfig,
): Twin2dRemoval {
  return {
    config: after,
    removed: {
      nodes: goneIds(before.nodes, after.nodes),
      edges: goneIds(before.edges, after.edges),
      marks: goneIds(before.marks, after.marks),
    },
  }
}

/**
 * 判断两个列表是否按位包含相同元素引用。
 * @param left 左侧列表
 * @param right 右侧列表
 */
function sameOrder<T>(left: readonly T[], right: readonly T[]): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => item === right[index])
  )
}

/**
 * 将选中项向后（上层）移动一位。
 * @param list 原始列表
 * @param picked 选中项 id 集合
 */
function stepForward<T extends { id: string }>(
  list: readonly T[],
  picked: ReadonlySet<string>,
): T[] {
  const next = [...list]
  for (let index = next.length - 2; index >= 0; index -= 1) {
    const here = next[index]
    const above = next[index + 1]
    if (here === undefined || above === undefined) continue
    if (!picked.has(here.id) || picked.has(above.id)) continue
    next[index] = above
    next[index + 1] = here
  }
  return next
}

/**
 * 将选中项向前（下层）移动一位。
 * @param list 原始列表
 * @param picked 选中项 id 集合
 */
function stepBackward<T extends { id: string }>(
  list: readonly T[],
  picked: ReadonlySet<string>,
): T[] {
  const next = [...list]
  for (let index = 1; index < next.length; index += 1) {
    const here = next[index]
    const below = next[index - 1]
    if (here === undefined || below === undefined) continue
    if (!picked.has(here.id) || picked.has(below.id)) continue
    next[index] = below
    next[index - 1] = here
  }
  return next
}

/**
 * 按指定层序模式重排列表。
 * @param list 原始列表
 * @param picked 选中项 id 集合
 * @param move 层序移动方式
 */
function reorder<T extends { id: string }>(
  list: readonly T[],
  picked: ReadonlySet<string>,
  move: Twin2dOrderMove,
): T[] {
  const inside = list.filter((item) => picked.has(item.id))
  const outside = list.filter((item) => !picked.has(item.id))
  if (move === 'front') return [...outside, ...inside]
  if (move === 'back') return [...inside, ...outside]
  return move === 'forward'
    ? stepForward(list, picked)
    : stepBackward(list, picked)
}

/**
 * 对选中项执行层序重排并保持批内相对顺序，无变化时返回原列表。
 * @param list 原始列表
 * @param ids 待调整的条目 id 列表
 * @param move 层序移动方式
 */
export function orderList<T extends { id: string }>(
  list: readonly T[],
  ids: readonly string[],
  move: Twin2dOrderMove,
): readonly T[] {
  const next = reorder(list, new Set(ids), move)
  return sameOrder(list, next) ? list : next
}

/** 一组包围盒的外接边界。 */
interface Extent {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

/**
 * 计算一组包围盒的外接边界，列表为空时返回 null。
 * @param boxes 包围盒列表
 */
function extentOf(boxes: readonly Twin2dSnapBox[]): Extent | null {
  const first = boxes[0]
  if (first === undefined) return null
  const extent: Extent = {
    minX: first.x,
    maxX: first.x + first.w,
    minY: first.y,
    maxY: first.y + first.h,
  }
  for (const box of boxes) {
    extent.minX = Math.min(extent.minX, box.x)
    extent.maxX = Math.max(extent.maxX, box.x + box.w)
    extent.minY = Math.min(extent.minY, box.y)
    extent.maxY = Math.max(extent.maxY, box.y + box.h)
  }
  return extent
}

/**
 * 计算单个包围盒对齐到目标边所需的位移。
 * @param box 包围盒
 * @param extent 外接边界
 * @param edge 对齐边类型
 */
function alignDelta(
  box: Twin2dSnapBox,
  extent: Extent,
  edge: Twin2dAlignEdge,
): Pt {
  switch (edge) {
    case 'left':
      return { x: extent.minX - box.x, y: 0 }
    case 'right':
      return { x: extent.maxX - box.w - box.x, y: 0 }
    case 'hcenter':
      return { x: (extent.minX + extent.maxX - box.w) / 2 - box.x, y: 0 }
    case 'top':
      return { x: 0, y: extent.minY - box.y }
    case 'bottom':
      return { x: 0, y: extent.maxY - box.h - box.y }
    default:
      return { x: 0, y: (extent.minY + extent.maxY - box.h) / 2 - box.y }
  }
}

/**
 * 计算一组包围盒相对于自身外接边界的对齐位移。
 * @param boxes 包围盒列表
 * @param edge 对齐边类型
 */
export function alignDeltas(
  boxes: readonly Twin2dSnapBox[],
  edge: Twin2dAlignEdge,
): readonly Pt[] {
  const extent = extentOf(boxes)
  if (extent === null) return []
  return boxes.map((box) => alignDelta(box, extent, edge))
}

/**
 * 读取包围盒在指定轴上的起点和长度。
 * @param box 包围盒
 * @param axis 轴向
 */
function spanOn(
  box: Twin2dSnapBox,
  axis: Twin2dDistributeAxis,
): readonly [number, number] {
  return axis === 'x' ? [box.x, box.w] : [box.y, box.h]
}

/**
 * 计算一组包围盒沿指定轴等距分布所需的位移。
 * @param boxes 包围盒列表
 * @param axis 分布轴向
 */
export function distributeDeltas(
  boxes: readonly Twin2dSnapBox[],
  axis: Twin2dDistributeAxis,
): readonly Pt[] {
  const order = boxes
    .map((box, index) => ({ index, span: spanOn(box, axis) }))
    .sort((left, right) => left.span[0] - right.span[0])
  const head = order[0]
  const tail = order[order.length - 1]
  if (head === undefined || tail === undefined || order.length < 3) {
    return boxes.map(() => ZERO_DELTA)
  }
  const used = order.reduce((sum, entry) => sum + entry.span[1], 0)
  const reach = tail.span[0] + tail.span[1] - head.span[0]
  const gap = (reach - used) / (order.length - 1)
  const deltas: Pt[] = boxes.map(() => ZERO_DELTA)
  let cursor = head.span[0]
  for (const entry of order) {
    const shift = cursor - entry.span[0]
    deltas[entry.index] = axis === 'x' ? { x: shift, y: 0 } : { x: 0, y: shift }
    cursor += entry.span[1] + gap
  }
  return deltas
}

/**
 * 将 id 列表与位移列表配对为映射表。
 * @param ids 实体 id 列表
 * @param deltas 与 ids 一一对应的位移量
 */
function deltaMap(
  ids: readonly string[],
  deltas: readonly Pt[],
): ReadonlyMap<string, Pt> {
  return new Map(ids.map((id, index) => [id, deltas[index] ?? ZERO_DELTA]))
}

/**
 * 判断位移映射表中所有位移是否均为零。
 * @param deltas id 到位移的映射表
 */
function isStill(deltas: ReadonlyMap<string, Pt>): boolean {
  return [...deltas.values()].every((at) => at.x === 0 && at.y === 0)
}

/**
 * 提取指定且存在有效样式的节点 id 与包围盒（保持文档顺序）。
 * @param nodes 节点列表
 * @param ids 目标节点 id 列表
 * @param styles 节点样式映射表
 */
function pickedNodeBoxes(
  nodes: readonly Twin2dNode[],
  ids: readonly string[],
  styles: ReadonlyMap<string, Twin2dNodeStyle>,
): { ids: readonly string[]; boxes: readonly Twin2dSnapBox[] } {
  const picked = new Set(ids)
  const keptIds: string[] = []
  const boxes: Twin2dSnapBox[] = []
  for (const node of nodes) {
    const style = styles.get(node.styleId)
    if (!picked.has(node.id) || style === undefined) continue
    keptIds.push(node.id)
    boxes.push(nodeSnapBox(node, style))
  }
  return { ids: keptIds, boxes }
}

/**
 * 按 id 为对应节点应用位移，无实际移动时返回原配置。
 * @param config 当前配置
 * @param ids 目标节点 id 列表
 * @param deltas 与 ids 一一对应的位移量
 */
function withNodeDeltas(
  config: Twin2dConfig,
  ids: readonly string[],
  deltas: readonly Pt[],
): Twin2dConfig {
  const map = deltaMap(ids, deltas)
  if (isStill(map)) return config
  return {
    ...config,
    nodes: config.nodes.map((node) => {
      const at = map.get(node.id)
      if (at === undefined || (at.x === 0 && at.y === 0)) return node
      return { ...node, x: node.x + at.x, y: node.y + at.y }
    }),
  }
}

/**
 * 新增一个节点并追加到末尾，无法落地时返回原配置和 null id。
 * @param config 当前配置
 * @param seed 新节点初始字段
 * @param makeId 可选的 id 生成函数
 */
export function addNode(
  config: Twin2dConfig,
  seed: Partial<Omit<Twin2dNode, 'id'>>,
  makeId: Twin2dIdFactory = newTwin2dId,
): Twin2dAdded {
  const id = freshTwin2dId(TWIN_2D_NODE_ID_PREFIX, idsOf(config.nodes), makeId)
  const next = normalizeTwin2dConfig({
    ...config,
    nodes: [...config.nodes, { ...seed, id }],
  })
  const landed = next.nodes.some((node) => node.id === id)
  return landed ? { config: next, id } : { config, id: null }
}

/**
 * 更新指定节点的字段，节点不存在时返回原配置。
 * @param config 当前配置
 * @param id 目标节点 id
 * @param patch 待更新字段
 */
export function updateNode(
  config: Twin2dConfig,
  id: string,
  patch: Partial<Omit<Twin2dNode, 'id'>>,
): Twin2dConfig {
  if (!config.nodes.some((node) => node.id === id)) return config
  return {
    ...config,
    nodes: config.nodes.map((node) =>
      node.id === id ? { ...node, ...patch } : node,
    ),
  }
}

/**
 * 复制指定节点并在各自后方插入偏移副本。
 * @param config 当前配置
 * @param ids 待复制的节点 id 列表
 * @param offset 副本相对原件的位移量
 * @param makeId 可选的 id 生成函数
 */
export function duplicateNodes(
  config: Twin2dConfig,
  ids: readonly string[],
  offset: Pt,
  makeId: Twin2dIdFactory = newTwin2dId,
): Twin2dCopied {
  const picked = new Set(ids)
  const taken = idsOf(config.nodes)
  const copies: string[] = []
  const nodes: Twin2dNode[] = []
  for (const node of config.nodes) {
    nodes.push(node)
    if (!picked.has(node.id)) continue
    const id = freshTwin2dId(TWIN_2D_NODE_ID_PREFIX, taken, makeId)
    taken.add(id)
    copies.push(id)
    nodes.push({ ...node, id, x: node.x + offset.x, y: node.y + offset.y })
  }
  if (copies.length === 0) return { config, ids: [] }
  return { config: normalizeTwin2dConfig({ ...config, nodes }), ids: copies }
}

/**
 * 删除指定节点列表并同步移除悬空连线。
 * @param config 当前配置
 * @param ids 待删除的节点 id 列表
 */
export function removeNodes(
  config: Twin2dConfig,
  ids: readonly string[],
): Twin2dRemoval {
  const doomed = new Set(ids)
  const kept = config.nodes.filter((node) => !doomed.has(node.id))
  if (kept.length === config.nodes.length) {
    return { config, removed: TWIN_2D_NOTHING_REMOVED }
  }
  return twin2dRemoval(
    config,
    normalizeTwin2dConfig({ ...config, nodes: kept }),
  )
}

/**
 * 调整指定节点的层序位置。
 * @param config 当前配置
 * @param ids 目标节点 id 列表
 * @param move 层序移动方式
 */
export function orderNodes(
  config: Twin2dConfig,
  ids: readonly string[],
  move: Twin2dOrderMove,
): Twin2dConfig {
  const nodes = orderList(config.nodes, ids, move)
  return nodes === config.nodes ? config : { ...config, nodes }
}

/**
 * 整体平移指定节点列表，无有效移动时返回原配置。
 * @param config 当前配置
 * @param ids 目标节点 id 列表
 * @param at 位移量
 */
export function moveNodes(
  config: Twin2dConfig,
  ids: readonly string[],
  at: Pt,
): Twin2dConfig {
  return withNodeDeltas(
    config,
    ids,
    ids.map(() => at),
  )
}

/**
 * 将指定节点对齐到其外接范围的指定边。
 * @param config 当前配置
 * @param ids 目标节点 id 列表
 * @param styles 节点样式映射表
 * @param edge 对齐边类型
 */
export function alignNodes(
  config: Twin2dConfig,
  ids: readonly string[],
  styles: ReadonlyMap<string, Twin2dNodeStyle>,
  edge: Twin2dAlignEdge,
): Twin2dConfig {
  const picked = pickedNodeBoxes(config.nodes, ids, styles)
  return withNodeDeltas(config, picked.ids, alignDeltas(picked.boxes, edge))
}

/**
 * 将指定节点沿指定轴等距分布。
 * @param config 当前配置
 * @param ids 目标节点 id 列表
 * @param styles 节点样式映射表
 * @param axis 分布轴向
 */
export function distributeNodes(
  config: Twin2dConfig,
  ids: readonly string[],
  styles: ReadonlyMap<string, Twin2dNodeStyle>,
  axis: Twin2dDistributeAxis,
): Twin2dConfig {
  const picked = pickedNodeBoxes(config.nodes, ids, styles)
  return withNodeDeltas(
    config,
    picked.ids,
    distributeDeltas(picked.boxes, axis),
  )
}
