/** @fileoverview 确认失效的已存实时点位绑定及保存回执中的解除结果。 */
import type {
  BindingPayload,
  DashboardNodePayload,
  DashboardPayload,
} from '@dt/contracts'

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
    return {
      ...node,
      bindings: node.bindings.filter(
        (_, bindingIndex) => !removed.has(bindingIndex),
      ),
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
  return kept.length === bindings.length ? bindings : kept
}
