/** @fileoverview 大屏导出包与导入结果契约。 */
import type {
  BindingDetail,
  BindingSourceKind,
  BindingTransform,
  ComputeSpec,
} from './binding'
import type { DashboardPayload } from './dashboard'

/** 导出包中的单条绑定配置。 */
export interface ExportBindingPayload {
  fieldKey: string
  sourceKind: BindingSourceKind
  /** 点位身份标识 `{sourceId}:{pointCode}`；非点位来源为 null。 */
  nodeKey: string | null
  staticValueJson: unknown
  computeJson: ComputeSpec | null
  detailJson: BindingDetail | null
  transformJson: BindingTransform | null
}

/** 导出包中的单个节点定义，父子关系由 parentClientKey 表达。 */
export interface ExportNodePayload {
  /** 包内唯一的稳定节点键。 */
  clientKey: string
  /** 父节点的 clientKey，顶层节点为 null。 */
  parentClientKey: string | null
  moduleType: string
  x: number
  y: number
  w: number
  h: number
  zIndex: number
  isVisible: boolean
  configJson: Record<string, unknown>
  bindings: ExportBindingPayload[]
}

/** 完整的大屏导出载荷。 */
export interface DashboardExportPayload {
  /** 文档格式版本号。 */
  schemaVersion: number
  name: string
  description: string | null
  designWidth: number
  designHeight: number
  themeJson: Record<string, unknown>
  chromeJson: Record<string, unknown>
  nodes: ExportNodePayload[]
}

/** 导入后未能匹配到目标环境点位的绑定记录。 */
export interface UnresolvedBinding {
  nodeKey: string
  fieldKey: string
  /** 绑定来源原始名称。 */
  sourceKind: string
  reason: string
}

/** 导入时保留的派生绑定告警条目。 */
export interface ComputedBindingWarning {
  nodeClientKey: string
  moduleType: string
  fieldKey: string
  field: string
  reason: string
  message: string
}

/** 大屏导入或模板实例化的返回结果及告警清单。 */
export interface DashboardImportResult extends DashboardPayload {
  unresolvedBindings: UnresolvedBinding[]
  computedBindingWarnings?: ComputedBindingWarning[]
}
