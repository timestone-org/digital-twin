/** @fileoverview 从 platform OpenAPI 生成的分析建模扩展契约。 */
import type {
  OpenModelInfo,
  OpenModelWarning,
  ModelingOperator,
  ModelingRunSummary,
} from './modeling'
export type ModelingBuiltinTemplateCategory =
  'prediction' | 'detection' | 'analysis' | 'rule'

export type ModelingBuiltinTemplate = {
  category: ModelingBuiltinTemplateCategory
  hint: string
  key: string
  label: string
}

export type DetectionRow = Record<string, boolean | number | string | null>

export type AnomalyDecision = {
  is_anomaly: boolean
  row: number
  score: number
  threshold: number
}

export type OpenModelDetect = {
  model: OpenModelInfo
  results: AnomalyDecision[]
  warnings: OpenModelWarning[]
}

export type OpenModelDetectRequest = { rows: DetectionRow[] }

export type OpenModelMissingPolicy = {
  on_missing: 'reject' | 'fitted_default'
  on_null: 'return_null' | 'fitted_default'
}

export type OpenModelInput = {
  default_on_missing?: number | null
  dtype?: string
  is_required?: boolean
  key: string
  label?: string
  missing_policy?: OpenModelMissingPolicy | null
  unit?: string
}

export type OpenModelDerived = { by?: string; key: string; label?: string }

export type OpenModelOutput = {
  dtype?: string
  key?: string
  label?: string
  task:
    'anomaly_detection' | 'classification' | 'regression' | 'rule_calculation'
  unit?: string
}

export type OpenModelFixedDataPeriod = {
  calendar_unit?: null
  interval_ms: number
  kind: 'fixed'
  timezone?: null
}

export type OpenModelCalendarDataPeriod = {
  calendar_unit: 'day' | 'month'
  interval_ms?: null
  kind: 'calendar'
  timezone: string
}

export type OpenModelSignature = {
  data_period?: OpenModelFixedDataPeriod | OpenModelCalendarDataPeriod | null
  derived?: OpenModelDerived[]
  format_version?: string | null
  inputs: OpenModelInput[]
  invoke_url: string
  output: OpenModelOutput
  requires_timestamp?: boolean
  task:
    'anomaly_detection' | 'classification' | 'regression' | 'rule_calculation'
  timestamp_key: '__ts__' | null
}

export type ModelingJsonValue = unknown

export type OpenModelCalculateRequest = { rows: DetectionRow[] }

export type OpenModelCalculate = {
  model: OpenModelInfo
  results: Record<string, ModelingJsonValue>[]
}

export type ModelingVersionUpdateInput = {
  description?: string | null
  folder_id?: string | null
  name?: string | null
}

export type ModelingVersionFolder = { id: string; name: string }

export type ModelingBdmCatalogItem = {
  code: string
  history_available: boolean | null
  identifier: string
  name: string
  system: string | null
  table_type?: string | null
  unit?: string | null
}

export type ModelingBdmKind = 'point' | 'raw' | 'formula'

export type ModelingBdmCatalog = {
  items: ModelingBdmCatalogItem[]
  kind: ModelingBdmKind
  page: number
  size: number
  system_filter_available: boolean | null
  total: number
}

export type ModelingBdmSystems = {
  items: string[]
  system_filter_available: boolean
}

export type ModelingBdmCapabilities = {
  is_configured: boolean
  load_timeout_s: number | null
  max_formula_identifiers: number
  max_identifiers: number
  max_rows: number
  minute_intervals: number[]
  timezone: string | null
}

export type ModelingBdmIndicatorSource = {
  alias: string | null
  is_selectable: boolean
  source_id: string | null
  source_property: string | null
  source_type: string
  unit: string | null
}

export type ModelingBdmIndicator = {
  code: string
  id: string
  name: string
  sources: ModelingBdmIndicatorSource[]
  unit: string | null
}

export type ModelingBdmIndicators = {
  items: ModelingBdmIndicator[]
  page: number
  size: number
  total: number
}

export type ModelingConfiguration = {
  nodes: Record<string, Record<string, ModelingJsonValue>>
}

export type ModelingParameterNode = {
  alias: string
  config: Record<string, ModelingJsonValue>
  id: string
  known_columns: string[] | null
  operator: ModelingOperator
}

export type ModelingConfigurationDetail = {
  configuration: ModelingConfiguration
  instance?: ModelingInstance | null
  json_schema: Record<string, ModelingJsonValue>
  nodes: ModelingParameterNode[]
}

export type ModelingTemplateCreateInput = {
  description?: string | null
  name: string
  pipeline_id: string
}

export type ModelingTemplateUpdateInput = { is_enabled: boolean }

export type ModelingTemplate = {
  code: string
  created_at: string
  created_by_name: string
  description: string | null
  id: string
  is_enabled: boolean
  name: string
  node_count: number
  pipeline_id: string | null
  task:
    'anomaly_detection' | 'classification' | 'regression' | 'rule_calculation'
  updated_at: string
  version: number
}

export type ModelingInstanceCreateInput = {
  code: string
  configuration?: ModelingConfiguration | null
  description?: string | null
  name: string
  template_id: string
}

export type ModelingInstanceConfigureInput = {
  configuration: ModelingConfiguration
  description?: string | null
  expected_revision: number
  name?: string | null
}

export type ModelingInstanceDeployInput = {
  code: string
  description?: string | null
  max_rows_per_call?: number
  model_version_id: string
  name: string
  rate_limit_per_minute?: number
}

export type ModelingInstance = {
  archived_at?: string | null
  code: string
  created_at: string
  description: string | null
  id: string
  latest_run: ModelingRunSummary | null
  name: string
  revision: number
  task:
    'anomaly_detection' | 'classification' | 'regression' | 'rule_calculation'
  template_id: string
  template_name: string
  template_version: number
  updated_at: string
}
