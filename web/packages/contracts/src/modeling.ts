/**
 * @fileoverview 分析建模：流水线、算子目录、运行与节点级中间结果的线形。
 *
 * ⚠ 这些类型必须与 platform-server 的 `openapi.json` 逐字一致，由
 * `web/app/tests/contract/modeling-shapes.contract.spec.ts` 钉住。手写类型比真
 * 接口**宽松**时 typecheck / lint / 单测全绿，只在运行时崩。
 *
 * 规格见 docs/MODELING_DESIGN.md。
 */

import type { DatasetFormulaDef } from './dataset'
import type { ModelingPublicationStatus } from './modelingWorkflow'

/** 算子分类，与算子面板的分组一一对应。 */
export const MODELING_CATEGORIES = [
  'source',
  'preprocess',
  'feature',
  'model',
  'postprocess',
  'evaluate',
] as const
export type ModelingCategory = (typeof MODELING_CATEGORIES)[number]

/**
 * 端口上负载的类型标识。两端不相等即不许连线——**这是唯一的类型判据**，
 * 画布的连线前置校验就比它。
 */
export const MODELING_CONTRACTS = [
  'frame@v1',
  'model@v1',
  'metrics@v1',
] as const
export type ModelingContract = (typeof MODELING_CONTRACTS)[number]

/** 一次运行的生命周期。`cancelling` 是必须有的中间格：取消在下一个节点边界才生效。 */
export const MODELING_RUN_STATUSES = [
  'pending',
  'running',
  'cancelling',
  'succeeded',
  'failed',
  'cancelled',
] as const
export type ModelingRunStatus = (typeof MODELING_RUN_STATUSES)[number]

/** 节点比运行多一格 `skipped`：失败即停，它后面的节点一个都没跑。 */
export const MODELING_NODE_STATUSES = [
  ...MODELING_RUN_STATUSES,
  'skipped',
] as const
export type ModelingNodeStatus = (typeof MODELING_NODE_STATUSES)[number]

/** 这次运行是谁发起的。 */
export const MODELING_TRIGGERS = ['manual', 'api', 'schedule'] as const
export type ModelingTrigger = (typeof MODELING_TRIGGERS)[number]

/** 结果摘要的种类。**前端按它显式派发视图，不做结构嗅探。** */
export const MODELING_PREVIEW_KINDS = [
  'frame',
  'model',
  'metrics',
  'unknown',
] as const
export type ModelingPreviewKind = (typeof MODELING_PREVIEW_KINDS)[number]

/** 一个端口。`label` 是画在画布上的短标签，端口名本身是英文标识。 */
export interface ModelingPort {
  name: string
  contract: string
  label: string
  is_required: boolean
  description: string
}

/**
 * 一个算子的完整对外描述。算子面板与参数表单都由它驱动。
 *
 * ⚠ `config_schema` 是 pydantic 生成的标准 JSON Schema，表单**由它动态渲染**，
 * 不按算子 code 硬 switch——那样加一个算子要改四个地方。
 */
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

/** 节点在画布上的位置。只影响观感，不参与任何寻址。 */
export interface ModelingNodePosition {
  left: number
  top: number
}

/** 图上的一个算子实例。⚠ `alias` 只做展示，寻址一律用 `id`。 */
export interface ModelingGraphNode {
  id: string
  operator: string
  alias: string
  config: Record<string, unknown>
  position: ModelingNodePosition
}

/** 一条数据流。⚠ 两端都必须指明端口名，不然表达不出「要连哪一路」。 */
export interface ModelingGraphEdge {
  id: string
  from_node: string
  from_port: string
  to_node: string
  to_port: string
}

export type ModelingObservationKind =
  | 'missing_rate'
  | 'prediction_scatter'
  | 'residual_histogram'
  | 'confusion_matrix'
  | 'anomaly_rate'
  | 'time_series'
  | 'correlation_heatmap'
  | 'quantile_box'

export interface ModelingObservation {
  id: string
  kind: ModelingObservationKind
  source_node: string
  source_port: string
  columns: string[]
  position: ModelingNodePosition
}

export interface ModelingObservationColumn {
  key: string
  dtype: 'number' | 'bool' | 'string' | null
  unit: string | null
}

export interface ModelingObservationOutput {
  columns: ModelingObservationColumn[] | null
  has_time_index: boolean | null
}

export interface ModelingObservationIssue {
  observation_id: string
  message: string
}

/** 一张完整的流水线图。整体保存、整体校验、整体运行。 */
export interface ModelingGraph {
  format_version: string
  nodes: ModelingGraphNode[]
  edges: ModelingGraphEdge[]
  observations?: ModelingObservation[]
}

/** 一条图校验问题。`node_id` / `edge_id` 给界面定位，两者都空表示整图问题。 */
export interface ModelingGraphIssue {
  message: string
  node_id: string
  edge_id: string
}

/** 一次图校验的结果。问题**逐条列全**，不是只报第一条。 */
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
  /**
   * `{节点 id: 这个节点输入上看得见的列}`；`null` = 静态推不出来，不收窄。
   *
   * ⚠ 列候选**由后端算**，前端不许再推一份：两份口径各自自洽而真跑起来对不上，
   * 加进会造列的算子之后更是整条错。
   */
  known_columns: Record<string, string[] | null>
}

/** 流水线列表里的一条，不带图。 */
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

export interface ModelingPipelineFolder {
  id: string
  name: string
  parent_id: string | null
  workflow_count: number
  created_at: string
  updated_at: string
}

export interface ModelingPipelineMoveResult {
  moved_count: number
}

/** 流水线详情，带整张图。 */
export interface ModelingPipeline extends ModelingPipelineSummary {
  graph_revision?: string
  computation_key?: string
  graph: ModelingGraph
}

/** 一个节点在这次运行里的状态，**不含结果摘要**（列表接口每秒被轮询）。 */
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

/** 单个节点的详情，含结果摘要。按节点懒加载。 */
export interface ModelingNodeRun extends ModelingNodeRunSummary {
  preview: Record<string, unknown>
  is_preview_truncated: boolean
  /**
   * 留下了全量结果的那些端口。
   *
   * ⚠ 只有端口名，没有对象键：键是服务端的事，交出去等于把「猜一个别的键」
   * 那条路也一起交出去。
   */
  exported_ports: string[]
  /**
   * 这一步在结果面上讲的那些块：`{blocks, dropped, note}`。
   *
   * ⚠ `null` = 这次运行早于结果面上线，或这一步没有可讲的。界面上退化成
   * 升级前的样子，不摆空态。
   */
  report: Record<string, unknown> | null
  /**
   * 这一步学到的参数：填充值、上下界、标准化统计量、类目清单、载荷。
   *
   * ⚠ 只读出口——它独立成列是为了不让摘要预算削掉它，不是为了不让看。
   */
  fitted: Record<string, unknown> | null
}

/** 运行列表里的一条。 */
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
  /** 这次运行有没有留下全量结果。界面按它决定下载入口显不显示。 */
  is_keeping_frames: boolean
  error_text: string | null
  created_by_name: string | null
  created_at: string
}

/**
 * 运行详情：状态 + 节点清单 + 当时那份图。
 *
 * ⚠ `graph` 是**运行时冻结的快照**，不是流水线现在那份：不然历史运行的界面会
 * 显示当前的参数、配着当时的结果。
 */
export interface ModelingRun extends ModelingRunSummary {
  computation_key?: string
  graph: ModelingGraph
  nodes: ModelingNodeRunSummary[]
}

/** 模型的任务类型，决定评估指标用哪一套。 */
export const MODELING_TASKS = [
  'regression',
  'classification',
  'anomaly_detection',
  'rule_calculation',
] as const
export type ModelingTask = (typeof MODELING_TASKS)[number]

/**
 * 拟合参数怎么带到推理侧。`json` = 纯数据表达，`binary` = 二进制产物。
 *
 * ⚠ 只有 `json` 的版本才可上线：能走纯数据的一律不许走二进制，否则二进制会
 * 因为「省事」逐渐吃掉纯数据那条路，反序列化面越铺越大。
 */
export const MODELING_SERVING_CHANNELS = ['json', 'binary'] as const
export type ModelingServingChannel = (typeof MODELING_SERVING_CHANNELS)[number]

/** 版本列表里的一条。 */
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

/** 模型签名里的一个入口列：调用方要提供的东西。 */
export interface ModelingSignatureInput {
  key: string
  label: string
  unit: string
  dtype: string
  /** 推理链上没有哪一步会替它补空值时为真。 */
  is_required: boolean
  /** 可缺省时会被填成什么。 */
  default_on_missing: number | null
  training_stats: Record<string, number>
}

/** 管线自己造出来的一列。调用方不必给，只做展示。 */
export interface ModelingSignatureDerived {
  key: string
  by: string
  label: string
}

/** 预测值出模型之后还要过的一步。只做展示。 */
export interface ModelingSignaturePostprocess {
  operator: string
  label: string
  config: Record<string, unknown>
}

/**
 * 模型签名：面向人与第三方系统的输入输出说明。
 *
 * ⚠ **不参与任何计算**：推理只读可服务表示。别从这里读列名。
 */
export interface ModelingSignature {
  format_version: string
  requires_timestamp?: boolean
  inputs: ModelingSignatureInput[]
  derived: ModelingSignatureDerived[]
  /** 早于后处理的历史版本没有这个键。 */
  postprocess?: ModelingSignaturePostprocess[]
  output: {
    key: string
    label: string
    unit: string
    dtype: string
    task: string
  }
}

/** 版本详情，带发布时冻结的指标、指纹与模型签名。 */
export interface ModelingVersion extends ModelingVersionSummary {
  /** ⚠ 不叫 `schema`：那个名字在后端会与 `BaseModel.schema` 撞并当场告警。 */
  signature: ModelingSignature | Record<string, never>
  has_legacy_utc_time_features?: boolean
  metrics: Record<string, number | null>
  fingerprint: Record<string, unknown>
  description: string | null
}

/** 一个形参落到哪个特征列上。⚠ 映射按**位置**定，名字只用于展示。 */
export interface ModelingParamMap {
  param: string
  feature: string
}

/** 一条受影响的台账列。 */
export interface ModelingBindingUsage {
  table_code: string
  column_key: string
}

/**
 * 一条绑定：公式库条目 ⇄ 模型版本。
 *
 * ⚠ `is_orphaned` 是每次列表时现算的——公式条目可能被删掉，而绑定是逻辑引用
 * 拦不住。界面上要如实标出来，不要装作它还好着。
 */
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

/** 换绑的回执：连同「哪些台账列会跟着变」。重算由用户在台账页显式发起。 */
export interface ModelingBindingImpact extends ModelingBinding {
  usages: ModelingBindingUsage[]
}

/**
 * 一个对外服务：把一个模型版本开给系统外的第三方调。
 *
 * ⚠ 与绑定并列而不是替代：绑定把模型接进系统**内**的台账，部署把它开给外面。
 * 两者都钉一个不可变的版本，互不依赖。
 */
export interface ModelDeployment {
  id: string
  /** URL 段。⚠ 建后不可改——第三方的代码里写着它。 */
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
  /** 人关的开关。关了立刻 403，不是静默返回旧值。 */
  is_enabled: boolean
  /** 钉的版本本身能不能上线。⚠ 与 `is_enabled` 是两回事，界面上要分开说。 */
  is_servable: boolean
  unservable_reason: string | null
  max_rows_per_call: number
  rate_limit_per_minute: number
  key_count: number
  created_by_name: string | null
  created_at: string
  updated_at: string
}

/**
 * 一把 API 密钥。
 *
 * ⚠ **没有明文这一格**：明文只在铸出来那一次的回执里出现（`ModelApiKeyMinted`），
 * 之后任何接口都取不回来。界面上要在创建时说清楚并给「复制」。
 */
export interface ModelApiKey {
  id: string
  deployment_id: string
  name: string
  /** 明文的前 12 位，用于在列表里认出是哪一把。 */
  key_prefix: string
  expires_at: string | null
  revoked_at: string | null
  last_used_at: string | null
  created_by_name: string | null
  created_at: string
}

/** 刚铸出来那一把。⚠ `plaintext` 只有这一次拿得到。 */
export interface ModelApiKeyMinted extends ModelApiKey {
  plaintext: string
}

/** 某一天的调用量。 */
export interface ModelCallStat {
  day: string
  total: number
  failed: number
}

/** 算这一次的是哪个模型。 */
export interface OpenModelInfo {
  code: string
  version: number
}

/** 一条预测告警。⚠ 有告警不等于算不出来——外推照样给数，只是标注出来。 */
export interface OpenModelWarning {
  row: number
  column: string
  kind: string
  message: string
}

/** 一次对外预测的结果。⚠ 只有预测值与告警，没有任何训练区间的具体数值。 */
export interface OpenModelPredict {
  model: OpenModelInfo
  predictions: (number | null)[]
  warnings: OpenModelWarning[]
}

/**
 * 一键「注册为公式」的回执：新建的库公式条目与新建的绑定。
 *
 * ⚠ 两样一起回：用户接下来要做的是「去台账把这条公式用上」，而那一步要的是
 * 条目的形参名；只回一个的话他还得再查一次。
 */
export interface ModelFormulaRegistration {
  formula: DatasetFormulaDef
  binding: ModelingBinding
}
