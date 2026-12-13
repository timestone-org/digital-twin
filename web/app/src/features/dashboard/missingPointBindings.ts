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

const BINDING_SOURCE_INVALID = 41011
const POINT_FIELD = /^nodes\[(\d+)\]\.bindings\[(\d+)\]\.node_key$/u

interface Recovery {
  input: ReplaceLayoutInput
  removedCount: number
}

/** 校验错误路径指向提交中仍使用原点位身份的实时绑定。 */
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

const ROW = /^([^[]+)\[(\d+)\](\..+)$/u

function listRows(moduleType: string) {
  const rows = new Map<string, Set<number>>()
  for (const spec of getModule(moduleType)?.bindings ?? []) {
    if (spec.isArray && !spec.isEntityPinned) rows.set(spec.key, new Set())
  }
  return rows
}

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

export class MissingPointDependency extends Error {}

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

/** 从当前提交中移除目录明确判定已不存在的旧点位。 */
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

/** 已提交但从保存回执消失的实时点位绑定。 */
export function removedSavedBindings(
  sent: readonly BindingPayload[],
  received: readonly BindingPayload[],
): readonly BindingPayload[] {
  const savedIds = new Set(received.map((binding) => binding.id))
  return sent.filter(
    (binding) => binding.sourceKind === 'opcua' && !savedIds.has(binding.id),
  )
}

/** 清掉旧绑定的副本，保留请求期间已经改接的点位。 */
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
