/** @fileoverview 离线绑定表、采集目录与导入预览的共享契约。 */
import type {
  BindingDataType,
  CollectPoint,
  DashboardNodePayload,
  DatasetColumn,
} from '@dt/contracts'

/** 离线绑定支持的来源类型。 */
export type OfflineBindingKind = 'opcua' | 'archive' | 'dataset'

/** 可通过离线表编辑的单个节点绑定槽定义。 */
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

/** 离线绑定目录中的采集点位信息。 */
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

/** 离线绑定目录中的台账列信息。 */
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

/** 当前账号对采集与台账目录的查看权限。 */
export interface OfflineBindingAccess {
  collect: boolean
  dataset: boolean
}

/** 从离线绑定表读取的单条绑定填写记录。 */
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

/** 离线绑定导入预览表中的单行结果。 */
export interface OfflineBindingPreviewRow {
  rowNumber: number
  nodeLabel: string
  slotLabel: string
  before: string
  after: string
  status: 'change' | 'unchanged' | 'error'
  message: string
}

/** 离线绑定校验与合并规划的完整结果。 */
export interface OfflineBindingPlan {
  rows: OfflineBindingPreviewRow[]
  nodes: DashboardNodePayload[]
  errorCount: number
  changeCount: number
}
