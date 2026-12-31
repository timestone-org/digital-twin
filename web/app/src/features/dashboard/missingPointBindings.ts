/** @fileoverview 确认失效的已存实时点位绑定及保存回执中的解除结果。 */
import type {
  BindingPayload,
  DashboardNodePayload,
  DashboardPayload,
} from '@dt/contracts'

import { getModule } from '@dt/modules'
import { fromComputeSpec, toComputeSpec } from '@/api/dashboardWire'
import { BizError } from '@/api/client'
import type { LayoutNodeInput, ReplaceLayoutInput } from '@/api/dashboard'

const BINDING_SOURCE_INVALID = 41011 // 绑定来源无效业务错误码
const POINT_FIELD = /^nodes\[(\d+)\]\.bindings\[(\d+)\]\.node_key$/u // 失效点位错误字段路径正则

/** 失效点位绑定清理后的恢复结果。 */
interface Recovery {
  input: ReplaceLayoutInput
  removedCount: number
}

/**
 * 校验错误字段路径是否指向仍使用原点位身份的实时绑定，并返回其节点与绑定索引。
 * @param nodes 待提交的节点列表
 * @param previousNodes 当前已存节点映射表
 * @param field 错误明细中的字段路径
 */
function missingBindingAt(
  nodes: readonly LayoutNodeInput[],
  previousNodes: ReadonlyMap<string, DashboardNodePayload>,
  field: string,
): [number, number] | null {
  const path = POINT_FIELD.exec(field)
  if (path === null) return null
  const nodeIndex = Number(path[1])
  const bindingIndex = Number(path[2])
  const node = nodes[nodeIndex]
  if (node === undefined) return null
  const binding = node.bindings[bindingIndex]
  if (binding?.source_kind !== 'opcua' || !binding.node_key) return null
  const old = previousNodes
    .get(node.id)
    ?.bindings.find((item) => item.id === binding.id)
  return old?.sourceKind === 'opcua' && old.nodeKey === binding.node_key
    ? [nodeIndex, bindingIndex]
    : null
}

const ROW = /^([^[]+)\[(\d+)\](\..+)$/u // 数组绑定行路径匹配正则

/**
 * 初始化模块非实体钉位数组绑定槽的行索引集合。
 * @param moduleType 模块类型标识
 */
function listRows(moduleType: string) {
  const rows = new Map<string, Set<number>>()
  for (const spec of getModule(moduleType)?.bindings ?? []) {
    if (spec.isArray && !spec.isEntityPinned) rows.set(spec.key, new Set())
  }
  return rows
}

/**
 * 生成将数组绑定槽索引重排为连续序号的字段键映射函数。
 * @param moduleType 模块类型标识
 * @param fields 保留的绑定字段键列表
 */
function rowMapper(moduleType: string, fields: readonly string[]) {
  const rows = listRows(moduleType)
  for (const field of fields) {
    const match = ROW.exec(field)
    if (match) rows.get(match[1] ?? '')?.add(Number(match[2]))
  }
  const indexed = new Map<string, number>()
  for (const [name, indexes] of rows) {
    const sorted = [...indexes].sort((a, b) => a - b)
    sorted.forEach((old, index) => indexed.set(name + '[' + old + ']', index))
  }
  return (field: string) =>
    field.replace(
      ROW,
      (key: string, name: string, old: string, rest: string) => {
        const index = indexed.get(name + '[' + old + ']')
        return index === undefined ? key : name + '[' + index + ']' + rest
      },
    )
}

/**
 * 按字段键映射函数更新计算配置中的输入引用。
 * @param spec 计算配置对象
 * @param move 字段键重映射函数
 */
function remapInputs(
  spec: Record<string, unknown> | null | undefined,
  move: (key: string) => string,
) {
  const inputs: unknown = spec?.['inputs']
  if (!Array.isArray(inputs)) return spec ?? null
  return {
    ...spec,
    inputs: inputs.map((item: unknown) =>
      typeof item === 'string' ? move(item) : item,
    ),
  }
}

/** 派生绑定仍引用已失效实时点位时抛出的错误。 */
export class MissingPointDependency extends Error {}

/**
 * 检查节点内派生绑定是否引用即将移除的绑定索引。
 * @param node 节点布局输入
 * @param removed 待移除的绑定索引集合
 */
function checkDependencies(
  node: LayoutNodeInput,
  removed: ReadonlySet<number>,
) {
  const keys = new Set(
    node.bindings.filter((_, i) => removed.has(i)).map((b) => b.field_key),
  )
  for (const binding of node.bindings) {
    const inputs: unknown = binding.compute_json?.['inputs']
    if (
      Array.isArray(inputs) &&
      inputs.some((key: unknown) => typeof key === 'string' && keys.has(key))
    ) {
      throw new MissingPointDependency(
        '派生槽 ' +
          binding.field_key +
          ' 仍引用失效点位，请先调整派生输入再保存。',
      )
    }
  }
}

/**
 * 根据服务端返回的失效点位错误生成移除对应旧绑定后的布局提交载荷。
 * @param input 原始布局保存输入
 * @param current 当前已存大屏数据
 * @param error 保存接口抛出的错误对象
 */
export function recoverMissingPointBindings(
  input: ReplaceLayoutInput,
  current: DashboardPayload,
  error: unknown,
): Recovery | null {
  if (
    !(error instanceof BizError) ||
    error.code !== BINDING_SOURCE_INVALID ||
    error.details.length === 0 ||
    input.expectedVersion !== current.rowVersion
  )
    return null

  const previousNodes = new Map(current.nodes.map((node) => [node.id, node]))
  const removedByNode = new Map<number, Set<number>>()
  for (const detail of error.details) {
    if (detail.code !== 'point_not_found') return null
    const location = missingBindingAt(input.nodes, previousNodes, detail.field)
    if (location === null) return null
    const [nodeIndex, bindingIndex] = location
    const removed = removedByNode.get(nodeIndex) ?? new Set<number>()
    removed.add(bindingIndex)
    removedByNode.set(nodeIndex, removed)
  }

  const nodes = input.nodes.map((node, index) => {
    const removed = removedByNode.get(index)
    if (removed === undefined) return node
    checkDependencies(node, removed)
    const kept = node.bindings.filter((_, i) => !removed.has(i))
    const move = rowMapper(
      node.module_type,
      kept.map((b) => b.field_key),
    )
    return {
      ...node,
      bindings: kept.map((b) => ({
        ...b,
        field_key: move(b.field_key),
        compute_json: remapInputs(b.compute_json, move),
      })),
    }
  })
  const removedCount = [...removedByNode.values()].reduce(
    (count, indexes) => count + indexes.size,
    0,
  )
  return { input: { ...input, nodes }, removedCount }
}

/**
 * 筛选已提交但未出现在保存回执中的实时点位绑定。
 * @param sent 提交的绑定列表
 * @param received 保存回执中的绑定列表
 */
export function removedSavedBindings(
  sent: readonly BindingPayload[],
  received: readonly BindingPayload[],
): readonly BindingPayload[] {
  const savedIds = new Set(received.map((binding) => binding.id))
  return sent.filter(
    (binding) => binding.sourceKind === 'opcua' && !savedIds.has(binding.id),
  )
}

/**
 * 移除与失效记录仍匹配的旧绑定，保留已改接的点位。
 * @param bindings 当前绑定列表
 * @param removed 被服务端移除的绑定列表
 * @param moduleType 可选的模块类型标识，用于重排数组绑定索引
 */
export function withoutRemovedBindings(
  bindings: readonly BindingPayload[],
  removed: readonly BindingPayload[],
  moduleType?: string,
): readonly BindingPayload[] {
  if (removed.length === 0) return bindings
  const removedById = new Map(removed.map((binding) => [binding.id, binding]))
  const kept = bindings.filter((binding) => {
    const removedBinding = removedById.get(binding.id)
    return (
      removedBinding?.sourceKind !== binding.sourceKind ||
      removedBinding.nodeKey !== binding.nodeKey
    )
  })
  if (kept.length === bindings.length) return bindings
  if (!moduleType) return kept
  const move = rowMapper(
    moduleType,
    kept.map((b) => b.fieldKey),
  )
  return kept.map((b) => ({
    ...b,
    fieldKey: move(b.fieldKey),
    computeJson: toComputeSpec(
      remapInputs(fromComputeSpec(b.computeJson), move),
    ),
  }))
}
