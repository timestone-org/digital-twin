/** @fileoverview 分析建模流水线、算子目录、运行记录、版本发布与对外服务的契约。 */

import type { DatasetFormulaDef } from './dataset'
import type { ModelingPublicationStatus } from './modelingWorkflow'

// 算子分类
export const MODELING_CATEGORIES = [
  'source',
  'preprocess',
  'feature',
  'model',
  'postprocess',
  'evaluate',
] as const
/** 算子分类。 */
export type ModelingCategory = (typeof MODELING_CATEGORIES)[number]

// 端口数据契约类型标识
export const MODELING_CONTRACTS = [
  'frame@v1',
  'model@v1',
  'metrics@v1',
] as const
/** 端口数据契约标识。 */
export type ModelingContract = (typeof MODELING_CONTRACTS)[number]

// 运行生命周期状态
export const MODELING_RUN_STATUSES = [
  'pending',
  'running',
  'cancelling',
  'succeeded',
  'failed',
  'cancelled',
] as const
/** 运行生命周期状态。 */
export type ModelingRunStatus = (typeof MODELING_RUN_STATUSES)[number]

// 节点执行状态
export const MODELING_NODE_STATUSES = [
  ...MODELING_RUN_STATUSES,
  'skipped',
] as const
/** 节点执行状态。 */
export type ModelingNodeStatus = (typeof MODELING_NODE_STATUSES)[number]

// 运行触发来源
export const MODELING_TRIGGERS = ['manual', 'api', 'schedule'] as const
/** 运行触发来源。 */
export type ModelingTrigger = (typeof MODELING_TRIGGERS)[number]

// 节点预览结果类型
export const MODELING_PREVIEW_KINDS = [
  'frame',
  'model',
  'metrics',
  'unknown',
] as const
/** 节点预览结果类型。 */
export type ModelingPreviewKind = (typeof MODELING_PREVIEW_KINDS)[number]

/** 算子端口定义。 */
export interface ModelingPort {
  name: string
  contract: string
  label: string
  is_required: boolean
  description: string
}

/** 算子对外描述与配置 Schema。 */
export interface ModelingOperator {
  code: string
  name: string
  description: string
  category: string
  spec_version: string
  icon: string
  inputs: ModelingPort[]
  outputs: ModelingPort[]
  config_schema: Record<string, unknown>
  fit_required: boolean
  serving_enabled: boolean
  serving_window_required: boolean
  serving_channel: string
  observation_kinds?: Record<string, ModelingObservationKind[]>
}

/** 节点在画布上的坐标位置。 */
export interface ModelingNodePosition {
  left: number
  top: number
}

/** 流水线图中的算子实例节点。 */
export interface ModelingGraphNode {
  id: string
  operator: string
  alias: string
  config: Record<string, unknown>
  position: ModelingNodePosition
}

/** 流水线图中的端口连线。 */
export interface ModelingGraphEdge {
  id: string
  from_node: string
  from_port: string
  to_node: string
  to_port: string
}

/** 观测卡片图表类型。 */
export type ModelingObservationKind =
  | 'missing_rate'
  | 'prediction_scatter'
  | 'residual_histogram'
  | 'confusion_matrix'
  | 'anomaly_rate'
  | 'time_series'
  | 'correlation_heatmap'
  | 'quantile_box'

/** 画布观测节点配置。 */
export interface ModelingObservation {
  id: string
  kind: ModelingObservationKind
  source_node: string
  source_port: string
  columns: string[]
  position: ModelingNodePosition
}

/** 观测输出列元信息。 */
export interface ModelingObservationColumn {
  key: string
  dtype: 'number' | 'bool' | 'string' | null
  unit: string | null
}

/** 观测节点可读取的输出摘要。 */
export interface ModelingObservationOutput {
  columns: ModelingObservationColumn[] | null
  has_time_index: boolean | null
}

/** 观测节点校验问题。 */
export interface ModelingObservationIssue {
  observation_id: string
  message: string
}

/** 完整的建模流水线图结构。 */
export interface ModelingGraph {
  format_version: string
  nodes: ModelingGraphNode[]
  edges: ModelingGraphEdge[]
  observations?: ModelingObservation[]
}

/** 单条图校验问题。 */
export interface ModelingGraphIssue {
  message: string
  node_id: string
  edge_id: string
}

/** 图校验结果及推断出的列清单。 */
export interface ModelingGraphCheck {
  computation_key?: string
  is_valid: boolean
  issues: ModelingGraphIssue[]
  observation_outputs?: Record<
    string,
    Record<string, ModelingObservationOutput>
  >
  observation_issues?: ModelingObservationIssue[]
  observation_kinds?: Record<string, Record<string, ModelingObservationKind[]>>
  /** 各节点输入可见的列名清单；为空表示无法静态推断。 */
  known_columns: Record<string, string[] | null>
}

/** 流水线列表摘要项。 */
export interface ModelingPipelineSummary {
  id: string
  code: string
  name: string
  description: string | null
  node_count: number
  source_table_codes: string[]
  created_by_name: string | null
  folder_id?: string | null
  created_at: string
  updated_at: string
}

/** 流水线分组文件夹。 */
export interface ModelingPipelineFolder {
  id: string
  name: string
  parent_id: string | null
  workflow_count: number
  created_at: string
  updated_at: string
}

/** 批量移动流水线的结果。 */
export interface ModelingPipelineMoveResult {
  moved_count: number
}

/** 含完整图结构的流水线详情。 */
export interface ModelingPipeline extends ModelingPipelineSummary {
  graph_revision?: string
  computation_key?: string
  graph: ModelingGraph
}

/** 运行中单个节点的执行状态摘要。 */
export interface ModelingNodeRunSummary {
  node_id: string
  operator: string
  alias: string | null
  ordinal: number
  status: ModelingNodeStatus
  duration_ms: number | null
  has_preview: boolean
  error_text: string | null
}

/** 运行中单个节点的执行详情与预览数据。 */
export interface ModelingNodeRun extends ModelingNodeRunSummary {
  preview: Record<string, unknown>
  is_preview_truncated: boolean
  /** 已导出全量结果的端口名列表。 */
  exported_ports: string[]
  /** 节点报告内容块；不可用时为空。 */
  report: Record<string, unknown> | null
  /** 节点拟合得到的参数信息；不可用时为空。 */
  fitted: Record<string, unknown> | null
}

/** 运行记录列表摘要项。 */
export interface ModelingRunSummary {
  id: string
  pipeline_id: string
  pipeline_name?: string | null
  pipeline_code?: string | null
  instance_id?: string | null
  published_version_id?: string | null
  auto_publish?: boolean
  publication_status?: ModelingPublicationStatus | null
  publication_error?: string | null
  status: ModelingRunStatus
  trigger: ModelingTrigger
  started_at: string | null
  finished_at: string | null
  duration_ms: number | null
  row_count: number | null
  is_source_truncated: boolean
  /** 是否保留全量中间结果。 */
  is_keeping_frames: boolean
  error_text: string | null
  created_by_name: string | null
  created_at: string
}

/** 运行详情，包含冻结的图快照与节点摘要列表。 */
export interface ModelingRun extends ModelingRunSummary {
  computation_key?: string
  graph: ModelingGraph
  nodes: ModelingNodeRunSummary[]
}

// 模型任务类型
export const MODELING_TASKS = [
  'regression',
  'classification',
  'anomaly_detection',
  'rule_calculation',
] as const
/** 模型任务类型。 */
export type ModelingTask = (typeof MODELING_TASKS)[number]

// 模型推理参数序列化通道
export const MODELING_SERVING_CHANNELS = ['json', 'binary'] as const
/** 模型推理服务通道。 */
export type ModelingServingChannel = (typeof MODELING_SERVING_CHANNELS)[number]

/** 已发布模型版本列表摘要。 */
export interface ModelingVersionSummary {
  id: string
  pipeline_id: string
  run_id: string
  version: number
  name: string
  algo: string
  task: ModelingTask
  is_servable: boolean
  serving_channel: ModelingServingChannel
  unservable_reason: string | null
  feature_keys: string[]
  target_key: string | null
  created_by_name: string | null
  created_at: string
  archived_at?: string | null
  instance_id?: string | null
  deployment_count?: number
  deployments_url?: string | null
  folder_id?: string | null
}

/** 模型签名中的输入特征说明。 */
export interface ModelingSignatureInput {
  key: string
  label: string
  unit: string
  dtype: string
  /** 该特征在推理时是否为必填项。 */
  is_required: boolean
  /** 缺省时的默认填充值。 */
  default_on_missing: number | null
  training_stats: Record<string, number>
}

/** 模型签名中的衍生列说明。 */
export interface ModelingSignatureDerived {
  key: string
  by: string
  label: string
}

/** 模型签名中的后处理步骤说明。 */
export interface ModelingSignaturePostprocess {
  operator: string
  label: string
  config: Record<string, unknown>
}

/** 面向展示与外部对接的模型输入输出签名。 */
export interface ModelingSignature {
  format_version: string
  requires_timestamp?: boolean
  inputs: ModelingSignatureInput[]
  derived: ModelingSignatureDerived[]
  /** 可选后处理步骤列表。 */
  postprocess?: ModelingSignaturePostprocess[]
  output: {
    key: string
    label: string
    unit: string
    dtype: string
    task: string
  }
}

/** 模型版本详情，包含指标、指纹与签名。 */
export interface ModelingVersion extends ModelingVersionSummary {
  /** 模型输入输出签名。 */
  signature: ModelingSignature | Record<string, never>
  has_legacy_utc_time_features?: boolean
  metrics: Record<string, number | null>
  fingerprint: Record<string, unknown>
  description: string | null
}

/** 公式形参与模型特征列的映射项。 */
export interface ModelingParamMap {
  param: string
  feature: string
}

/** 受绑定变更影响的台账列引用。 */
export interface ModelingBindingUsage {
  table_code: string
  column_key: string
}

/** 公式库条目与模型版本的绑定关系。 */
export interface ModelingBinding {
  id: string
  fx_code: string
  model_version_id: string
  model_name?: string | null
  model_version?: number | null
  param_map: ModelingParamMap[]
  is_enabled: boolean
  is_orphaned: boolean
  created_by_name: string | null
  created_at: string
  updated_at: string
}

/** 换绑结果及受影响的台账列列表。 */
export interface ModelingBindingImpact extends ModelingBinding {
  usages: ModelingBindingUsage[]
}

/** 对外发布的模型推理服务配置。 */
export interface ModelDeployment {
  id: string
  /** 对外服务唯一编码。 */
  code: string
  revision?: number
  model_version_id: string
  model_name: string
  model_version: number
  task: ModelingTask
  invoke_url?: string
  signature_url?: string
  name: string
  description: string | null
  /** 服务启停开关。 */
  is_enabled: boolean
  /** 绑定版本是否具备上线条件。 */
  is_servable: boolean
  unservable_reason: string | null
  max_rows_per_call: number
  rate_limit_per_minute: number
  key_count: number
  created_by_name: string | null
  created_at: string
  updated_at: string
}

/** 对外模型服务访问密钥信息（不含明文）。 */
export interface ModelApiKey {
  id: string
  deployment_id: string
  name: string
  /** 用于识别密钥的前缀。 */
  key_prefix: string
  expires_at: string | null
  revoked_at: string | null
  last_used_at: string | null
  created_by_name: string | null
  created_at: string
}

/** 新建 API 密钥响应，包含仅此一次可见的明文。 */
export interface ModelApiKeyMinted extends ModelApiKey {
  plaintext: string
}

/** 单日模型服务调用统计。 */
export interface ModelCallStat {
  day: string
  total: number
  failed: number
}

/** 推理结果对应的模型标识。 */
export interface OpenModelInfo {
  code: string
  version: number
}

/** 单条预测告警信息。 */
export interface OpenModelWarning {
  row: number
  column: string
  kind: string
  message: string
}

/** 对外模型预测响应。 */
export interface OpenModelPredict {
  model: OpenModelInfo
  predictions: (number | null)[]
  warnings: OpenModelWarning[]
}

/** 将模型注册为库公式的返回结果。 */
export interface ModelFormulaRegistration {
  formula: DatasetFormulaDef
  binding: ModelingBinding
}
