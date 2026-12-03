/** @fileoverview 离线绑定表、采集目录与导入预览的共享契约。 */
import type {
  BindingDataType,
  CollectPoint,
  DashboardNodePayload,
  DatasetColumn,
} from '@dt/contracts'

export type OfflineBindingKind = 'opcua' | 'archive' | 'dataset'

export interface OfflineBindingSlot {
  nodeId: string
  fieldKey: string
  entityId: string
  nodeLabel: string
  slotLabel: string
  sourceKind: OfflineBindingKind
  dataType: BindingDataType
  currentNodeKey: string | null
  currentDatasetKey: string | null
}

export interface OfflineBindingPoint {
  sourceCode: string
  sourceName: string
  pointCode: string
  name: string
  description: string | null
  unit: string | null
  dataType: CollectPoint['data_type']
  archiveEnabled: boolean
  nodeKey: string
}

export interface OfflineDatasetColumn {
  tableCode: string
  tableName: string
  columnKey: string
  name: string
  unit: string | null
  dataType: DatasetColumn['data_type']
  source: DatasetColumn['source']
  datasetKey: string
}

export interface OfflineBindingAccess {
  collect: boolean
  dataset: boolean
}

export interface OfflineBindingRow {
  dashboardId: string
  dashboardVersion: number
  nodeId: string
  fieldKey: string
  entityId: string
  targetSourceCode: string
  targetPointCode: string
  targetDatasetCode?: string
  targetColumnKey?: string
  rowNumber: number
}

export interface OfflineBindingPreviewRow {
  rowNumber: number
  nodeLabel: string
  slotLabel: string
  before: string
  after: string
  status: 'change' | 'unchanged' | 'error'
  message: string
}

export interface OfflineBindingPlan {
  rows: OfflineBindingPreviewRow[]
  nodes: DashboardNodePayload[]
  errorCount: number
  changeCount: number
}
