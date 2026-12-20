/** @fileoverview 验证分析建模前端契约类型与 platform-server OpenAPI 规范的字段及枚举一致性。 */
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { MODELING_TASKS } from '@dt/contracts'

import type {
  ModelingBuiltinTemplate,
  AnomalyDecision,
  OpenModelDetect,
  OpenModelCalculate,
  OpenModelCalculateRequest,
  ModelingVersionUpdateInput,
  ModelingVersionFolder,
  ModelApiKey,
  ModelApiKeyMinted,
  ModelCallStat,
  ModelDeployment,
  ModelFormulaRegistration,
  ModelingBinding,
  ModelingBdmCatalog,
  ModelingBdmCatalogItem,
  ModelingBdmSystems,
  ModelingBdmCapabilities,
  ModelingBdmIndicatorSource,
  ModelingBdmIndicator,
  ModelingBdmIndicators,
  ModelingBindingImpact,
  ModelingBindingUsage,
  ModelingGraph,
  ModelingGraphCheck,
  ModelingGraphEdge,
  ModelingGraphIssue,
  ModelingGraphNode,
  ModelingNodePosition,
  ModelingObservation,
  ModelingObservationIssue,
  ModelingObservationOutput,
  ModelingObservationColumn,
  ModelingNodeRun,
  ModelingNodeRunSummary,
  ModelingOperator,
  ModelingPipeline,
  ModelingPipelineFolder,
  ModelingPipelineMoveResult,
  ModelingPipelineSummary,
  ModelingParamMap,
  ModelingPort,
  ModelingRun,
  ModelingRunSummary,
  ModelingVersion,
  ModelingVersionSummary,
  OpenModelInfo,
  OpenModelPredict,
  OpenModelMissingPolicy,
  OpenModelInput,
  OpenModelDerived,
  OpenModelOutput,
  OpenModelFixedDataPeriod,
  OpenModelCalendarDataPeriod,
  OpenModelSignature,
  OpenModelWarning,
} from '@dt/contracts'

/** OpenAPI 模型定义精简结构。 */
interface OpenApiSchema {
  properties?: Record<string, unknown>
  enum?: string[]
}

// platform-server OpenAPI 规范文件路径
const SPEC_PATH = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'platform-server',
  'openapi.json',
)

const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as {
  components: { schemas: Record<string, OpenApiSchema> }
}

/** 对象属性键集合的类型映射。 */
type Keys<T> = Record<keyof T, true>

// BDM 目录项字段集合
const BDM_ITEM = {
  identifier: true,
  code: true,
  name: true,
  system: true,
  history_available: true,
  table_type: true,
  unit: true,
} satisfies Keys<ModelingBdmCatalogItem>
// BDM 系统列表字段集合
const BDM_SYSTEMS = {
  items: true,
  system_filter_available: true,
} satisfies Keys<ModelingBdmSystems>
// BDM 目录分页响应字段集合
const BDM_CATALOG = {
  kind: true,
  total: true,
  page: true,
  size: true,
  system_filter_available: true,
  items: true,
} satisfies Keys<ModelingBdmCatalog>
// BDM 能力配置字段集合
const BDM_CAPABILITIES = {
  is_configured: true,
  timezone: true,
  minute_intervals: true,
  max_identifiers: true,
  max_formula_identifiers: true,
  max_rows: true,
  load_timeout_s: true,
} satisfies Keys<ModelingBdmCapabilities>
// BDM 指标来源字段集合
const BDM_INDICATOR_SOURCE = {
  source_type: true,
  source_id: true,
  source_property: true,
  alias: true,
  unit: true,
  is_selectable: true,
} satisfies Keys<ModelingBdmIndicatorSource>
// BDM 指标定义字段集合
const BDM_INDICATOR = {
  id: true,
  code: true,
  name: true,
  unit: true,
  sources: true,
} satisfies Keys<ModelingBdmIndicator>
// BDM 指标列表响应字段集合
const BDM_INDICATORS = {
  total: true,
  page: true,
  size: true,
  items: true,
} satisfies Keys<ModelingBdmIndicators>

// 算子端口定义字段集合
const PORT = {
  name: true,
  contract: true,
  label: true,
  is_required: true,
  description: true,
} satisfies Keys<ModelingPort>

// 画布算子定义字段集合
const OPERATOR = {
  code: true,
  name: true,
  description: true,
  category: true,
  spec_version: true,
  icon: true,
  inputs: true,
  outputs: true,
  config_schema: true,
  fit_required: true,
  serving_enabled: true,
  serving_window_required: true,
  serving_channel: true,
  observation_kinds: true,
} satisfies Keys<ModelingOperator>

// 节点画布坐标字段集合
const NODE_POSITION = {
  left: true,
  top: true,
} satisfies Keys<ModelingNodePosition>

// 计算图节点字段集合
const GRAPH_NODE = {
  id: true,
  operator: true,
  alias: true,
  config: true,
  position: true,
} satisfies Keys<ModelingGraphNode>

// 计算图连线字段集合
const GRAPH_EDGE = {
  id: true,
  from_node: true,
  from_port: true,
  to_node: true,
  to_port: true,
} satisfies Keys<ModelingGraphEdge>

// 观测节点定义字段集合
const OBSERVATION = {
  id: true,
  kind: true,
  source_node: true,
  source_port: true,
  columns: true,
  position: true,
} satisfies Keys<ModelingObservation>
// 观测列元信息字段集合
const OBSERVED_COLUMN = {
  key: true,
  dtype: true,
  unit: true,
} satisfies Keys<ModelingObservationColumn>
// 观测输出结构字段集合
const OBSERVED_OUTPUT = {
  columns: true,
  has_time_index: true,
} satisfies Keys<ModelingObservationOutput>
// 观测校验问题字段集合
const OBSERVATION_ISSUE = {
  observation_id: true,
  message: true,
} satisfies Keys<ModelingObservationIssue>

// 流水线计算图字段集合
const GRAPH = {
  observations: true,
  format_version: true,
  nodes: true,
  edges: true,
} satisfies Keys<ModelingGraph>

// 计算图校验问题字段集合
const GRAPH_ISSUE = {
  message: true,
  node_id: true,
  edge_id: true,
} satisfies Keys<ModelingGraphIssue>

// 计算图校验结果字段集合
const GRAPH_CHECK = {
  computation_key: true,
  observation_outputs: true,
  observation_kinds: true,
  observation_issues: true,
  is_valid: true,
  issues: true,
  known_columns: true,
} satisfies Keys<ModelingGraphCheck>

// 流水线摘要字段集合
const PIPELINE_SUMMARY = {
  id: true,
  code: true,
  name: true,
  description: true,
  node_count: true,
  source_table_codes: true,
  created_by_name: true,
  folder_id: true,
  created_at: true,
  updated_at: true,
} satisfies Keys<ModelingPipelineSummary>

// 流水线目录字段集合
const PIPELINE_FOLDER = {
  id: true,
  name: true,
  parent_id: true,
  workflow_count: true,
  created_at: true,
  updated_at: true,
} satisfies Keys<ModelingPipelineFolder>

// 流水线移动结果字段集合
const PIPELINE_MOVE = {
  moved_count: true,
} satisfies Keys<ModelingPipelineMoveResult>

// 流水线详情字段集合
const PIPELINE = {
  computation_key: true,
  graph_revision: true,
  ...PIPELINE_SUMMARY,
  graph: true,
} satisfies Keys<ModelingPipeline>

// 节点运行摘要字段集合
const NODE_RUN_SUMMARY = {
  node_id: true,
  operator: true,
  alias: true,
  ordinal: true,
  status: true,
  duration_ms: true,
  has_preview: true,
  error_text: true,
} satisfies Keys<ModelingNodeRunSummary>

// 节点运行详情字段集合
const NODE_RUN = {
  ...NODE_RUN_SUMMARY,
  preview: true,
  is_preview_truncated: true,
  exported_ports: true,
  report: true,
  fitted: true,
} satisfies Keys<ModelingNodeRun>

// 内置模板摘要字段集合
const BUILTIN_TEMPLATE = {
  key: true,
  label: true,
  hint: true,
  category: true,
} satisfies Keys<ModelingBuiltinTemplate>

// 流水线运行摘要字段集合
const RUN_SUMMARY = {
  id: true,
  pipeline_id: true,
  pipeline_name: true,
  pipeline_code: true,
  instance_id: true,
  published_version_id: true,
  auto_publish: true,
  publication_status: true,
  publication_error: true,
  status: true,
  trigger: true,
  started_at: true,
  finished_at: true,
  duration_ms: true,
  row_count: true,
  is_source_truncated: true,
  is_keeping_frames: true,
  error_text: true,
  created_by_name: true,
  created_at: true,
} satisfies Keys<ModelingRunSummary>

// 流水线运行详情字段集合
const RUN = {
  computation_key: true,
  ...RUN_SUMMARY,
  graph: true,
  nodes: true,
} satisfies Keys<ModelingRun>

// 模型版本摘要字段集合
const VERSION_SUMMARY = {
  id: true,
  pipeline_id: true,
  run_id: true,
  version: true,
  name: true,
  algo: true,
  task: true,
  is_servable: true,
  serving_channel: true,
  unservable_reason: true,
  feature_keys: true,
  target_key: true,
  created_by_name: true,
  created_at: true,
  archived_at: true,
  instance_id: true,
  deployment_count: true,
  deployments_url: true,
  folder_id: true,
} satisfies Keys<ModelingVersionSummary>

// 模型版本详情字段集合
const VERSION = {
  ...VERSION_SUMMARY,
  signature: true,
  has_legacy_utc_time_features: true,
  metrics: true,
  fingerprint: true,
  description: true,
} satisfies Keys<ModelingVersion>

// 参数与特征映射字段集合
const PARAM_MAP = {
  param: true,
  feature: true,
} satisfies Keys<ModelingParamMap>

// 模型绑定引用位置字段集合
const BINDING_USAGE = {
  table_code: true,
  column_key: true,
} satisfies Keys<ModelingBindingUsage>

// 模型绑定记录字段集合
const BINDING = {
  id: true,
  fx_code: true,
  model_version_id: true,
  model_name: true,
  model_version: true,
  param_map: true,
  is_enabled: true,
  is_orphaned: true,
  created_by_name: true,
  created_at: true,
  updated_at: true,
} satisfies Keys<ModelingBinding>

// 模型绑定影响范围字段集合
const BINDING_IMPACT = {
  ...BINDING,
  usages: true,
} satisfies Keys<ModelingBindingImpact>

// 模型部署详情字段集合
const DEPLOYMENT = {
  id: true,
  code: true,
  revision: true,
  model_version_id: true,
  model_name: true,
  model_version: true,
  task: true,
  invoke_url: true,
  signature_url: true,
  name: true,
  description: true,
  is_enabled: true,
  is_servable: true,
  unservable_reason: true,
  max_rows_per_call: true,
  rate_limit_per_minute: true,
  key_count: true,
  created_by_name: true,
  created_at: true,
  updated_at: true,
} satisfies Keys<ModelDeployment>

// 模型 API 密钥字段集合
const API_KEY = {
  id: true,
  deployment_id: true,
  name: true,
  key_prefix: true,
  expires_at: true,
  revoked_at: true,
  last_used_at: true,
  created_by_name: true,
  created_at: true,
} satisfies Keys<ModelApiKey>

// 新签发模型 API 密钥字段集合
const API_KEY_MINTED = {
  ...API_KEY,
  plaintext: true,
} satisfies Keys<ModelApiKeyMinted>

// 模型调用统计字段集合
const CALL_STAT = {
  day: true,
  total: true,
  failed: true,
} satisfies Keys<ModelCallStat>

// 开放模型基础信息字段集合
const OPEN_MODEL_INFO = {
  code: true,
  version: true,
} satisfies Keys<OpenModelInfo>

// 开放模型警告条目字段集合
const OPEN_MODEL_WARNING = {
  row: true,
  column: true,
  kind: true,
  message: true,
} satisfies Keys<OpenModelWarning>

// 开放模型预测结果字段集合
const OPEN_MODEL_PREDICT = {
  model: true,
  predictions: true,
  warnings: true,
} satisfies Keys<OpenModelPredict>

// 开放模型缺失值策略字段集合
const OPEN_MODEL_MISSING_POLICY = {
  on_missing: true,
  on_null: true,
} satisfies Keys<OpenModelMissingPolicy>
// 开放模型输入特征字段集合
const OPEN_MODEL_INPUT = {
  key: true,
  label: true,
  unit: true,
  dtype: true,
  is_required: true,
  default_on_missing: true,
  missing_policy: true,
} satisfies Keys<OpenModelInput>
// 开放模型派生特征字段集合
const OPEN_MODEL_DERIVED = {
  key: true,
  by: true,
  label: true,
} satisfies Keys<OpenModelDerived>
// 开放模型输出字段集合
const OPEN_MODEL_OUTPUT = {
  key: true,
  label: true,
  unit: true,
  dtype: true,
  task: true,
} satisfies Keys<OpenModelOutput>
// 开放模型签名字段集合
const OPEN_MODEL_SIGNATURE = {
  task: true,
  invoke_url: true,
  timestamp_key: true,
  format_version: true,
  requires_timestamp: true,
  data_period: true,
  inputs: true,
  derived: true,
  output: true,
} satisfies Keys<OpenModelSignature>
// 开放模型数据周期字段集合
const OPEN_MODEL_DATA_PERIOD = {
  kind: true,
  interval_ms: true,
  calendar_unit: true,
  timezone: true,
} satisfies Keys<OpenModelFixedDataPeriod> & Keys<OpenModelCalendarDataPeriod>

// 模型公式注册信息字段集合
const FORMULA_REGISTRATION = {
  formula: true,
  binding: true,
} satisfies Keys<ModelFormulaRegistration>

// 异常检测判定结果字段集合
const ANOMALY_DECISION = {
  row: true,
  is_anomaly: true,
  score: true,
  threshold: true,
} satisfies Keys<AnomalyDecision>
// 开放模型异常检测响应字段集合
const OPEN_MODEL_DETECT = {
  model: true,
  results: true,
  warnings: true,
} satisfies Keys<OpenModelDetect>

// 开放模型规则计算响应字段集合
const OPEN_MODEL_CALCULATE = {
  model: true,
  results: true,
} satisfies Keys<OpenModelCalculate>
// 开放模型规则计算入参字段集合
const OPEN_MODEL_CALCULATE_REQUEST = {
  rows: true,
} satisfies Keys<OpenModelCalculateRequest>
// 模型版本更新入参字段集合
const VERSION_UPDATE = {
  name: true,
  description: true,
  folder_id: true,
} satisfies Keys<ModelingVersionUpdateInput>

// 模型版本目录字段集合
const VERSION_FOLDER = {
  id: true,
  name: true,
} satisfies Keys<ModelingVersionFolder>

// 待比对的规范名称与前端字段集合配对列表
const PAIRS: ReadonlyArray<readonly [string, Record<string, true>]> = [
  ['BuiltinModelingTemplateOut', BUILTIN_TEMPLATE],
  ['PortOut', PORT],
  ['CanvasOperatorOut', OPERATOR],
  [
    'OperatorOut',
    Object.fromEntries(
      Object.entries(OPERATOR).filter(([k]) => k !== 'observation_kinds'),
    ),
  ],
  ['NodePosition', NODE_POSITION],
  ['GraphNode', GRAPH_NODE],
  ['GraphEdge', GRAPH_EDGE],
  ['GraphObservation', OBSERVATION],
  ['ObservationIssueOut', OBSERVATION_ISSUE],
  ['ObservationColumnOut', OBSERVED_COLUMN],
  ['ObservationOutputOut', OBSERVED_OUTPUT],
  ['PipelineGraph', GRAPH],
  ['GraphIssueOut', GRAPH_ISSUE],
  ['GraphCheckOut', GRAPH_CHECK],
  ['PipelineSummaryOut', PIPELINE_SUMMARY],
  ['PipelineOut', PIPELINE],
  ['PipelineFolderOut', PIPELINE_FOLDER],
  ['PipelineMoveOut', PIPELINE_MOVE],
  ['NodeRunSummaryOut', NODE_RUN_SUMMARY],
  ['NodeRunOut', NODE_RUN],
  ['RunSummaryOut', RUN_SUMMARY],
  ['RunOut', RUN],
  ['ModelVersionSummaryOut', VERSION_SUMMARY],
  ['ModelVersionOut', VERSION],
  ['ParamMapOut', PARAM_MAP],
  ['ModelBindingUsageOut', BINDING_USAGE],
  ['ModelBindingOut', BINDING],
  ['ModelBindingImpactOut', BINDING_IMPACT],
  ['ModelFormulaOut', FORMULA_REGISTRATION],
  ['ModelDeploymentOut', DEPLOYMENT],
  ['ModelApiKeyOut', API_KEY],
  ['ModelApiKeyMintedOut', API_KEY_MINTED],
  ['ModelCallStatOut', CALL_STAT],
  ['OpenModelInfoOut', OPEN_MODEL_INFO],
  ['OpenModelWarningOut', OPEN_MODEL_WARNING],
  ['OpenModelPredictOut', OPEN_MODEL_PREDICT],
  ['OpenModelMissingPolicyOut', OPEN_MODEL_MISSING_POLICY],
  ['OpenModelInputOut', OPEN_MODEL_INPUT],
  ['OpenModelDerivedOut', OPEN_MODEL_DERIVED],
  ['OpenModelOutputOut', OPEN_MODEL_OUTPUT],
  ['OpenModelFixedDataPeriodOut', OPEN_MODEL_DATA_PERIOD],
  ['OpenModelCalendarDataPeriodOut', OPEN_MODEL_DATA_PERIOD],
  ['OpenModelSignatureOut', OPEN_MODEL_SIGNATURE],
  ['AnomalyDecisionOut', ANOMALY_DECISION],
  ['OpenModelDetectOut', OPEN_MODEL_DETECT],
  ['OpenModelCalculateOut', OPEN_MODEL_CALCULATE],
  ['OpenModelCalculateIn', OPEN_MODEL_CALCULATE_REQUEST],
  ['ModelVersionUpdateIn', VERSION_UPDATE],
  ['ModelVersionFolderOut', VERSION_FOLDER],
  ['BdmCatalogItemOut', BDM_ITEM],
  ['BdmCatalogOut', BDM_CATALOG],
  ['BdmSystemsOut', BDM_SYSTEMS],
  ['BdmCapabilitiesOut', BDM_CAPABILITIES],
  ['BdmIndicatorSourceOut', BDM_INDICATOR_SOURCE],
  ['BdmIndicatorOut', BDM_INDICATOR],
  ['BdmIndicatorsOut', BDM_INDICATORS],
]

/** 校验分析建模前端线形与 OpenAPI 规范一致。 */
describe('分析建模线形与 openapi 一致', () => {
  /** 校验固定周期结构的字段类型与必填约束。 */
  it('固定周期的字段类型与必填性由 OpenAPI 生成', () => {
    expectTypeOf<OpenModelFixedDataPeriod>().toEqualTypeOf<{
      kind: 'fixed'
      interval_ms: number
      calendar_unit?: null
      timezone?: null
    }>()
    expect(
      spec.components.schemas['OpenModelFixedDataPeriodOut'],
    ).toMatchObject({
      required: ['kind', 'interval_ms'],
      properties: {
        kind: { const: 'fixed', type: 'string' },
        interval_ms: { type: 'integer', exclusiveMinimum: 0 },
        calendar_unit: { type: 'null' },
        timezone: { type: 'null' },
      },
    })
  })
  /** 校验日历周期保留单位和时区且签名中周期字段可选。 */
  it('日历周期保留单位和时区，签名允许未知周期', () => {
    expectTypeOf<OpenModelCalendarDataPeriod>().toEqualTypeOf<{
      kind: 'calendar'
      interval_ms?: null
      calendar_unit: 'day' | 'month'
      timezone: string
    }>()
    expectTypeOf<Pick<OpenModelSignature, 'data_period'>>().toEqualTypeOf<{
      data_period?:
        OpenModelFixedDataPeriod | OpenModelCalendarDataPeriod | null
    }>()
    expect(
      spec.components.schemas['OpenModelCalendarDataPeriodOut'],
    ).toMatchObject({
      required: ['kind', 'calendar_unit', 'timezone'],
      properties: {
        kind: { const: 'calendar', type: 'string' },
        interval_ms: { type: 'null' },
        calendar_unit: { enum: ['day', 'month'], type: 'string' },
        timezone: { type: 'string', minLength: 1 },
      },
    })
    expect(
      spec.components.schemas['OpenModelSignatureOut']?.properties?.[
        'data_period'
      ],
    ).toMatchObject({
      anyOf: [
        { $ref: '#/components/schemas/OpenModelFixedDataPeriodOut' },
        { $ref: '#/components/schemas/OpenModelCalendarDataPeriodOut' },
        { type: 'null' },
      ],
    })
    expect(spec.components.schemas['OpenModelSignatureOut']).not.toMatchObject({
      required: expect.arrayContaining(['data_period']),
    })
  })
  /** 校验部署出参声明与模型版本一致的任务类型枚举。 */
  it('部署必需声明与模型版本一致的任务类型', () => {
    expect(spec.components.schemas['ModelDeploymentOut']).toMatchObject({
      required: expect.arrayContaining(['task']),
      properties: {
        task: { type: 'string', enum: [...MODELING_TASKS].sort() },
      },
    })
  })

  /** 校验 BDM 数据类别枚举与生成类型一致。 */
  it('BDM 数据类别与生成类型一致', () => {
    const kinds = [
      'point',
      'raw',
      'formula',
    ] satisfies ModelingBdmCatalog['kind'][]
    expect(spec.components.schemas['BdmKind']?.enum).toEqual(kinds)
  })
  /** 校验内置模板分类枚举与生成类型一致。 */
  it('内置模板用途与生成类型一致', () => {
    const categories = {
      prediction: true,
      detection: true,
      analysis: true,
      rule: true,
    } satisfies Record<ModelingBuiltinTemplate['category'], true>
    expect(spec.components.schemas['BuiltinTemplateCategory']?.enum).toEqual(
      Object.keys(categories),
    )
  })
  /** 校验各分析建模线形的键集合与规范一致。 */
  it.each(PAIRS)('%s 的键与线形逐字相等', (name, wire) => {
    const schema = spec.components.schemas[name]
    expect(schema).toBeDefined()
    const declared = Object.keys(schema?.properties ?? {}).sort()
    expect(Object.keys(wire).sort()).toEqual(declared)
  })

  /** 校验异常检测、规则计算与版本元数据生成类型与规范一致。 */
  it('异常检测、规则计算和版本元数据的生成类型与 OpenAPI 逐字一致', async () => {
    const execute = promisify(execFile)
    await expect(
      execute(
        'uv',
        [
          'run',
          '--no-sync',
          'python',
          '-m',
          'scripts.export_modeling_detection_types',
          '--check',
        ],
        { cwd: dirname(SPEC_PATH), timeout: 60_000 },
      ),
    ).resolves.toMatchObject({ stdout: '' })
  }, 60_000)
})
