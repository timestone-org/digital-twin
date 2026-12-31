/** @fileoverview 安全读取公式记号树节点字段与子节点列表的辅助工具。 */

/** 记号树中的单个节点对象。 */
export type NotationNode = Record<string, unknown>

/**
 * 判断值是否为非空普通对象。
 * @param value 待检查的值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 将任意值收敛为有效的记号节点；无效时返回 null。
 * @param value 待转换的节点值
 */
export function asNode(value: unknown): NotationNode | null {
  if (!isRecord(value)) return null
  return typeof value['t'] === 'string' ? value : null
}

/**
 * 获取记号节点的类型标识；无效时返回空串。
 * @param value 记号节点值
 */
export function nodeKind(value: unknown): string {
  const node = asNode(value)
  if (node === null) return ''
  const kind = node['t']
  return typeof kind === 'string' ? kind : ''
}

/**
 * 读取节点的字符串字段；非字符串时返回空串。
 * @param node 记号节点
 * @param field 字段名
 */
export function nodeText(node: NotationNode | null, field: string): string {
  const value = node?.[field]
  return typeof value === 'string' ? value : ''
}

/**
 * 读取节点的有限数值字段；无效时返回缺省值。
 * @param node 记号节点
 * @param field 字段名
 * @param fallback 缺省值
 */
export function nodeNumber(
  node: NotationNode | null,
  field: string,
  fallback: number,
): number {
  const value = node?.[field]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/**
 * 读取节点的子节点字段；缺失时返回 null。
 * @param node 记号节点
 * @param field 字段名
 */
export function nodeChild(node: NotationNode | null, field: string): unknown {
  return node?.[field] ?? null
}

/** 带位置索引的子节点槽位。 */
export interface NotationSlot {
  at: number
  node: unknown
}

/**
 * 读取节点的子节点数组并附带下标；非数组时返回空数组。
 * @param node 记号节点
 * @param field 字段名
 */
export function nodeSlots(
  node: NotationNode | null,
  field: string,
): NotationSlot[] {
  const value = node?.[field]
  if (!isNodeList(value)) return []
  return value.map((one, at) => ({ at, node: one }))
}

/**
 * 判断值是否为子节点数组。
 * @param value 待检查的值
 */
function isNodeList(value: unknown): value is unknown[] {
  return Array.isArray(value)
}

/**
 * 判断节点指定字段是否为有效数组。
 * @param node 记号节点
 * @param field 字段名
 */
export function hasNodeList(node: NotationNode | null, field: string): boolean {
  return isNodeList(node?.[field])
}
