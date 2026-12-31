/**
 * @fileoverview 2D 孪生配置到数组绑定行的映射推导，提供节点有效槽位、行标签与行计数查询。
 */
import type { BindingRowLabel } from '@dt/contracts'

import {
  TWIN_2D_EDGE_BINDING_KEY,
  TWIN_2D_EDGE_ROW_SLOTS,
  TWIN_2D_NODE_BINDING_KEY,
  TWIN_2D_STATUS_BINDING_KEY,
  edgeRowFieldKey,
  nodeRowFieldKey,
  statusRowFieldKey,
} from './constants'
import { TWIN_2D_BUILTIN_NODE_STYLE_MAP } from './presets/nodes'
import { uniqueBy } from './sanitize'
import { twin2dNodeScope, twin2dSlotRefs, twin2dStyleScope } from './slotRefs'
import type {
  Twin2dConfig,
  Twin2dEdge,
  Twin2dNode,
  Twin2dNodeStyle,
  Twin2dSlot,
} from './types'

/** 单个数组绑定行与目标实体的对应描述。 */
export interface Twin2dBindingRow {
  /** 所属数组绑定槽键。 */
  slotKey: string
  /** 绑定行序号。 */
  index: number
  /** 绑定字段键。 */
  fieldKey: string
  /** 目标节点或连线标识。 */
  entityId: string
  /** 目标节点的槽位键，非节点读数行为空串。 */
  entitySlot: string
  /** 数组行内子槽名称。 */
  sub: string
  /** 绑定行显示标题。 */
  label: string
}

const EDGE_ROW_SUB = TWIN_2D_EDGE_ROW_SLOTS[0] // 连线绑定行默认挂载的子槽

// 需要统计行数的数组绑定槽列表
const ARRAY_SLOTS = [
  TWIN_2D_NODE_BINDING_KEY,
  TWIN_2D_STATUS_BINDING_KEY,
  TWIN_2D_EDGE_BINDING_KEY,
] as const

/**
 * 优先返回去空白后的名称，否则回退到标识。
 * @param name 显示名称
 * @param fallback 回退标识
 */
function nameOr(name: string, fallback: string): string {
  return name.trim() === '' ? fallback : name.trim()
}

/**
 * 创建按标识查询节点样式的解析函数，文档样式优先于内置样式。
 * @param config 归一化后的 2D 孪生配置
 */
export function twin2dStyleResolver(
  config: Twin2dConfig,
): (styleId: string) => Twin2dNodeStyle | null {
  const inDoc = new Map(config.styles.map((style) => [style.id, style]))
  return (styleId) =>
    inDoc.get(styleId) ?? TWIN_2D_BUILTIN_NODE_STYLE_MAP.get(styleId) ?? null
}

/**
 * 收集节点样式与实例中静态引用的全部槽位键。
 * @param style 节点样式
 * @param node 节点实例
 * @param available 该节点可用的槽位集合
 */
function referencedSlots(
  style: Twin2dNodeStyle,
  node: Twin2dNode,
  available: readonly Twin2dSlot[],
): Set<string> {
  const refs = [
    ...twin2dSlotRefs({ ...twin2dStyleScope(style), slots: available }),
    ...twin2dSlotRefs({ ...twin2dNodeScope(node), slots: [] }),
  ]
  return new Set(refs.map((ref) => ref.key))
}

/**
 * 获取指定节点按文档序排列的有效非派生槽位。
 * @param config 归一化后的 2D 孪生配置
 * @param nodeId 节点标识
 */
export function effectiveSlotsOf(
  config: Twin2dConfig,
  nodeId: string,
): Twin2dSlot[] {
  const node = config.nodes.find((item) => item.id === nodeId)
  if (node === undefined) return []
  return effectiveSlotsFor(node, twin2dStyleResolver(config)(node.styleId))
}

/**
 * 根据已知节点与样式筛选有效非派生槽位。
 * @param node 节点实例
 * @param style 节点样式，缺失时为 null
 */
function effectiveSlotsFor(
  node: Twin2dNode,
  style: Twin2dNodeStyle | null,
): Twin2dSlot[] {
  if (style === null) return []
  const available = uniqueBy([...style.slots, ...node.slots], (s) => s.key)
  const used = referencedSlots(style, node, available)
  return available.filter(
    (slot) => slot.kind !== 'derived' && used.has(slot.key),
  )
}

/**
 * 生成所有节点读数对应的绑定行。
 * @param config 归一化后的 2D 孪生配置
 */
function nodeValueRows(config: Twin2dConfig): Twin2dBindingRow[] {
  const rows: Twin2dBindingRow[] = []
  const styleOf = twin2dStyleResolver(config)
  for (const node of config.nodes) {
    for (const slot of effectiveSlotsFor(node, styleOf(node.styleId))) {
      const index = rows.length
      rows.push({
        slotKey: TWIN_2D_NODE_BINDING_KEY,
        index,
        fieldKey: nodeRowFieldKey(index),
        entityId: node.id,
        entitySlot: slot.key,
        sub: 'value',
        label: `${nameOr(node.label, node.id)} · ${nameOr(slot.label, slot.key)}`,
      })
    }
  }
  return rows
}

/**
 * 生成所有节点状态对应的绑定行。
 * @param config 归一化后的 2D 孪生配置
 */
function nodeStatusRows(config: Twin2dConfig): Twin2dBindingRow[] {
  return config.nodes.map((node, index) => ({
    slotKey: TWIN_2D_STATUS_BINDING_KEY,
    index,
    fieldKey: statusRowFieldKey(index),
    entityId: node.id,
    entitySlot: '',
    sub: 'status',
    label: nameOr(node.label, node.id),
  }))
}

/**
 * 解析连线端点节点的显示名称。
 * @param nodes 节点标识到节点实例的映射
 * @param nodeId 端点节点标识
 */
function endpointName(
  nodes: ReadonlyMap<string, Twin2dNode>,
  nodeId: string,
): string {
  return nameOr(nodes.get(nodeId)?.label ?? '', nodeId)
}

/**
 * 生成连线绑定行的显示标题。
 * @param nodes 节点标识到节点实例的映射
 * @param edge 连线实例
 */
function edgeLabel(
  nodes: ReadonlyMap<string, Twin2dNode>,
  edge: Twin2dEdge,
): string {
  const from = endpointName(nodes, edge.from.nodeId)
  const to = endpointName(nodes, edge.to.nodeId)
  return `${from} → ${to}`
}

/**
 * 生成所有连线读数对应的绑定行。
 * @param config 归一化后的 2D 孪生配置
 */
function edgeValueRows(config: Twin2dConfig): Twin2dBindingRow[] {
  const nodes = new Map(config.nodes.map((node) => [node.id, node]))
  return config.edges.map((edge, index) => ({
    slotKey: TWIN_2D_EDGE_BINDING_KEY,
    index,
    fieldKey: edgeRowFieldKey(index, EDGE_ROW_SUB),
    entityId: edge.id,
    entitySlot: '',
    sub: EDGE_ROW_SUB,
    label: edgeLabel(nodes, edge),
  }))
}

/**
 * 展开归一化配置对应的全部绑定行。
 * @param config 归一化后的 2D 孪生配置
 */
export function twin2dBindingRows(config: Twin2dConfig): Twin2dBindingRow[] {
  return [
    ...nodeValueRows(config),
    ...nodeStatusRows(config),
    ...edgeValueRows(config),
  ]
}

/**
 * 构建字段键到绑定行组标题的映射表。
 * @param config 归一化后的 2D 孪生配置
 */
export function twin2dRowLabels(
  config: Twin2dConfig,
): Readonly<Record<string, BindingRowLabel>> {
  const labels: Record<string, BindingRowLabel> = {}
  for (const row of twin2dBindingRows(config)) {
    labels[row.fieldKey] = { title: row.label, id: row.entityId }
  }
  return labels
}

/**
 * 统计各数组绑定槽对应的总行数。
 * @param config 归一化后的 2D 孪生配置
 */
export function twin2dRowCounts(
  config: Twin2dConfig,
): Readonly<Record<string, number>> {
  const rows = twin2dBindingRows(config)
  const counts: Record<string, number> = {}
  for (const slotKey of ARRAY_SLOTS) {
    counts[slotKey] = rows.filter((row) => row.slotKey === slotKey).length
  }
  return counts
}

/**
 * 筛选指定节点或连线占用的全部绑定行并保留原始行号。
 * @param config 归一化后的 2D 孪生配置
 * @param entityId 节点或连线标识
 */
export function twin2dRowsOfEntity(
  config: Twin2dConfig,
  entityId: string,
): Twin2dBindingRow[] {
  return twin2dBindingRows(config).filter((row) => row.entityId === entityId)
}
