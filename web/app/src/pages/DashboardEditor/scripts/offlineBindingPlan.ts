/** @fileoverview 大屏离线绑定表的逐行校验、预览与合并。 */
import { datasetBindingKey } from '@dt/contracts'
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
  OfflineDatasetColumn,
} from './offlineBindingTypes'

export { listOfflineBindingSlots } from './offlineBindingSlots'

interface BindingChange {
  slot: OfflineBindingSlot
  target: BindingTarget
}

type BindingTarget =
  | { kind: 'point'; point: OfflineBindingPoint }
  | { kind: 'dataset'; column: OfflineDatasetColumn }

type TargetMatch =
  | { target: BindingTarget; label: string }
  | { target: null; label: string; error: string }

interface PreviewContext {
  dashboard: DashboardPayload
  slots: ReadonlyMap<string, OfflineBindingSlot>
  points: ReadonlyMap<string, OfflineBindingPoint>
  pointsByNodeKey: ReadonlyMap<string, OfflineBindingPoint>
  columns: ReadonlyMap<string, OfflineDatasetColumn>
  duplicates: ReadonlySet<string>
}

interface RowPlan {
  preview: OfflineBindingPreviewRow
  change?: BindingChange
}

function pair(first: string, second: string): string {
  return JSON.stringify([first, second])
}

export function hasPointTarget(row: OfflineBindingRow): boolean {
  return row.targetSourceCode !== '' || row.targetPointCode !== ''
}

export function hasDatasetTarget(row: OfflineBindingRow): boolean {
  return Boolean(row.targetDatasetCode || row.targetColumnKey)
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
  datasetColumns: readonly OfflineDatasetColumn[] = [],
): OfflineBindingPlan {
  const filled = rows.filter(
    (row) => hasPointTarget(row) || hasDatasetTarget(row),
  )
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
    columns: new Map(
      datasetColumns.map((column) => [column.datasetKey, column]),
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

function columnLabel(column: OfflineDatasetColumn): string {
  return `${column.tableCode} / ${column.columnKey} · ${column.name}`
}

function currentSourceLabel(
  context: PreviewContext,
  slot: OfflineBindingSlot | undefined,
): string {
  if (slot === undefined) return '未绑定'
  if (slot.currentDatasetKey !== null) {
    const column = context.columns.get(slot.currentDatasetKey)
    return column === undefined ? slot.currentDatasetKey : columnLabel(column)
  }
  if (slot.currentNodeKey === null) return '未绑定'
  const point = context.pointsByNodeKey.get(slot.currentNodeKey)
  return point === undefined ? slot.currentNodeKey : pointLabel(point)
}

function matchPoint(
  context: PreviewContext,
  row: OfflineBindingRow,
): TargetMatch {
  const { targetSourceCode: source, targetPointCode: code } = row
  const label = `${source} / ${code}`
  if (source === '' || code === '')
    return { target: null, label, error: '请同时填写数据源编码和点位编码' }
  const point = context.points.get(pair(source, code))
  return point === undefined
    ? { target: null, label, error: '找不到对应的数据源或点位编码' }
    : { target: { kind: 'point', point }, label: pointLabel(point) }
}

function matchColumn(
  context: PreviewContext,
  row: OfflineBindingRow,
): TargetMatch {
  const table = row.targetDatasetCode ?? ''
  const key = row.targetColumnKey ?? ''
  const label = `${table} / ${key}`
  if (table === '' || key === '')
    return { target: null, label, error: '请同时填写台账编码和列标识' }
  const column = context.columns.get(datasetBindingKey(table, key))
  return column === undefined
    ? { target: null, label, error: '找不到对应的台账或列标识' }
    : { target: { kind: 'dataset', column }, label: columnLabel(column) }
}

function matchTarget(
  context: PreviewContext,
  row: OfflineBindingRow,
): TargetMatch {
  if (!hasDatasetTarget(row)) return matchPoint(context, row)
  if (!hasPointTarget(row)) return matchColumn(context, row)
  return {
    target: null,
    label: '填写了两种来源',
    error: '同一行只能选择点位或台账列',
  }
}

function previewRow(
  context: PreviewContext,
  row: OfflineBindingRow,
  slot: OfflineBindingSlot | undefined,
  after: string,
): OfflineBindingPreviewRow {
  return {
    rowNumber: row.rowNumber,
    nodeLabel: slot?.nodeLabel ?? row.nodeId,
    slotLabel: slot?.slotLabel ?? row.fieldKey,
    before: currentSourceLabel(context, slot),
    after,
    status: 'error',
    message: '',
  }
}

function planRow(context: PreviewContext, row: OfflineBindingRow): RowPlan {
  const key = pair(row.nodeId, row.fieldKey)
  const slot = context.slots.get(key)
  const match = matchTarget(context, row)
  const preview = previewRow(context, row, slot, match.label)
  const identityError = validateRow(context, row, key)
  if (identityError !== null)
    return { preview: { ...preview, message: identityError } }
  if (slot === undefined || slot.entityId !== row.entityId) {
    return {
      preview: {
        ...preview,
        message: '绑定槽或所属对象已变化，请重新导出绑定表',
      },
    }
  }
  if (match.target === null)
    return { preview: { ...preview, message: match.error } }
  const target = match.target
  const sourceError = validateTarget(slot, target)
  if (sourceError !== null)
    return { preview: { ...preview, message: sourceError } }
  if (sameTarget(slot, target)) {
    return { preview: { ...preview, status: 'unchanged', message: '无需更改' } }
  }
  return {
    preview: {
      ...preview,
      status: 'change',
      message: typeAdvisory(slot, target) || changeMessage(slot, target),
    },
    change: { slot, target },
  }
}

function validateRow(
  context: PreviewContext,
  row: OfflineBindingRow,
  key: string,
): string | null {
  if (row.dashboardId !== context.dashboard.id)
    return '表格中的大屏与当前大屏不同'
  if (row.dashboardVersion !== context.dashboard.rowVersion)
    return '大屏已更新，请重新导出绑定表'
  if (context.duplicates.has(key)) return '同一绑定槽在表格中填写了多次'
  return null
}

function sameTarget(slot: OfflineBindingSlot, target: BindingTarget): boolean {
  return target.kind === 'point'
    ? slot.currentNodeKey === target.point.nodeKey
    : slot.currentDatasetKey === target.column.datasetKey
}

function validateTarget(
  slot: OfflineBindingSlot,
  target: BindingTarget,
): string | null {
  if (target.kind === 'point') return validatePoint(slot, target.point)
  return slot.sourceKind === 'archive' ? '历史序列槽需要启用归档的点位' : null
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

function typeAdvisory(slot: OfflineBindingSlot, target: BindingTarget): string {
  const type =
    target.kind === 'point' ? target.point.dataType : target.column.dataType
  const isNumeric = type === 'int' || type === 'float' || type === 'number'
  const matches =
    slot.dataType === 'string'
      ? type === 'string'
      : isNumeric || (slot.dataType === 'boolean' && type === 'bool')
  return matches
    ? ''
    : `请核对绑定槽类型 ${slot.dataType} 与${target.kind === 'point' ? '点位' : '台账列'}类型 ${type}`
}

function changeMessage(
  slot: OfflineBindingSlot,
  target: BindingTarget,
): string {
  if (slot.currentNodeKey === null && slot.currentDatasetKey === null)
    return '新增绑定'
  return target.kind === 'point' ? '替换点位' : '替换台账列'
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
  for (const { slot, target } of changes) {
    const existing = bindings.get(slot.fieldKey)
    const binding = existing ?? createBinding(node.id, slot.fieldKey)
    const next =
      target.kind === 'point'
        ? withPoint(
            binding,
            slot.sourceKind === 'archive',
            target.point.nodeKey,
          )
        : withDataset(binding, target.column.datasetKey)
    bindings.set(slot.fieldKey, next)
  }
  return { ...node, bindings: [...bindings.values()] }
}

function withPoint(
  binding: BindingPayload,
  isArchive: boolean,
  nodeKey: string,
): BindingPayload {
  if (!isArchive) {
    return {
      ...binding,
      sourceKind: 'opcua',
      nodeKey,
      detailJson: binding.sourceKind === 'dataset' ? null : binding.detailJson,
    }
  }
  const detail = binding.detailJson
  return {
    ...binding,
    sourceKind: 'archive',
    detailJson:
      detail !== null && 'nodeKey' in detail
        ? { ...detail, nodeKey }
        : { nodeKey, range: { lastWindow: '1h' } },
  }
}

function withDataset(
  binding: BindingPayload,
  datasetKey: string,
): BindingPayload {
  const detail = binding.detailJson
  return {
    ...binding,
    sourceKind: 'dataset',
    nodeKey: null,
    detailJson:
      binding.sourceKind === 'dataset' &&
      detail !== null &&
      'datasetKey' in detail
        ? { ...detail, datasetKey }
        : { datasetKey, range: {} },
  }
}
