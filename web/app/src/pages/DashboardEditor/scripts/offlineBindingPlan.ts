/** @fileoverview 大屏点位绑定表的逐行校验、预览与合并。 */
import type {
  BindingPayload,
  DashboardNodePayload,
  DashboardPayload,
} from '@dt/contracts'

import { createBinding } from '@/features/dashboard/editorDoc'

import type {
  OfflineBindingPlan,
  OfflineBindingPoint,
  OfflineBindingPreviewRow,
  OfflineBindingRow,
  OfflineBindingSlot,
} from './offlineBindingTypes'

export { listOfflineBindingSlots } from './offlineBindingSlots'

interface BindingChange {
  slot: OfflineBindingSlot
  nodeKey: string
}

interface PreviewContext {
  dashboard: DashboardPayload
  slots: ReadonlyMap<string, OfflineBindingSlot>
  points: ReadonlyMap<string, OfflineBindingPoint>
  pointsByNodeKey: ReadonlyMap<string, OfflineBindingPoint>
  duplicates: ReadonlySet<string>
}

interface RowPlan {
  preview: OfflineBindingPreviewRow
  change?: BindingChange
}

function pair(first: string, second: string): string {
  return JSON.stringify([first, second])
}

function hasTarget(row: OfflineBindingRow): boolean {
  return row.targetSourceCode !== '' || row.targetPointCode !== ''
}

function duplicateSlots(rows: readonly OfflineBindingRow[]): Set<string> {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const row of rows) {
    const key = pair(row.nodeId, row.fieldKey)
    if (seen.has(key)) duplicates.add(key)
    seen.add(key)
  }
  return duplicates
}

/** 只合并能通过全部校验的行，保留目标大屏的节点与其他绑定。 */
export function planOfflineBindings(
  dashboard: DashboardPayload,
  slots: readonly OfflineBindingSlot[],
  pointCatalog: readonly OfflineBindingPoint[],
  rows: readonly OfflineBindingRow[],
): OfflineBindingPlan {
  const filled = rows.filter(hasTarget)
  const context: PreviewContext = {
    dashboard,
    slots: new Map(
      slots.map((slot) => [pair(slot.nodeId, slot.fieldKey), slot]),
    ),
    points: new Map(
      pointCatalog.map((point) => [
        pair(point.sourceCode, point.pointCode),
        point,
      ]),
    ),
    pointsByNodeKey: new Map(
      pointCatalog.map((point) => [point.nodeKey, point]),
    ),
    duplicates: duplicateSlots(filled),
  }
  const planned = filled.map((row) => planRow(context, row))
  const previews = planned.map(({ preview }) => preview)
  const errorCount = previews.filter((row) => row.status === 'error').length
  const changes = planned.flatMap(({ change }) =>
    change === undefined ? [] : [change],
  )
  const nodes =
    errorCount === 0 && changes.length > 0
      ? applyChanges(dashboard.nodes, changes)
      : dashboard.nodes
  return { rows: previews, nodes, errorCount, changeCount: changes.length }
}

function pointLabel(point: OfflineBindingPoint): string {
  return `${point.sourceCode} / ${point.pointCode} · ${point.name}`
}

function currentPointLabel(
  points: ReadonlyMap<string, OfflineBindingPoint>,
  nodeKey: string | null | undefined,
): string {
  if (nodeKey === null || nodeKey === undefined) return '未绑定'
  const point = points.get(nodeKey)
  return point === undefined ? nodeKey : pointLabel(point)
}

function previewRow(
  context: PreviewContext,
  row: OfflineBindingRow,
  slot: OfflineBindingSlot | undefined,
  point: OfflineBindingPoint | undefined,
): OfflineBindingPreviewRow {
  return {
    rowNumber: row.rowNumber,
    nodeLabel: slot?.nodeLabel ?? row.nodeId,
    slotLabel: slot?.slotLabel ?? row.fieldKey,
    before: currentPointLabel(context.pointsByNodeKey, slot?.currentNodeKey),
    after: point
      ? pointLabel(point)
      : `${row.targetSourceCode} / ${row.targetPointCode}`,
    status: 'error',
    message: '',
  }
}

function planRow(context: PreviewContext, row: OfflineBindingRow): RowPlan {
  const key = pair(row.nodeId, row.fieldKey)
  const slot = context.slots.get(key)
  const point = context.points.get(
    pair(row.targetSourceCode, row.targetPointCode),
  )
  const preview = previewRow(context, row, slot, point)
  const identityError = validateRow(context, row, slot, key)
  if (identityError !== null)
    return { preview: { ...preview, message: identityError } }
  if (slot === undefined || point === undefined) {
    return { preview: { ...preview, message: '找不到对应的数据源或点位编码' } }
  }
  if (point.nodeKey === slot.currentNodeKey) {
    return { preview: { ...preview, status: 'unchanged', message: '无需更改' } }
  }
  const pointError = validatePoint(slot, point)
  if (pointError !== null)
    return { preview: { ...preview, message: pointError } }
  return {
    preview: {
      ...preview,
      status: 'change',
      message:
        typeAdvisory(slot, point) ||
        (slot.currentNodeKey === null ? '新增绑定' : '替换点位'),
    },
    change: { slot, nodeKey: point.nodeKey },
  }
}

function validateRow(
  context: PreviewContext,
  row: OfflineBindingRow,
  slot: OfflineBindingSlot | undefined,
  key: string,
): string | null {
  if (row.dashboardId !== context.dashboard.id)
    return '表格中的大屏与当前大屏不同'
  if (row.dashboardVersion !== context.dashboard.rowVersion)
    return '大屏已更新，请重新导出绑定表'
  if (context.duplicates.has(key)) return '同一绑定槽在表格中填写了多次'
  if (slot === undefined || slot.entityId !== row.entityId)
    return '绑定槽或所属对象已变化，请重新导出绑定表'
  if (row.targetSourceCode === '' || row.targetPointCode === '')
    return '请同时填写数据源编码和点位编码'
  return null
}

function validatePoint(
  slot: OfflineBindingSlot,
  point: OfflineBindingPoint,
): string | null {
  if (slot.sourceKind !== 'archive') return null
  if (!point.archiveEnabled) return '目标点位未启用归档'
  // 历史分桶读取的是数值列，文本归档写在另一列。
  if (point.dataType === 'string') return '文本点位无法提供数值历史序列'
  return null
}

function typeAdvisory(
  slot: OfflineBindingSlot,
  point: OfflineBindingPoint,
): string {
  const isNumeric = point.dataType === 'int' || point.dataType === 'float'
  const matches =
    slot.dataType === 'string'
      ? point.dataType === 'string'
      : isNumeric || (slot.dataType === 'boolean' && point.dataType === 'bool')
  return matches
    ? ''
    : `请核对绑定槽类型 ${slot.dataType} 与点位类型 ${point.dataType}`
}

function applyChanges(
  nodes: DashboardNodePayload[],
  changes: readonly BindingChange[],
): DashboardNodePayload[] {
  const byNode = new Map<string, BindingChange[]>()
  for (const change of changes) {
    const group = byNode.get(change.slot.nodeId) ?? []
    group.push(change)
    byNode.set(change.slot.nodeId, group)
  }
  return nodes.map((node) => {
    const changes = byNode.get(node.id)
    return changes === undefined ? node : withBindings(node, changes)
  })
}

function withBindings(
  node: DashboardNodePayload,
  changes: readonly BindingChange[],
): DashboardNodePayload {
  const bindings = new Map(
    node.bindings.map((binding) => [binding.fieldKey, binding]),
  )
  for (const { slot, nodeKey } of changes) {
    const existing = bindings.get(slot.fieldKey)
    const binding = existing ?? createBinding(node.id, slot.fieldKey)
    bindings.set(slot.fieldKey, withPoint(binding, slot.sourceKind, nodeKey))
  }
  return { ...node, bindings: [...bindings.values()] }
}

function withPoint(
  binding: BindingPayload,
  sourceKind: OfflineBindingSlot['sourceKind'],
  nodeKey: string,
): BindingPayload {
  if (sourceKind === 'opcua') return { ...binding, sourceKind, nodeKey }
  const detail = binding.detailJson
  return {
    ...binding,
    sourceKind,
    detailJson:
      detail !== null && 'nodeKey' in detail
        ? { ...detail, nodeKey }
        : { nodeKey, range: { lastWindow: '1h' } },
  }
}
