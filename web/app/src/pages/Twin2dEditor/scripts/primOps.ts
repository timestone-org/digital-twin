/**
 * @fileoverview 节点样式图元树与节点追加图元层的纯变更操作，涵盖查找、高度计算、
 * 编号重发、移动合法性判定以及增删改与排序。
 */
import { TWIN_2D_MAX_PRIM_DEPTH, normalizePrims } from '@dt/twin2d'
import type {
  Twin2dConfig,
  Twin2dNode,
  Twin2dNodeStyle,
  Twin2dPrim,
  Twin2dPrimKind,
} from '@dt/twin2d'

import { freshTwin2dId, newTwin2dId, orderList } from './nodeOps'
import type { Twin2dAdded, Twin2dIdFactory, Twin2dOrderMove } from './nodeOps'
import { writeNodeStyle } from './styleOps'

export const TWIN_2D_PRIM_ID_PREFIX = 'prim' // 新建图元 ID 前缀

// 图元移动拦截原因枚举列表
export const TWIN_2D_PRIM_MOVE_BLOCKS = [
  'none',
  'missing',
  'cycle',
  'depth',
] as const

/** 图元移动拦截原因类型。 */
export type Twin2dPrimMoveBlock = (typeof TWIN_2D_PRIM_MOVE_BLOCKS)[number]

// 各移动拦截原因对应的中文提示文案
export const TWIN_2D_PRIM_MOVE_BLOCK_LABELS: Readonly<
  Record<Twin2dPrimMoveBlock, string>
> = {
  none: '',
  missing: '未找到指定图元或目标位置',
  cycle: '不能把一枚图元拖进它自己的子树里',
  depth: `图元最多嵌 ${TWIN_2D_MAX_PRIM_DEPTH} 层，再深会在保存时被截断`,
}

/** 图元树中的目标插入位置。 */
export interface Twin2dPrimSpot {
  /** 父容器图元 ID；为 null 表示根层。 */
  parentId: string | null
  /** 移动前目标层级内的插入下标。 */
  index: number
}

/** 图元在树中的定位信息。 */
export interface Twin2dPrimAt {
  prim: Twin2dPrim
  parentId: string | null
  /** 所在层级深度，根层为 0。 */
  depth: number
  /** 在当前层级内的下标。 */
  index: number
}

/** 新建图元的初始种子数据。 */
export type Twin2dPrimSeed = { kind: Twin2dPrimKind } & Readonly<
  Record<string, unknown>
>

/**
 * 在当前图元层级内按 ID 查找图元及其位置信息。
 * @param prims 当前层级的图元列表
 * @param id 目标图元 ID
 * @param parentId 当前层级的父容器 ID
 * @param depth 当前层级深度
 */
function locate(
  prims: readonly Twin2dPrim[],
  id: string,
  parentId: string | null,
  depth: number,
): Twin2dPrimAt | null {
  let index = 0
  for (const prim of prims) {
    if (prim.id === id) return { prim, parentId, depth, index }
    if (prim.kind === 'box') {
      const inside = locate(prim.children, id, prim.id, depth + 1)
      if (inside !== null) return inside
    }
    index += 1
  }
  return null
}

/**
 * 查找指定 ID 的图元及其在树中的位置信息。
 * @param prims 图元树列表
 * @param id 目标图元 ID
 */
export function findTwin2dPrim(
  prims: readonly Twin2dPrim[],
  id: string,
): Twin2dPrimAt | null {
  return locate(prims, id, null, 0)
}

/**
 * 计算以指定图元为根的子树高度。
 * @param prim 子树根节点图元
 */
export function twin2dPrimHeight(prim: Twin2dPrim): number {
  if (prim.kind !== 'box') return 0
  return prim.children.reduce(
    (deepest, child) => Math.max(deepest, twin2dPrimHeight(child) + 1),
    0,
  )
}

/**
 * 更新指定父容器下的图元列表并保留未受影响分支。
 * @param prims 当前层级的图元列表
 * @param parentId 目标父容器 ID，为 null 表示根层
 * @param edit 对目标图元列表执行变换的函数
 */
function withList(
  prims: readonly Twin2dPrim[],
  parentId: string | null,
  edit: (list: readonly Twin2dPrim[]) => readonly Twin2dPrim[],
): readonly Twin2dPrim[] {
  if (parentId === null) return edit(prims)
  let changed = false
  const next = prims.map((prim) => {
    if (prim.kind !== 'box') return prim
    const children =
      prim.id === parentId
        ? edit(prim.children)
        : withList(prim.children, parentId, edit)
    if (children === prim.children) return prim
    changed = true
    return { ...prim, children }
  })
  return changed ? next : prims
}

/**
 * 将一组图元插入到列表指定位置，越界时追加到末尾。
 * @param list 原图元列表
 * @param index 目标插入下标
 * @param items 待插入的图元列表
 */
function insertAt(
  list: readonly Twin2dPrim[],
  index: number,
  items: readonly Twin2dPrim[],
): readonly Twin2dPrim[] {
  const bounded = index < 0 || index > list.length ? list.length : index
  return [...list.slice(0, bounded), ...items, ...list.slice(bounded)]
}

/**
 * 从图元树中移除指定图元及其子树，未找到时保持原列表不变。
 * @param prims 原图元树
 * @param id 目标图元 ID
 */
function dropPrim(
  prims: readonly Twin2dPrim[],
  id: string,
): readonly Twin2dPrim[] {
  const at = findTwin2dPrim(prims, id)
  if (at === null) return prims
  return withList(prims, at.parentId, (list) =>
    list.filter((prim) => prim.id !== id),
  )
}

/**
 * 收集图元树中的全部图元 ID。
 * @param prims 图元列表
 * @param into 接收 ID 的集合
 */
function collectIds(prims: readonly Twin2dPrim[], into: Set<string>): void {
  for (const prim of prims) {
    into.add(prim.id)
    if (prim.kind === 'box') collectIds(prim.children, into)
  }
}

/**
 * 返回图元树中所有图元及其后代的 ID 集合。
 * @param prims 图元树列表
 */
export function twin2dPrimIds(prims: readonly Twin2dPrim[]): Set<string> {
  const found = new Set<string>()
  collectIds(prims, found)
  return found
}

/** 为图元重新生成 ID 时计算前缀的函数类型。 */
export type Twin2dPrimReseed = (prim: Twin2dPrim) => string

/**
 * 复制图元子树并为每个图元重新分配唯一 ID。
 * @param prim 子树根节点图元
 * @param taken 已占用 ID 集合
 * @param makeId ID 生成函数
 * @param reseed 新 ID 前缀生成函数
 */
export function remintTwin2dPrim(
  prim: Twin2dPrim,
  taken: Set<string>,
  makeId: Twin2dIdFactory,
  reseed: Twin2dPrimReseed,
): Twin2dPrim {
  const id = freshTwin2dId(reseed(prim), taken, makeId)
  taken.add(id)
  if (prim.kind !== 'box') return { ...prim, id }
  return {
    ...prim,
    id,
    children: prim.children.map((child) =>
      remintTwin2dPrim(child, taken, makeId, reseed),
    ),
  }
}

/**
 * 以原图元 ID 作为新副本的 ID 前缀。
 * @param prim 源图元
 */
const RESEED_FROM_SELF: Twin2dPrimReseed = (prim) => prim.id

/**
 * 判断目标插入位置能否容纳指定高度的子树。
 * @param style 目标节点样式
 * @param spot 目标插入位置
 * @param height 待插入子树的高度
 */
export function twin2dPrimSpotBlock(
  style: Twin2dNodeStyle,
  spot: Twin2dPrimSpot,
  height: number,
): Twin2dPrimMoveBlock {
  if (spot.parentId === null) {
    return height < TWIN_2D_MAX_PRIM_DEPTH ? 'none' : 'depth'
  }
  const parent = findTwin2dPrim(style.prims, spot.parentId)
  if (parent === null || parent.prim.kind !== 'box') return 'missing'
  const landing = parent.depth + 1
  return landing + height < TWIN_2D_MAX_PRIM_DEPTH ? 'none' : 'depth'
}

/**
 * 判断将指定图元移动到目标位置是否允许。
 * @param style 目标节点样式
 * @param primId 待移动图元 ID
 * @param spot 目标插入位置
 */
export function twin2dPrimMoveBlock(
  style: Twin2dNodeStyle,
  primId: string,
  spot: Twin2dPrimSpot,
): Twin2dPrimMoveBlock {
  const at = findTwin2dPrim(style.prims, primId)
  if (at === null) return 'missing'
  if (spot.parentId !== null) {
    const inside = new Set<string>()
    collectIds([at.prim], inside)
    if (inside.has(spot.parentId)) return 'cycle'
  }
  return twin2dPrimSpotBlock(style, spot, twin2dPrimHeight(at.prim))
}

/**
 * 将更新后的图元树写回节点样式。
 * @param config 当前配置
 * @param style 目标节点样式
 * @param prims 新的图元树
 */
function writePrims(
  config: Twin2dConfig,
  style: Twin2dNodeStyle,
  prims: readonly Twin2dPrim[],
): Twin2dConfig {
  return writeNodeStyle(config, { ...style, prims })
}

/**
 * 向节点样式的指定位置添加新图元。
 * @param config 当前配置
 * @param style 目标节点样式
 * @param spot 目标插入位置
 * @param seed 新图元初始数据
 * @param makeId 可选 ID 生成函数
 */
export function addPrim(
  config: Twin2dConfig,
  style: Twin2dNodeStyle,
  spot: Twin2dPrimSpot,
  seed: Twin2dPrimSeed,
  makeId: Twin2dIdFactory = newTwin2dId,
): Twin2dAdded {
  const taken = new Set<string>()
  collectIds(style.prims, taken)
  const id = freshTwin2dId(TWIN_2D_PRIM_ID_PREFIX, taken, makeId)
  const fresh = normalizePrims([{ ...seed, id }], 0)
  const height = fresh.reduce(
    (tallest, prim) => Math.max(tallest, twin2dPrimHeight(prim)),
    0,
  )
  if (twin2dPrimSpotBlock(style, spot, height) !== 'none') {
    return { config, id: null }
  }
  const prims = withList(style.prims, spot.parentId, (list) =>
    insertAt(list, spot.index, fresh),
  )
  return { config: writePrims(config, style, prims), id }
}

/**
 * 复制指定图元及其子树，并将副本插入到原图元之后。
 * @param config 当前配置
 * @param style 目标节点样式
 * @param primId 待复制图元 ID
 * @param makeId 可选 ID 生成函数
 */
export function duplicatePrim(
  config: Twin2dConfig,
  style: Twin2dNodeStyle,
  primId: string,
  makeId: Twin2dIdFactory = newTwin2dId,
): Twin2dAdded {
  const at = findTwin2dPrim(style.prims, primId)
  if (at === null) return { config, id: null }
  const taken = new Set<string>()
  collectIds(style.prims, taken)
  const copy = remintTwin2dPrim(at.prim, taken, makeId, RESEED_FROM_SELF)
  const prims = withList(style.prims, at.parentId, (list) =>
    insertAt(list, at.index + 1, [copy]),
  )
  return { config: writePrims(config, style, prims), id: copy.id }
}

/**
 * 按 ID 替换节点样式中的指定图元，未找到时返回原配置。
 * @param config 当前配置
 * @param style 目标节点样式
 * @param next 更新后的完整图元
 */
export function updatePrim(
  config: Twin2dConfig,
  style: Twin2dNodeStyle,
  next: Twin2dPrim,
): Twin2dConfig {
  const at = findTwin2dPrim(style.prims, next.id)
  if (at === null) return config
  const prims = withList(style.prims, at.parentId, (list) =>
    list.map((prim) => (prim.id === next.id ? next : prim)),
  )
  return writePrims(config, style, prims)
}

/**
 * 从节点样式中删除指定图元及其子树。
 * @param config 当前配置
 * @param style 目标节点样式
 * @param primId 待删除图元 ID
 */
export function removePrim(
  config: Twin2dConfig,
  style: Twin2dNodeStyle,
  primId: string,
): Twin2dConfig {
  const prims = dropPrim(style.prims, primId)
  if (prims === style.prims) return config
  return writePrims(config, style, prims)
}

/**
 * 调整指定图元在同级中的排列顺序。
 * @param config 当前配置
 * @param style 目标节点样式
 * @param primId 目标图元 ID
 * @param move 排序动作
 */
export function orderPrims(
  config: Twin2dConfig,
  style: Twin2dNodeStyle,
  primId: string,
  move: Twin2dOrderMove,
): Twin2dConfig {
  const at = findTwin2dPrim(style.prims, primId)
  if (at === null) return config
  let moved = false
  const prims = withList(style.prims, at.parentId, (list) => {
    const ordered = orderList(list, [primId], move)
    moved = ordered !== list
    return ordered
  })
  return moved ? writePrims(config, style, prims) : config
}

/**
 * 将指定图元及其子树移动到目标位置，不合法或未位移时返回原配置。
 * @param config 当前配置
 * @param style 目标节点样式
 * @param primId 待移动图元 ID
 * @param spot 目标插入位置
 */
export function movePrim(
  config: Twin2dConfig,
  style: Twin2dNodeStyle,
  primId: string,
  spot: Twin2dPrimSpot,
): Twin2dConfig {
  const at = findTwin2dPrim(style.prims, primId)
  if (at === null) return config
  if (twin2dPrimMoveBlock(style, primId, spot) !== 'none') return config
  const backHome =
    spot.parentId === at.parentId &&
    (spot.index === at.index || spot.index === at.index + 1)
  if (backHome) return config
  const index =
    spot.parentId === at.parentId && spot.index > at.index
      ? spot.index - 1
      : spot.index
  const without = dropPrim(style.prims, primId)
  const prims = withList(without, spot.parentId, (list) =>
    insertAt(list, index, [at.prim]),
  )
  return writePrims(config, style, prims)
}

/**
 * 将更新后的节点写回配置。
 * @param config 当前配置
 * @param node 更新后的节点
 */
function writeNode(config: Twin2dConfig, node: Twin2dNode): Twin2dConfig {
  return {
    ...config,
    nodes: config.nodes.map((row) => (row.id === node.id ? node : row)),
  }
}

/**
 * 按 ID 更新指定节点，未找到或无需变更时返回原配置。
 * @param config 当前配置
 * @param nodeId 目标节点 ID
 * @param edit 节点更新函数
 */
function withNode(
  config: Twin2dConfig,
  nodeId: string,
  edit: (node: Twin2dNode) => Twin2dNode | null,
): Twin2dConfig {
  const target = config.nodes.find((node) => node.id === nodeId)
  if (target === undefined) return config
  const next = edit(target)
  return next === null ? config : writeNode(config, next)
}

/**
 * 替换指定节点上的追加图元。
 * @param config 当前配置
 * @param nodeId 目标节点 ID
 * @param next 更新后的完整图元
 */
export function updateNodeLayer(
  config: Twin2dConfig,
  nodeId: string,
  next: Twin2dPrim,
): Twin2dConfig {
  return withNode(config, nodeId, (node) => {
    const at = findTwin2dPrim(node.layers, next.id)
    if (at === null) return null
    return {
      ...node,
      layers: withList(node.layers, at.parentId, (list) =>
        list.map((prim) => (prim.id === next.id ? next : prim)),
      ),
    }
  })
}
