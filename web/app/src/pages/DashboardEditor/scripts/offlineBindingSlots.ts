/** @fileoverview 大屏离线绑定表可编辑的真实绑定槽。 */
import type { BindingPayload, DashboardNodePayload } from '@dt/contracts'
import { resolveBindingSpec, type GetModuleManifest } from '@dt/runtime'

import { manifestBindingRows } from '@/features/ai/bindingReport'
import { nodeLabelOf } from '@/features/dashboard/nodeLabel'

import type { OfflineBindingSlot } from './offlineBindingTypes'

/** 当前实时或归档绑定指向的点位。 */
function offlineBindingNodeKey(binding?: BindingPayload): string | null {
  if (binding?.sourceKind === 'opcua') return binding.nodeKey
  const detail = binding?.detailJson
  return binding?.sourceKind === 'archive' && detail && 'nodeKey' in detail
    ? detail.nodeKey
    : null
}

/** 当前标量台账绑定指向的列。 */
function offlineBindingDatasetKey(binding?: BindingPayload): string | null {
  const detail = binding?.detailJson
  return binding?.sourceKind === 'dataset' && detail && 'datasetKey' in detail
    ? detail.datasetKey
    : null
}

/** 按模块清单与当前配置列出可编辑的绑定槽。 */
export function listOfflineBindingSlots(
  nodes: readonly DashboardNodePayload[],
  getManifest: GetModuleManifest,
): OfflineBindingSlot[] {
  return nodes.flatMap((node) => slotsOf(node, getManifest))
}

function slotsOf(
  node: DashboardNodePayload,
  getManifest: GetModuleManifest,
): OfflineBindingSlot[] {
  const manifest = getManifest(node.moduleType)
  if (manifest === undefined) return []
  const label = nodeLabelOf(node, getManifest)
  const current = new Map(
    node.bindings.map((binding) => [binding.fieldKey, binding]),
  )
  const rows = manifestBindingRows({
    manifest,
    config: node.configJson,
    bindings: node.bindings,
  })
  const slots: OfflineBindingSlot[] = []
  for (const row of rows) {
    const spec = resolveBindingSpec(manifest.bindings, row.fieldKey)
    if (spec === undefined) continue
    const binding = current.get(row.fieldKey)
    const kind = spec.isTimeSeries
      ? 'archive'
      : binding?.sourceKind === 'dataset'
        ? 'dataset'
        : 'opcua'
    if (binding !== undefined && binding.sourceKind !== kind) continue
    slots.push({
      nodeId: node.id,
      fieldKey: row.fieldKey,
      entityId: row.entityId,
      nodeLabel: label,
      slotLabel:
        row.slotKey === row.fieldKey
          ? row.label
          : `${row.label} · ${spec.label}`,
      sourceKind: kind,
      dataType: spec.dataType,
      currentNodeKey: offlineBindingNodeKey(binding),
      currentDatasetKey: offlineBindingDatasetKey(binding),
    })
  }
  return slots
}
