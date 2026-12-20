/** @fileoverview 2D 孪生编辑器的剪贴板工具，支持实体与图元的复制、剪切、粘贴、解析及跨图持久化读写。 */
import {
  TWIN_2D_BUILTIN_NODE_STYLE_MAP,
  TWIN_2D_DEFAULT_GRID,
  TWIN_2D_EDGE_PRESETS,
  isRecord,
  normalizeEdgeStyles,
  normalizeEdges,
  normalizeMarks,
  normalizeNodeStyles,
  normalizeNodes,
  normalizePrims,
  normalizeTwin2dConfig,
  stringList,
} from '@dt/twin2d'
import type {
  Pt,
  Twin2dConfig,
  Twin2dEdge,
  Twin2dEdgeStyle,
  Twin2dEndpoint,
  Twin2dMark,
  Twin2dNode,
  Twin2dNodeStyle,
  Twin2dPrim,
} from '@dt/twin2d'

import { TWIN_2D_EDGE_ID_PREFIX, removeEdges } from './edgeOps'
import { TWIN_2D_MARK_ID_PREFIX, removeMarks } from './markOps'
import {
  TWIN_2D_NODE_ID_PREFIX,
  freshTwin2dId,
  newTwin2dId,
  removeNodes,
} from './nodeOps'
import { TWIN_2D_PRIM_ID_PREFIX, remintTwin2dPrim } from './primOps'
import type { Twin2dPickKind } from './editorSelection'
import type { Twin2dPrimReseed } from './primOps'
import type { Twin2dIdFactory, Twin2dRemoval } from './nodeOps'

const TWIN_2D_CLIPBOARD_VERSION = 1 // 剪贴板载荷协议版本

export const TWIN_2D_CLIPBOARD_KEY = 'dt.twin2d.clipboard' // 跨图剪贴板存储键

/** 包含实体及其依赖样式的剪贴板载荷。 */
export interface Twin2dEntityClip {
  kind: 'entities'
  version: number
  /** 复制时间戳，用于比较不同通道的新旧。 */
  stampMs: number
  nodes: readonly Twin2dNode[]
  edges: readonly Twin2dEdge[]
  marks: readonly Twin2dMark[]
  /** 载荷连线引用的全部端点节点标识。 */
  edgeNodeIds: readonly string[]
  styles: readonly Twin2dNodeStyle[]
  edgeStyles: readonly Twin2dEdgeStyle[]
}

/** 包含样式图元子树的剪贴板载荷。 */
export interface Twin2dPrimClip {
  kind: 'prims'
  version: number
  stampMs: number
  prims: readonly Twin2dPrim[]
}

/** 剪贴板载荷联合类型。 */
export type Twin2dClip = Twin2dEntityClip | Twin2dPrimClip

/** 一次粘贴生成的新实体标识集合。 */
export interface Twin2dPastedIds {
  nodes: readonly string[]
  edges: readonly string[]
  marks: readonly string[]
}

/** 粘贴时的样式合并去向统计。 */
export interface Twin2dStyleCarry {
  added: readonly string[]
  adopted: readonly string[]
  /** 目标图中不存在的样式标识列表。 */
  missing: readonly string[]
}

/** 一次实体粘贴的结果。 */
export interface Twin2dPasted {
  config: Twin2dConfig
  ids: Twin2dPastedIds
  styles: Twin2dStyleCarry
  edgeStyles: Twin2dStyleCarry
  /** 因端点缺失未粘贴成功的连线数量。 */
  droppedEdges: number
}

/** 返回当前毫秒时间戳的时钟函数类型。 */
export type Twin2dClock = () => number

/**
 * 提取列表项的标识集合。
 * @param list 包含 id 的条目列表
 */
function idsOf(list: readonly { id: string }[]): Set<string> {
  return new Set(list.map((item) => item.id))
}

/**
 * 筛选需随复制载荷带出的连线。
 * @param edges 全部连线列表
 * @param kind 当前选中类别
 * @param picked 选中的实体标识集合
 * @param nodeIds 一同复制的节点标识集合
 */
function clipEdges(
  edges: readonly Twin2dEdge[],
  kind: Twin2dPickKind,
  picked: ReadonlySet<string>,
  nodeIds: ReadonlySet<string>,
): readonly Twin2dEdge[] {
  if (kind === 'edges') return edges.filter((edge) => picked.has(edge.id))
  if (kind !== 'nodes') return []
  return edges.filter(
    (edge) => nodeIds.has(edge.from.nodeId) && nodeIds.has(edge.to.nodeId),
  )
}

/**
 * 提取一批连线两端引用的去重节点标识。
 * @param edges 连线列表
 */
function endpointIds(edges: readonly Twin2dEdge[]): readonly string[] {
  return [
    ...new Set(edges.flatMap((edge) => [edge.from.nodeId, edge.to.nodeId])),
  ]
}

/**
 * 将选中的实体打包为剪贴板载荷，无选中时返回 null。
 * @param config 当前配置
 * @param kind 选中实体类别
 * @param ids 选中的实体标识列表
 * @param now 获取时间戳的时钟函数
 */
export function twin2dEntityClip(
  config: Twin2dConfig,
  kind: Twin2dPickKind,
  ids: readonly string[],
  now: Twin2dClock = Date.now,
): Twin2dEntityClip | null {
  const picked = new Set(ids)
  const nodes =
    kind === 'nodes' ? config.nodes.filter((node) => picked.has(node.id)) : []
  const marks =
    kind === 'marks' ? config.marks.filter((mark) => picked.has(mark.id)) : []
  const edges = clipEdges(config.edges, kind, picked, idsOf(nodes))
  if (nodes.length + edges.length + marks.length === 0) return null
  const styleIds = new Set(nodes.map((node) => node.styleId))
  const edgeStyleIds = new Set(edges.map((edge) => edge.styleId))
  return {
    kind: 'entities',
    version: TWIN_2D_CLIPBOARD_VERSION,
    stampMs: now(),
    nodes,
    edges,
    marks,
    edgeNodeIds: endpointIds(edges),
    styles: config.styles.filter((style) => styleIds.has(style.id)),
    edgeStyles: config.edgeStyles.filter((style) => edgeStyleIds.has(style.id)),
  }
}

// 各类实体对应的删除操作映射
const REMOVERS: Readonly<
  Record<
    Twin2dPickKind,
    (config: Twin2dConfig, ids: readonly string[]) => Twin2dRemoval
  >
> = {
  nodes: removeNodes,
  edges: removeEdges,
  marks: removeMarks,
}

/** 一次剪切操作的载荷与删除结果。 */
export interface Twin2dCut {
  clip: Twin2dEntityClip | null
  removal: Twin2dRemoval
}

/**
 * 打包并移除选中的实体。
 * @param config 当前配置
 * @param kind 选中实体类别
 * @param ids 选中的实体标识列表
 * @param now 获取时间戳的时钟函数
 */
export function twin2dCut(
  config: Twin2dConfig,
  kind: Twin2dPickKind,
  ids: readonly string[],
  now: Twin2dClock = Date.now,
): Twin2dCut {
  const clip = twin2dEntityClip(config, kind, ids, now)
  return { clip, removal: REMOVERS[kind](config, ids) }
}

/** 重新分配标识后的条目列表及新旧映射。 */
interface Reissued<T> {
  list: readonly T[]
  ids: ReadonlyMap<string, string>
}

/**
 * 为一批条目克隆副本并重新分配唯一标识。
 * @param items 待重发标识的条目列表
 * @param prefix 新标识前缀
 * @param taken 已占用的标识集合
 * @param makeId 标识生成函数
 */
function reissue<T extends { id: string }>(
  items: readonly T[],
  prefix: string,
  taken: Set<string>,
  makeId: Twin2dIdFactory,
): Reissued<T> {
  const ids = new Map<string, string>()
  const list: T[] = []
  for (const item of items) {
    const id = freshTwin2dId(prefix, taken, makeId)
    taken.add(id)
    ids.set(item.id, id)
    list.push({ ...item, id })
  }
  return { list, ids }
}

/**
 * 平移单个节点坐标。
 * @param node 原始节点
 * @param at 位移向量
 */
function movedNode(node: Twin2dNode, at: Pt): Twin2dNode {
  return { ...node, x: node.x + at.x, y: node.y + at.y }
}

/**
 * 平移单条标注坐标。
 * @param mark 原始标注
 * @param at 位移向量
 */
function movedMark(mark: Twin2dMark, at: Pt): Twin2dMark {
  return {
    ...mark,
    x: mark.x + at.x,
    y: mark.y + at.y,
    x2: mark.x2 + at.x,
    y2: mark.y2 + at.y,
  }
}

/** 粘贴后连线端点的目标位置及是否随副本移动。 */
interface PastedEnd {
  at: Twin2dEndpoint
  moved: boolean
}

/**
 * 解析粘贴后连线端点应指向的节点，目标不存在时返回 null。
 * @param end 原始端点
 * @param nodeIds 复制节点的标识映射
 * @param alive 粘贴后存在的全部节点标识
 */
function pastedEnd(
  end: Twin2dEndpoint,
  nodeIds: ReadonlyMap<string, string>,
  alive: ReadonlySet<string>,
): PastedEnd | null {
  const mapped = nodeIds.get(end.nodeId)
  if (mapped !== undefined)
    return { at: { ...end, nodeId: mapped }, moved: true }
  return alive.has(end.nodeId) ? { at: end, moved: false } : null
}

/** 连线粘贴计算入参。 */
interface EdgePasteInput {
  /** 已重发标识的连线副本列表。 */
  edges: readonly Twin2dEdge[]
  nodeIds: ReadonlyMap<string, string>
  /** 粘贴后存在的全部节点标识。 */
  alive: ReadonlySet<string>
  offset: Pt
}

/**
 * 重映射粘贴连线的端点与拐点，并统计丢弃条数。
 * @param input 连线粘贴计算参数
 */
function pastedEdges(input: EdgePasteInput): {
  edges: Twin2dEdge[]
  dropped: number
} {
  const kept: Twin2dEdge[] = []
  let dropped = 0
  for (const edge of input.edges) {
    const from = pastedEnd(edge.from, input.nodeIds, input.alive)
    const to = pastedEnd(edge.to, input.nodeIds, input.alive)
    if (from === null || to === null) {
      dropped += 1
      continue
    }
    const inside = from.moved && to.moved
    kept.push({
      ...edge,
      from: from.at,
      to: to.at,
      waypoints: inside
        ? edge.waypoints.map((at) => ({
            x: at.x + input.offset.x,
            y: at.y + input.offset.y,
          }))
        : edge.waypoints,
    })
  }
  return { edges: kept, dropped }
}

/** 样式合并入参。 */
interface CarryInput<T extends { id: string }> {
  /** 载荷携带的样式列表。 */
  carried: readonly T[]
  /** 目标图已有的样式列表。 */
  own: readonly T[]
  /** 被引用到的样式标识集合。 */
  used: ReadonlySet<string>
  /** 判断样式标识是否属于内置预置库。 */
  isBuiltin: (id: string) => boolean
}

/**
 * 将载荷携带的样式合并进目标样式表，同标识保留目标图定义。
 * @param input 样式合并参数
 */
function carryStyles<T extends { id: string }>(
  input: CarryInput<T>,
): { list: readonly T[]; carry: Twin2dStyleCarry } {
  const own = new Set(input.own.map((style) => style.id))
  const added: T[] = []
  const adopted: string[] = []
  for (const style of input.carried) {
    if (!input.used.has(style.id)) continue
    if (own.has(style.id) || input.isBuiltin(style.id)) {
      adopted.push(style.id)
      continue
    }
    added.push(style)
    own.add(style.id)
  }
  const missing = [...input.used].filter(
    (id) => !own.has(id) && !input.isBuiltin(id),
  )
  return {
    list: added.length === 0 ? input.own : [...input.own, ...added],
    carry: { added: added.map((style) => style.id), adopted, missing },
  }
}

/**
 * 过滤出最终保留在配置中的已粘贴实体标识。
 * @param config 粘贴后的配置
 * @param wanted 期望选中的实体标识集合
 */
function landedIds(
  config: Twin2dConfig,
  wanted: Twin2dPastedIds,
): Twin2dPastedIds {
  /**
   * 过滤出列表中仍存在的标识。
   * @param list 目标实体列表
   * @param ids 待过滤的标识列表
   */
  const keep = (
    list: readonly { id: string }[],
    ids: readonly string[],
  ): readonly string[] => {
    const alive = idsOf(list)
    return ids.filter((id) => alive.has(id))
  }
  return {
    nodes: keep(config.nodes, wanted.nodes),
    edges: keep(config.edges, wanted.edges),
    marks: keep(config.marks, wanted.marks),
  }
}

/** 一次实体粘贴的入参。 */
export interface Twin2dPasteInput {
  config: Twin2dConfig
  clip: Twin2dEntityClip
  /** 副本相对原件的设计坐标位移。 */
  offset: Pt
  makeId?: Twin2dIdFactory
}

/** 三类实体重发标识后的副本集合。 */
interface PasteCopies {
  nodes: Reissued<Twin2dNode>
  edges: Reissued<Twin2dEdge>
  marks: Reissued<Twin2dMark>
}

/**
 * 为载荷中的三类实体分别克隆并重发标识。
 * @param clip 实体剪贴板载荷
 * @param config 当前配置
 * @param makeId 标识生成函数
 */
function pasteCopies(
  clip: Twin2dEntityClip,
  config: Twin2dConfig,
  makeId: Twin2dIdFactory,
): PasteCopies {
  return {
    nodes: reissue(
      clip.nodes,
      TWIN_2D_NODE_ID_PREFIX,
      idsOf(config.nodes),
      makeId,
    ),
    edges: reissue(
      clip.edges,
      TWIN_2D_EDGE_ID_PREFIX,
      idsOf(config.edges),
      makeId,
    ),
    marks: reissue(
      clip.marks,
      TWIN_2D_MARK_ID_PREFIX,
      idsOf(config.marks),
      makeId,
    ),
  }
}

/** 节点样式与连线样式的合并结果。 */
interface PasteStyles {
  styles: { list: readonly Twin2dNodeStyle[]; carry: Twin2dStyleCarry }
  edgeStyles: { list: readonly Twin2dEdgeStyle[]; carry: Twin2dStyleCarry }
}

/**
 * 合并粘贴实体所需的节点样式与连线样式。
 * @param clip 实体剪贴板载荷
 * @param config 当前配置
 * @param edges 实际保留的连线列表
 */
function pasteStyles(
  clip: Twin2dEntityClip,
  config: Twin2dConfig,
  edges: readonly Twin2dEdge[],
): PasteStyles {
  return {
    styles: carryStyles({
      carried: clip.styles,
      own: config.styles,
      used: new Set(clip.nodes.map((node) => node.styleId)),
      isBuiltin: (id) => TWIN_2D_BUILTIN_NODE_STYLE_MAP.has(id),
    }),
    edgeStyles: carryStyles({
      carried: clip.edgeStyles,
      own: config.edgeStyles,
      used: new Set(edges.map((edge) => edge.styleId)),
      isBuiltin: (id) => TWIN_2D_EDGE_PRESETS.some((style) => style.id === id),
    }),
  }
}

/**
 * 将实体剪贴板载荷粘贴进目标配置并返回结果。
 * @param input 粘贴配置、载荷、位移与标识工厂
 */
export function pasteTwin2dEntities(input: Twin2dPasteInput): Twin2dPasted {
  const { config, clip, offset } = input
  const copies = pasteCopies(clip, config, input.makeId ?? newTwin2dId)
  const nodes = [
    ...config.nodes,
    ...copies.nodes.list.map((node) => movedNode(node, offset)),
  ]
  const marks = [
    ...config.marks,
    ...copies.marks.list.map((mark) => movedMark(mark, offset)),
  ]
  const drawn = pastedEdges({
    edges: copies.edges.list,
    nodeIds: copies.nodes.ids,
    alive: idsOf(nodes),
    offset,
  })
  const carried = pasteStyles(clip, config, drawn.edges)
  const next = normalizeTwin2dConfig({
    ...config,
    styles: carried.styles.list,
    edgeStyles: carried.edgeStyles.list,
    nodes,
    edges: [...config.edges, ...drawn.edges],
    marks,
  })
  return {
    config: next,
    ids: landedIds(next, {
      nodes: [...copies.nodes.ids.values()],
      edges: [...copies.edges.ids.values()],
      marks: [...copies.marks.ids.values()],
    }),
    styles: carried.styles.carry,
    edgeStyles: carried.edgeStyles.carry,
    droppedEdges: drawn.dropped,
  }
}

/**
 * 将图元列表打包为剪贴板载荷，列表为空时返回 null。
 * @param prims 待复制的图元子树列表
 * @param now 获取时间戳的时钟函数
 */
export function twin2dPrimClip(
  prims: readonly Twin2dPrim[],
  now: Twin2dClock = Date.now,
): Twin2dPrimClip | null {
  if (prims.length === 0) return null
  return {
    kind: 'prims',
    version: TWIN_2D_CLIPBOARD_VERSION,
    stampMs: now(),
    prims,
  }
}

/** 粘贴图元时统一使用通用前缀生成新标识。 */
const RESEED_FRESH: Twin2dPrimReseed = () => TWIN_2D_PRIM_ID_PREFIX // 图元粘贴新标识前缀生成函数

/** 一次图元粘贴的入参。 */
export interface Twin2dPrimPasteInput {
  /** 目标图元列表。 */
  list: readonly Twin2dPrim[]
  clip: Twin2dPrimClip
  /** 样式中已占用的全部图元标识。 */
  taken: ReadonlySet<string>
  makeId?: Twin2dIdFactory
}

/** 一次图元粘贴的结果。 */
export interface Twin2dPrimsPasted {
  list: readonly Twin2dPrim[]
  /** 粘贴生成的顶层副本标识列表。 */
  ids: readonly string[]
}

/**
 * 重发全部层级标识并将图元载荷追加至目标列表末尾。
 * @param input 目标列表、载荷、已占用标识与标识工厂
 */
export function pasteTwin2dPrims(
  input: Twin2dPrimPasteInput,
): Twin2dPrimsPasted {
  const makeId = input.makeId ?? newTwin2dId
  const taken = new Set(input.taken)
  const copies = input.clip.prims.map((prim) =>
    remintTwin2dPrim(prim, taken, makeId, RESEED_FRESH),
  )
  if (copies.length === 0) return { list: input.list, ids: [] }
  return {
    list: [...input.list, ...copies],
    ids: copies.map((prim) => prim.id),
  }
}

/**
 * 解析并校验实体剪贴板载荷，全空时返回 null。
 * @param raw 原始载荷对象
 * @param stampMs 复制时间戳
 */
function parseEntityClip(
  raw: Record<string, unknown>,
  stampMs: number,
): Twin2dEntityClip | null {
  const nodes = normalizeNodes(raw.nodes)
  const edgeNodeIds = stringList(raw.edgeNodeIds)
  const edges = normalizeEdges(
    raw.edges,
    new Set([...nodes.map((node) => node.id), ...edgeNodeIds]),
  )
  const marks = normalizeMarks(raw.marks)
  if (nodes.length + edges.length + marks.length === 0) return null
  return {
    kind: 'entities',
    version: TWIN_2D_CLIPBOARD_VERSION,
    stampMs,
    nodes,
    edges,
    marks,
    edgeNodeIds,
    styles: normalizeNodeStyles(raw.styles),
    edgeStyles: normalizeEdgeStyles(raw.edgeStyles),
  }
}

/**
 * 解析并归一化原始剪贴板载荷，无效时返回 null。
 * @param raw 反序列化后的原始值
 */
export function parseTwin2dClip(raw: unknown): Twin2dClip | null {
  if (!isRecord(raw)) return null
  if (raw.version !== TWIN_2D_CLIPBOARD_VERSION) return null
  const stampMs = raw.stampMs
  if (typeof stampMs !== 'number' || !Number.isFinite(stampMs)) return null
  if (raw.kind === 'entities') return parseEntityClip(raw, stampMs)
  if (raw.kind !== 'prims') return null
  const prims = normalizePrims(raw.prims, 0)
  if (prims.length === 0) return null
  return { kind: 'prims', version: TWIN_2D_CLIPBOARD_VERSION, stampMs, prims }
}

/** 双通道 2D 剪贴板接口。 */
export interface Twin2dClipboard {
  /** 写入剪贴板载荷。 */
  write: (clip: Twin2dClip) => void
  /** 读取时间最新的剪贴板载荷。 */
  read: () => Twin2dClip | null
  /**
   * 计算下一次粘贴的递增偏移量。
   * @param stepPx 单步偏移设计像素
   */
  nextOffset: (stepPx?: number) => Pt
}

/** 剪贴板实例内部状态。 */
interface ClipboardState {
  memory: Twin2dClip | null
  seq: number
  key: string
}

/**
 * 更新内存载荷并重置连续粘贴偏移计数。
 * @param state 剪贴板状态
 * @param clip 新的剪贴板载荷
 */
function adopt(state: ClipboardState, clip: Twin2dClip): void {
  state.memory = clip
  state.seq = 0
}

/**
 * 从持久化存储读取并解析剪贴板载荷。
 * @param key 存储键名
 */
function stored(key: string): Twin2dClip | null {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return null
    return parseTwin2dClip(JSON.parse(raw))
  } catch {
    return null
  }
}

/**
 * 创建独立的 2D 孪生剪贴板实例。
 * @param key 持久化存储键名
 */
export function createTwin2dClipboard(
  key: string = TWIN_2D_CLIPBOARD_KEY,
): Twin2dClipboard {
  const state: ClipboardState = { memory: null, seq: 0, key }
  return {
    write: (clip) => {
      adopt(state, clip)
      try {
        localStorage.setItem(state.key, JSON.stringify(clip))
        // eslint-disable-next-line no-empty
      } catch {}
    },
    read: () => {
      const outside = stored(state.key)
      const held = state.memory
      if (
        outside !== null &&
        (held === null || outside.stampMs > held.stampMs)
      ) {
        adopt(state, outside)
      }
      return state.memory
    },
    nextOffset: (stepPx = TWIN_2D_DEFAULT_GRID) => {
      state.seq += 1
      return { x: state.seq * stepPx, y: state.seq * stepPx }
    },
  }
}

/**
 * 筛选出同标识但内容与载荷不同的样式标识列表。
 * @param adopted 沿用目标图定义的样式标识
 * @param carried 载荷携带的样式列表
 * @param own 粘贴前目标图的样式列表
 * @param builtinOf 内置样式查询函数
 */
function divergedIds<T extends { id: string }>(
  adopted: readonly string[],
  carried: readonly T[],
  own: readonly T[],
  builtinOf: (id: string) => T | undefined,
): string[] {
  return adopted.filter((id) => {
    const theirs = carried.find((style) => style.id === id)
    const ours = own.find((style) => style.id === id) ?? builtinOf(id)
    return JSON.stringify(theirs) !== JSON.stringify(ours)
  })
}

/**
 * 生成实体粘贴后的提示文案，无需提示时返回 null。
 * @param done 粘贴结果
 * @param clip 原始实体载荷
 * @param before 粘贴前的配置
 */
export function twin2dPasteNotice(
  done: Twin2dPasted,
  clip: Twin2dEntityClip,
  before: Twin2dConfig,
): string | null {
  const diverged = [
    ...divergedIds(done.styles.adopted, clip.styles, before.styles, (id) =>
      TWIN_2D_BUILTIN_NODE_STYLE_MAP.get(id),
    ),
    ...divergedIds(
      done.edgeStyles.adopted,
      clip.edgeStyles,
      before.edgeStyles,
      (id) => TWIN_2D_EDGE_PRESETS.find((style) => style.id === id),
    ),
  ]
  const missing = [...done.styles.missing, ...done.edgeStyles.missing]
  const parts: string[] = []
  if (diverged.length > 0) {
    parts.push(
      `沿用了本图同 id 的样式 ${diverged.join('、')}，外观可能与复制时不同`,
    )
  }
  if (missing.length > 0) parts.push(`本图里找不到样式 ${missing.join('、')}`)
  if (done.droppedEdges > 0) {
    parts.push(`${done.droppedEdges} 条连线的两端不在本图里，没有粘上`)
  }
  return parts.length === 0 ? null : parts.join('；')
}
