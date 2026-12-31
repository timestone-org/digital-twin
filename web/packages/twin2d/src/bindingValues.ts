/**
 * @fileoverview 将模块绑定值袋映射为 2D 孪生运行态节点槽位读数、节点状态与连线读数，并计算派生槽位。
 */
import { twin2dBindingRows, twin2dStyleResolver } from './bindingRows'
import {
  TWIN_2D_EDGE_BINDING_KEY,
  TWIN_2D_NODE_BINDING_KEY,
  TWIN_2D_STATUS_BINDING_KEY,
} from './constants'
import { evalExpr } from './expr'
import { isRecord, toArray } from './sanitize'
import type { Twin2dBindingRow } from './bindingRows'
import type { Twin2dRowSlot } from './constants'
import type { Twin2dSlotValues } from './expr'
import type { Twin2dSlotRead } from './paintText'
import type {
  Twin2dConfig,
  Twin2dNode,
  Twin2dNodeStyle,
  Twin2dSlot,
} from './types'

/** 单条连线的原始读数集合。 */
export interface Twin2dEdgeReading {
  /** 活跃状态原值。 */
  active: unknown
  /** 流向原值。 */
  direction: unknown
  /** 标签数值原值。 */
  value: unknown
}

/** 按实体标识索引的 2D 孪生运行态读数。 */
export interface Twin2dLiveValues {
  /** 节点标识到槽位读数表的映射。 */
  slots: Readonly<Record<string, Twin2dSlotValues>>
  /** 节点标识到状态原值的映射。 */
  status: Readonly<Record<string, unknown>>
  /** 连线标识到连线读数的映射。 */
  edges: Readonly<Record<string, Twin2dEdgeReading>>
  /** 读取指定节点的槽位定义与当前值。 */
  readSlot: (nodeId: string, key: string) => Twin2dSlotRead | null
}

/**
 * 读取数组绑定行中指定子槽的值，非有限数视为缺失。
 * @param rows 数组绑定槽的值列表
 * @param index 绑定行序号
 * @param sub 行内子槽名称
 */
function readRowSlot(
  rows: unknown,
  index: number,
  sub: Twin2dRowSlot,
): unknown {
  const row = toArray(rows)[index]
  if (!isRecord(row)) return undefined
  const value = row[sub]
  if (typeof value === 'number' && !Number.isFinite(value)) return undefined
  return value
}

/**
 * 合并节点样式与节点实例的槽位定义，同键保留样式定义。
 * @param style 节点样式，缺失时为 null
 * @param node 节点实例
 */
function slotDefsOf(
  style: Twin2dNodeStyle | null,
  node: Twin2dNode,
): Map<string, Twin2dSlot> {
  const defs = new Map<string, Twin2dSlot>()
  for (const slot of [...(style?.slots ?? []), ...node.slots]) {
    if (!defs.has(slot.key)) defs.set(slot.key, slot)
  }
  return defs
}

/**
 * 提取节点实时槽位读数映射。
 * @param rows 全部绑定行
 * @param bag 节点读数数组槽的值
 */
function liveReadings(
  rows: readonly Twin2dBindingRow[],
  bag: unknown,
): Map<string, Map<string, unknown>> {
  const out = new Map<string, Map<string, unknown>>()
  for (const row of rows) {
    if (row.slotKey !== TWIN_2D_NODE_BINDING_KEY) continue
    const value = readRowSlot(bag, row.index, 'value')
    if (value === undefined) continue
    const slots = out.get(row.entityId) ?? new Map<string, unknown>()
    slots.set(row.entitySlot, value)
    out.set(row.entityId, slots)
  }
  return out
}

/**
 * 提取节点状态原值映射。
 * @param rows 全部绑定行
 * @param bag 节点状态数组槽的值
 */
function statusReadings(
  rows: readonly Twin2dBindingRow[],
  bag: unknown,
): Map<string, unknown> {
  const out = new Map<string, unknown>()
  for (const row of rows) {
    if (row.slotKey !== TWIN_2D_STATUS_BINDING_KEY) continue
    const value = readRowSlot(bag, row.index, 'status')
    if (value !== undefined) out.set(row.entityId, value)
  }
  return out
}

/**
 * 读取单条连线的三个子槽读数，全缺省时返回 null。
 * @param bag 连线读数数组槽的值
 * @param index 连线行序号
 */
function edgeReading(bag: unknown, index: number): Twin2dEdgeReading | null {
  const active = readRowSlot(bag, index, 'active')
  const direction = readRowSlot(bag, index, 'direction')
  const value = readRowSlot(bag, index, 'value')
  if (active === undefined && direction === undefined && value === undefined) {
    return null
  }
  return {
    active: active ?? null,
    direction: direction ?? null,
    value: value ?? null,
  }
}

/**
 * 提取连线读数映射。
 * @param rows 全部绑定行
 * @param bag 连线读数数组槽的值
 */
function edgeReadings(
  rows: readonly Twin2dBindingRow[],
  bag: unknown,
): Map<string, Twin2dEdgeReading> {
  const out = new Map<string, Twin2dEdgeReading>()
  for (const row of rows) {
    if (row.slotKey !== TWIN_2D_EDGE_BINDING_KEY) continue
    const reading = edgeReading(bag, row.index)
    if (reading !== null) out.set(row.entityId, reading)
  }
  return out
}

/**
 * 基于实时读数补充计算节点的派生槽位值。
 * @param defs 节点可用的槽位定义表
 * @param live 节点实时读数表
 */
function withDerived(
  defs: ReadonlyMap<string, Twin2dSlot>,
  live: Twin2dSlotValues | undefined,
): Twin2dSlotValues {
  const base: Twin2dSlotValues = live ?? new Map<string, unknown>()
  const out = new Map<string, unknown>(base)
  for (const slot of defs.values()) {
    if (slot.expr === null) continue
    const value = evalExpr(slot.expr, base, defs)
    if (value !== null) out.set(slot.key, value)
  }
  return out
}

/**
 * 将映射转换为无原型字典对象。
 * @param entries 实体标识到值的映射
 */
function protoFreeTable<T>(
  entries: ReadonlyMap<string, T>,
): Readonly<Record<string, T>> {
  const table: Record<string, T> = Object.fromEntries(entries)
  Object.setPrototypeOf(table, null)
  return table
}

/**
 * 查询指定节点与槽位键的定义及当前读数。
 * @param defs 节点到槽位定义表的映射
 * @param values 节点到槽位读数表的映射
 * @param nodeId 节点标识
 * @param key 槽位键
 */
function readOf(
  defs: ReadonlyMap<string, ReadonlyMap<string, Twin2dSlot>>,
  values: ReadonlyMap<string, Twin2dSlotValues>,
  nodeId: string,
  key: string,
): Twin2dSlotRead | null {
  const slot = defs.get(nodeId)?.get(key)
  if (slot === undefined) return null
  return {
    slot,
    value: values.get(nodeId)?.get(key) ?? null,
    state: 'ok',
    reason: '',
  }
}

/**
 * 将模块绑定值袋解析为按实体标识索引的运行态读数。
 * @param config 归一化后的 2D 孪生配置
 * @param values 模块绑定值字典
 */
export function twin2dValues(
  config: Twin2dConfig,
  values: Record<string, unknown>,
): Twin2dLiveValues {
  const rows = twin2dBindingRows(config)
  const styleFor = twin2dStyleResolver(config)
  const live = liveReadings(rows, values[TWIN_2D_NODE_BINDING_KEY])
  const defs = new Map<string, ReadonlyMap<string, Twin2dSlot>>()
  const read = new Map<string, Twin2dSlotValues>()
  for (const node of config.nodes) {
    const own = slotDefsOf(styleFor(node.styleId), node)
    defs.set(node.id, own)
    const slots = withDerived(own, live.get(node.id))
    if (slots.size > 0) read.set(node.id, slots)
  }
  const status = statusReadings(rows, values[TWIN_2D_STATUS_BINDING_KEY])
  const edges = edgeReadings(rows, values[TWIN_2D_EDGE_BINDING_KEY])
  return {
    slots: protoFreeTable(read),
    status: protoFreeTable(status),
    edges: protoFreeTable(edges),
    readSlot: (nodeId, key) => readOf(defs, read, nodeId, key),
  }
}
