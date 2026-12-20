/**
 * @fileoverview 节点样式、连线样式及其端口、槽位、变体集合的纯变更与查询工具。
 */
import {
  TWIN_2D_BUILTIN_NODE_STYLES,
  TWIN_2D_BUILTIN_NODE_STYLE_MAP,
  TWIN_2D_EDGE_PRESETS,
  normalizeEdgeStyles,
  normalizeNodeStyles,
  normalizePorts,
  normalizeSlots,
  normalizeVariants,
  twin2dStyleResolver,
} from '@dt/twin2d'
import type {
  Twin2dConfig,
  Twin2dEdgeStyle,
  Twin2dNodeStyle,
  Twin2dPort,
  Twin2dSlot,
  Twin2dVariant,
} from '@dt/twin2d'

import { freshTwin2dId, newTwin2dId, orderList } from './nodeOps'
import type { Twin2dAdded, Twin2dIdFactory, Twin2dOrderMove } from './nodeOps'
import type { Twin2dEntityKind } from './types'

export const TWIN_2D_STYLE_ID_PREFIX = 'style' // 节点样式 id 前缀
export const TWIN_2D_EDGE_STYLE_ID_PREFIX = 'edge-style' // 连线样式 id 前缀
export const TWIN_2D_PORT_ID_PREFIX = 'port' // 端口 id 前缀
export const TWIN_2D_SLOT_KEY_PREFIX = 'slot' // 槽位键前缀
export const TWIN_2D_VARIANT_ID_PREFIX = 'variant' // 变体 id 前缀

// 样式来源档位
export const TWIN_2D_STYLE_ORIGINS = [
  'builtin',
  'override',
  'custom',
  'missing',
] as const

/** 样式来源类型。 */
export type Twin2dStyleOrigin = (typeof TWIN_2D_STYLE_ORIGINS)[number]

/** 删除样式的结果，包含新配置及将悬空的引用实体 id。 */
export interface Twin2dStyleRemoval {
  config: Twin2dConfig
  /** 删除后失去有效样式的引用实体 id 列表。 */
  dangling: readonly string[]
}

/** 可指定可选标识的种子基础类型。 */
interface Seeded {
  id?: string
}

/** 新建端口的种子类型。 */
export type Twin2dPortSeed = Partial<Omit<Twin2dPort, 'id'>> & Seeded

/** 新建槽位的种子类型。 */
export type Twin2dSlotSeed = Partial<Omit<Twin2dSlot, 'key'>> & { key?: string }

/** 新建变体的种子类型。 */
export type Twin2dVariantSeed = Partial<Omit<Twin2dVariant, 'id'>>

// 预置连线样式 id 映射表
const EDGE_PRESET_MAP: ReadonlyMap<string, Twin2dEdgeStyle> = new Map(
  TWIN_2D_EDGE_PRESETS.map((style): [string, Twin2dEdgeStyle] => [
    style.id,
    style,
  ]),
)

/**
 * 收集列表中的全部标识集合。
 * @param list 含 id 字段的条目列表
 */
function idsOf(list: readonly { id: string }[]): Set<string> {
  return new Set(list.map((item) => item.id))
}

/**
 * 解析新条目标识，优先校验指定值，为空时自动生成。
 * @param wanted 指定的标识
 * @param prefix 自动生成时的前缀
 * @param taken 已占用的标识集合
 * @param makeId 标识生成函数
 */
function wantedOrFresh(
  wanted: string,
  prefix: string,
  taken: ReadonlySet<string>,
  makeId: Twin2dIdFactory,
): string {
  const asked = wanted.trim()
  if (asked === '') return freshTwin2dId(prefix, taken, makeId)
  return taken.has(asked) ? '' : asked
}

/**
 * 查找指定 id 当前生效的节点样式。
 * @param config 当前配置
 * @param id 样式 id
 */
export function twin2dNodeStyleOf(
  config: Twin2dConfig,
  id: string,
): Twin2dNodeStyle | null {
  return twin2dStyleResolver(config)(id)
}

/**
 * 查找指定 id 当前生效的连线样式。
 * @param config 当前配置
 * @param id 样式 id
 */
export function twin2dEdgeStyleOf(
  config: Twin2dConfig,
  id: string,
): Twin2dEdgeStyle | null {
  const inDoc = config.edgeStyles.find((style) => style.id === id)
  return inDoc ?? EDGE_PRESET_MAP.get(id) ?? null
}

/**
 * 判断指定实体或样式 id 在当前配置下是否可解析。
 * @param config 当前配置
 * @param kind 实体类别
 * @param id 实体或样式 id
 */
export function twin2dEntityExists(
  config: Twin2dConfig,
  kind: Twin2dEntityKind,
  id: string,
): boolean {
  if (kind === 'styles') return twin2dNodeStyleOf(config, id) !== null
  if (kind === 'edgeStyles') return twin2dEdgeStyleOf(config, id) !== null
  const rows: readonly { id: string }[] = config[kind]
  return rows.some((row) => row.id === id)
}

/**
 * 根据文档与预置存在情况确定样式来源类型。
 * @param inDoc 是否存在于文档中
 * @param inBuiltin 是否存在于预置库中
 */
function originOf(inDoc: boolean, inBuiltin: boolean): Twin2dStyleOrigin {
  if (inDoc) return inBuiltin ? 'override' : 'custom'
  return inBuiltin ? 'builtin' : 'missing'
}

/**
 * 获取指定节点样式的来源类型。
 * @param config 当前配置
 * @param id 样式 id
 */
export function twin2dNodeStyleOrigin(
  config: Twin2dConfig,
  id: string,
): Twin2dStyleOrigin {
  return originOf(
    config.styles.some((style) => style.id === id),
    TWIN_2D_BUILTIN_NODE_STYLE_MAP.has(id),
  )
}

/**
 * 获取指定连线样式的来源类型。
 * @param config 当前配置
 * @param id 样式 id
 */
export function twin2dEdgeStyleOrigin(
  config: Twin2dConfig,
  id: string,
): Twin2dStyleOrigin {
  return originOf(
    config.edgeStyles.some((style) => style.id === id),
    EDGE_PRESET_MAP.has(id),
  )
}

/**
 * 获取引用指定节点样式的全部节点 id。
 * @param config 当前配置
 * @param id 样式 id
 */
export function twin2dNodeStyleUsage(
  config: Twin2dConfig,
  id: string,
): readonly string[] {
  return config.nodes
    .filter((node) => node.styleId === id)
    .map((node) => node.id)
}

/**
 * 获取引用指定连线样式的全部连线 id。
 * @param config 当前配置
 * @param id 样式 id
 */
export function twin2dEdgeStyleUsage(
  config: Twin2dConfig,
  id: string,
): readonly string[] {
  return config.edges
    .filter((edge) => edge.styleId === id)
    .map((edge) => edge.id)
}

/**
 * 合并预置与文档中的节点样式列表，保持预置顺序并将自定义样式追加在末尾。
 * @param styles 文档中的节点样式列表
 */
export function twin2dMergedNodeStyles(
  styles: readonly Twin2dNodeStyle[],
): readonly Twin2dNodeStyle[] {
  const inDoc = new Map(styles.map((style) => [style.id, style]))
  const builtin = TWIN_2D_BUILTIN_NODE_STYLES.map(
    (style) => inDoc.get(style.id) ?? style,
  )
  const own = styles.filter(
    (style) => !TWIN_2D_BUILTIN_NODE_STYLE_MAP.has(style.id),
  )
  return [...builtin, ...own]
}

/**
 * 合并预置与文档中的连线样式列表。
 * @param edgeStyles 文档中的连线样式列表
 */
export function twin2dMergedEdgeStyles(
  edgeStyles: readonly Twin2dEdgeStyle[],
): readonly Twin2dEdgeStyle[] {
  const inDoc = new Map(edgeStyles.map((style) => [style.id, style]))
  const preset = TWIN_2D_EDGE_PRESETS.map(
    (style) => inDoc.get(style.id) ?? style,
  )
  const own = edgeStyles.filter((style) => !EDGE_PRESET_MAP.has(style.id))
  return [...preset, ...own]
}

/**
 * 将节点样式写入文档（同 id 覆盖，否则追加）。
 * @param config 当前配置
 * @param style 目标节点样式
 */
export function writeNodeStyle(
  config: Twin2dConfig,
  style: Twin2dNodeStyle,
): Twin2dConfig {
  const hit = config.styles.some((item) => item.id === style.id)
  const styles = hit
    ? config.styles.map((item) => (item.id === style.id ? style : item))
    : [...config.styles, style]
  return { ...config, styles }
}

/**
 * 将连线样式写入文档（同 id 覆盖，否则追加）。
 * @param config 当前配置
 * @param style 目标连线样式
 */
export function writeEdgeStyle(
  config: Twin2dConfig,
  style: Twin2dEdgeStyle,
): Twin2dConfig {
  const hit = config.edgeStyles.some((item) => item.id === style.id)
  const edgeStyles = hit
    ? config.edgeStyles.map((item) => (item.id === style.id ? style : item))
    : [...config.edgeStyles, style]
  return { ...config, edgeStyles }
}

/**
 * 新增一个节点样式并追加到文档样式表末尾。
 * @param config 当前配置
 * @param seed 新样式初始字段
 * @param makeId 可选的 id 生成函数
 */
export function addNodeStyle(
  config: Twin2dConfig,
  seed: Partial<Omit<Twin2dNodeStyle, 'id'>>,
  makeId: Twin2dIdFactory = newTwin2dId,
): Twin2dAdded {
  const id = freshTwin2dId(
    TWIN_2D_STYLE_ID_PREFIX,
    idsOf(config.styles),
    makeId,
  )
  const styles = [...config.styles, ...normalizeNodeStyles([{ ...seed, id }])]
  return { config: { ...config, styles }, id }
}

/**
 * 复制指定节点样式并追加到文档样式表末尾。
 * @param config 当前配置
 * @param source 待复制的节点样式
 * @param makeId 可选的 id 生成函数
 */
export function duplicateNodeStyle(
  config: Twin2dConfig,
  source: Twin2dNodeStyle,
  makeId: Twin2dIdFactory = newTwin2dId,
): Twin2dAdded {
  const id = freshTwin2dId(source.id, idsOf(config.styles), makeId)
  const styles = [...config.styles, ...normalizeNodeStyles([{ ...source, id }])]
  return { config: { ...config, styles }, id }
}

/**
 * 更新指定节点样式的字段并写入文档。
 * @param config 当前配置
 * @param base 当前生效的节点样式
 * @param patch 待更新字段
 */
export function updateNodeStyle(
  config: Twin2dConfig,
  base: Twin2dNodeStyle,
  patch: Partial<Omit<Twin2dNodeStyle, 'id'>>,
): Twin2dConfig {
  return writeNodeStyle(config, { ...base, ...patch })
}

/**
 * 删除文档中的指定节点样式，并报告将失去样式的引用节点。
 * @param config 当前配置
 * @param id 样式 id
 */
export function removeNodeStyle(
  config: Twin2dConfig,
  id: string,
): Twin2dStyleRemoval {
  const styles = config.styles.filter((style) => style.id !== id)
  if (styles.length === config.styles.length) {
    return { config, dangling: [] }
  }
  const covered = TWIN_2D_BUILTIN_NODE_STYLE_MAP.has(id)
  return {
    config: { ...config, styles },
    dangling: covered ? [] : twin2dNodeStyleUsage(config, id),
  }
}

/**
 * 移除文档中对内置节点样式的覆盖以恢复默认定义。
 * @param config 当前配置
 * @param id 样式 id
 */
export function restoreBuiltinNodeStyle(
  config: Twin2dConfig,
  id: string,
): Twin2dConfig {
  if (!TWIN_2D_BUILTIN_NODE_STYLE_MAP.has(id)) return config
  const styles = config.styles.filter((style) => style.id !== id)
  return styles.length === config.styles.length ? config : { ...config, styles }
}

/**
 * 新增一个连线样式并追加到文档样式表末尾。
 * @param config 当前配置
 * @param seed 新样式初始字段
 * @param makeId 可选的 id 生成函数
 */
export function addEdgeStyle(
  config: Twin2dConfig,
  seed: Partial<Omit<Twin2dEdgeStyle, 'id'>>,
  makeId: Twin2dIdFactory = newTwin2dId,
): Twin2dAdded {
  const id = freshTwin2dId(
    TWIN_2D_EDGE_STYLE_ID_PREFIX,
    idsOf(config.edgeStyles),
    makeId,
  )
  const edgeStyles = [
    ...config.edgeStyles,
    ...normalizeEdgeStyles([{ ...seed, id }]),
  ]
  return { config: { ...config, edgeStyles }, id }
}

/**
 * 复制指定连线样式并追加到文档样式表末尾。
 * @param config 当前配置
 * @param source 待复制的连线样式
 * @param makeId 可选的 id 生成函数
 */
export function duplicateEdgeStyle(
  config: Twin2dConfig,
  source: Twin2dEdgeStyle,
  makeId: Twin2dIdFactory = newTwin2dId,
): Twin2dAdded {
  const id = freshTwin2dId(source.id, idsOf(config.edgeStyles), makeId)
  const edgeStyles = [
    ...config.edgeStyles,
    ...normalizeEdgeStyles([{ ...source, id }]),
  ]
  return { config: { ...config, edgeStyles }, id }
}

/**
 * 更新指定连线样式的字段并写入文档。
 * @param config 当前配置
 * @param base 当前生效的连线样式
 * @param patch 待更新字段
 */
export function updateEdgeStyle(
  config: Twin2dConfig,
  base: Twin2dEdgeStyle,
  patch: Partial<Omit<Twin2dEdgeStyle, 'id'>>,
): Twin2dConfig {
  return writeEdgeStyle(config, { ...base, ...patch })
}

/**
 * 删除文档中的指定连线样式，并报告将失去样式的引用连线。
 * @param config 当前配置
 * @param id 样式 id
 */
export function removeEdgeStyle(
  config: Twin2dConfig,
  id: string,
): Twin2dStyleRemoval {
  const edgeStyles = config.edgeStyles.filter((style) => style.id !== id)
  if (edgeStyles.length === config.edgeStyles.length) {
    return { config, dangling: [] }
  }
  const covered = EDGE_PRESET_MAP.has(id)
  return {
    config: { ...config, edgeStyles },
    dangling: covered ? [] : twin2dEdgeStyleUsage(config, id),
  }
}

/**
 * 移除文档中对内置连线样式的覆盖以恢复默认定义。
 * @param config 当前配置
 * @param id 样式 id
 */
export function restoreBuiltinEdgeStyle(
  config: Twin2dConfig,
  id: string,
): Twin2dConfig {
  if (!EDGE_PRESET_MAP.has(id)) return config
  const edgeStyles = config.edgeStyles.filter((style) => style.id !== id)
  return edgeStyles.length === config.edgeStyles.length
    ? config
    : { ...config, edgeStyles }
}

/**
 * 向节点样式添加端口。
 * @param config 当前配置
 * @param style 当前生效的节点样式
 * @param seed 新端口初始字段
 * @param makeId 可选的 id 生成函数
 */
export function addPort(
  config: Twin2dConfig,
  style: Twin2dNodeStyle,
  seed: Twin2dPortSeed,
  makeId: Twin2dIdFactory = newTwin2dId,
): Twin2dAdded {
  const id = wantedOrFresh(
    seed.id ?? '',
    TWIN_2D_PORT_ID_PREFIX,
    idsOf(style.ports),
    makeId,
  )
  if (id === '') return { config, id: null }
  const ports = [...style.ports, ...normalizePorts([{ ...seed, id }])]
  return { config: writeNodeStyle(config, { ...style, ports }), id }
}

/**
 * 从节点样式中移除指定端口。
 * @param config 当前配置
 * @param style 当前生效的节点样式
 * @param portId 待删除的端口 id
 */
export function removePort(
  config: Twin2dConfig,
  style: Twin2dNodeStyle,
  portId: string,
): Twin2dConfig {
  const ports = style.ports.filter((port) => port.id !== portId)
  if (ports.length === style.ports.length) return config
  return writeNodeStyle(config, { ...style, ports })
}

/**
 * 向节点样式末尾添加槽位。
 * @param config 当前配置
 * @param style 当前生效的节点样式
 * @param seed 新槽位初始字段
 * @param makeId 可选的键生成函数
 */
export function addSlot(
  config: Twin2dConfig,
  style: Twin2dNodeStyle,
  seed: Twin2dSlotSeed,
  makeId: Twin2dIdFactory = newTwin2dId,
): Twin2dAdded {
  const key = wantedOrFresh(
    seed.key ?? '',
    TWIN_2D_SLOT_KEY_PREFIX,
    new Set(style.slots.map((slot) => slot.key)),
    makeId,
  )
  if (key === '') return { config, id: null }
  const slots = [...style.slots, ...normalizeSlots([{ ...seed, key }])]
  return { config: writeNodeStyle(config, { ...style, slots }), id: key }
}

/**
 * 从节点样式中移除指定槽位。
 * @param config 当前配置
 * @param style 当前生效的节点样式
 * @param key 待删除的槽位键
 */
export function removeSlot(
  config: Twin2dConfig,
  style: Twin2dNodeStyle,
  key: string,
): Twin2dConfig {
  const slots = style.slots.filter((slot) => slot.key !== key)
  if (slots.length === style.slots.length) return config
  return writeNodeStyle(config, { ...style, slots })
}

/**
 * 向节点样式末尾添加变体，条件无效时返回原配置与 null id。
 * @param config 当前配置
 * @param style 当前生效的节点样式
 * @param seed 新变体初始字段
 * @param makeId 可选的 id 生成函数
 */
export function addVariant(
  config: Twin2dConfig,
  style: Twin2dNodeStyle,
  seed: Twin2dVariantSeed,
  makeId: Twin2dIdFactory = newTwin2dId,
): Twin2dAdded {
  const id = freshTwin2dId(
    TWIN_2D_VARIANT_ID_PREFIX,
    idsOf(style.variants),
    makeId,
  )
  const variants = [...style.variants, ...normalizeVariants([{ ...seed, id }])]
  if (variants.length === style.variants.length) return { config, id: null }
  return { config: writeNodeStyle(config, { ...style, variants }), id }
}

/**
 * 替换节点样式中的指定变体，不存在时返回原配置。
 * @param config 当前配置
 * @param style 当前生效的节点样式
 * @param next 更新后的变体
 */
export function updateVariant(
  config: Twin2dConfig,
  style: Twin2dNodeStyle,
  next: Twin2dVariant,
): Twin2dConfig {
  if (!style.variants.some((variant) => variant.id === next.id)) return config
  const variants = style.variants.map((variant) =>
    variant.id === next.id ? next : variant,
  )
  return writeNodeStyle(config, { ...style, variants })
}

/**
 * 从节点样式中移除指定变体。
 * @param config 当前配置
 * @param style 当前生效的节点样式
 * @param variantId 待删除的变体 id
 */
export function removeVariant(
  config: Twin2dConfig,
  style: Twin2dNodeStyle,
  variantId: string,
): Twin2dConfig {
  const variants = style.variants.filter((variant) => variant.id !== variantId)
  if (variants.length === style.variants.length) return config
  return writeNodeStyle(config, { ...style, variants })
}

/**
 * 调整指定变体在列表中的顺序。
 * @param config 当前配置
 * @param style 当前生效的节点样式
 * @param variantId 目标变体 id
 * @param move 顺序移动方式
 */
export function orderVariants(
  config: Twin2dConfig,
  style: Twin2dNodeStyle,
  variantId: string,
  move: Twin2dOrderMove,
): Twin2dConfig {
  const variants = orderList(style.variants, [variantId], move)
  if (variants === style.variants) return config
  return writeNodeStyle(config, { ...style, variants })
}
