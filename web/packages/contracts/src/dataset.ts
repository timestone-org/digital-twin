/** @fileoverview 数据台账、列公式、记录、人工修正、重算回填与库公式的对外类型契约。 */

// 台账行数据产生方式集合
export const DATASET_COLLECT_MODES = ['manual', 'aggregate'] as const
/** 台账行数据产生方式。 */
export type DatasetCollectMode = (typeof DATASET_COLLECT_MODES)[number]

// 台账列数据来源集合
export const DATASET_COLUMN_SOURCES = ['manual', 'point', 'formula'] as const
/** 台账列数据来源。 */
export type DatasetColumnSource = (typeof DATASET_COLUMN_SOURCES)[number]

// 台账列值数据类型集合
export const DATASET_COLUMN_TYPES = ['number', 'string', 'bool'] as const
/** 台账列值数据类型。 */
export type DatasetColumnType = (typeof DATASET_COLUMN_TYPES)[number]

// 点位历史聚合为台账单元格的聚合函数集合
export const DATASET_AGG_FUNCS = [
  'avg',
  'min',
  'max',
  'last',
  'first',
  'sum',
  'count',
  'delta',
] as const
/** 点位历史聚合函数。 */
export type DatasetAggFunc = (typeof DATASET_AGG_FUNCS)[number]

/** 数据台账列定义。 */
export interface DatasetColumn {
  id: string
  table_id: string
  /** 列唯一标识键（创建后不可修改）。 */
  key: string
  name: string
  unit: string | null
  /** 展示小数位数；null 表示不限制。 */
  decimals: number | null
  data_type: DatasetColumnType
  source: DatasetColumnSource
  /** 点位汇总列的聚合函数。 */
  agg: DatasetAggFunc
  /** 点位汇总列绑定的点位身份标识 `{source_id}:{point_code}`。 */
  node_key: string | null
  formula: string | null
  /** 公式列解析出的依赖信息；非公式列为 null。 */
  formula_deps: DatasetFormulaDeps | null
  order_index: number
  /** 人工录入列是否必填。 */
  is_required: boolean
  /** 录入表单默认值。 */
  default_value: unknown
  created_at: string
  updated_at: string
}

/** 数据台账列表摘要信息。 */
export interface DatasetTableSummary {
  id: string
  /** 台账唯一编码（创建后不可修改）。 */
  code: string
  name: string
  description: string | null
  collect_mode: DatasetCollectMode
  /** 单行数据覆盖的时间桶宽度（毫秒）。 */
  collect_interval_ms: number
  /** 数据保留天数；null 表示永久保留。 */
  retention_days: number | null
  /** 最近一次聚合采集水位时间。 */
  last_collected_ts: string | null
  is_enabled: boolean
  column_count: number
  created_at: string
  updated_at: string
}

/** 数据台账详情（含全部列定义）。 */
export interface DatasetTable extends DatasetTableSummary {
  columns: DatasetColumn[]
}

/** 公式中的跨行引用依赖。 */
export interface DatasetPrevDep {
  key: string
  steps: number
}

/** 公式中的时间窗聚合依赖。 */
export interface DatasetWindowDep {
  func: string
  key: string
  /** 规范化时间窗表达式。 */
  window: string
}

/** 公式中的整列聚合依赖。 */
export interface DatasetWholeDep {
  func: string
  key: string
}

/** 公式中的跨表直接引用依赖。 */
export interface DatasetExternalDep {
  table: string
  key: string
}

/** 公式解析生成的完整依赖清单。 */
export interface DatasetFormulaDeps {
  same_row: string[]
  prev: DatasetPrevDep[]
  window: DatasetWindowDep[]
  whole: DatasetWholeDep[]
  external: DatasetExternalDep[]
  /** 公式引用的预测模型标识列表。 */
  model: string[]
  /** 本表被引用的列键名并集。 */
  referenced_keys: string[]
}

/** 公式目录中的通用选项条目。 */
export interface DatasetCatalogChoice {
  value: string
  label: string
}

/** 公式目录中的函数签名与元信息。 */
export interface DatasetCatalogFunction {
  name: string
  category: string
  signature: string
  description: string
  example: string
  args: string[]
  min_args: number
  /** 最大参数个数；null 表示不限制。 */
  max_args: number | null
}

/** 公式编辑器中可引用的本表列信息。 */
export interface DatasetFormulaColumn {
  key: string
  name: string
  unit: string | null
  data_type: DatasetColumnType
  source: DatasetColumnSource
}

/** 公式编辑器中可跨表引用的台账信息。 */
export interface DatasetFormulaTable {
  code: string
  name: string
}

/** 公式编辑器使用的函数、运算符、可引用列/表与库公式目录。 */
export interface DatasetFormulaCatalog {
  categories: DatasetCatalogChoice[]
  functions: DatasetCatalogFunction[]
  operators: DatasetCatalogChoice[]
  window_units: DatasetCatalogChoice[]
  rules: string[]
  columns: DatasetFormulaColumn[]
  tables: DatasetFormulaTable[]
  /** 当前启用的库公式编码列表。 */
  library: string[]
}

/** 公式语法与依赖校验结果。 */
export interface DatasetFormulaValidation {
  is_ok: boolean
  error: string | null
  deps: DatasetFormulaDeps | null
  /** 结构化公式记号树。 */
  notation: Record<string, unknown> | null
  notation_text: string | null
}

/** 公式单行试算结果。 */
export interface DatasetFormulaPreview {
  is_ok: boolean
  value: unknown
  error: string | null
  /** 被引用但本次试算未提供值的列名列表。 */
  missing: string[]
  /** 是否建议改用 SUM 函数以容忍缺失值。 */
  should_suggest_sum: boolean
  /** 试算时按空值处理的历史引用列表。 */
  history_refs: string[]
}

// 台账记录写入来源集合
export const DATASET_RECORD_SOURCES = ['manual', 'collect', 'import'] as const
/** 台账记录写入来源。 */
export type DatasetRecordSource = (typeof DATASET_RECORD_SOURCES)[number]

/** 单元格人工修正审计标记。 */
export interface DatasetOverride {
  value: unknown
  /** 修正人用户 ID。 */
  by: string | null
  by_name: string | null
  at: string
  reason: string | null
}

/** 台账单行数据记录。 */
export interface DatasetRecord {
  row_id: string
  ts: string
  /** 定位数据行的完整 UTC 时间戳。 */
  locator_ts?: string | null
  /** 生效值映射（人工修正优先）。 */
  values: Record<string, unknown>
  /** 各列人工修正痕迹；整行无修正时为 null。 */
  overrides: Record<string, DatasetOverride> | null
  /** 各点位汇总列的桶内样本计数。 */
  samples: Record<string, number> | null
  computed: Record<string, unknown>
  /** 求值失败的列及原因映射；全部成功时为 null。 */
  compute_error: Record<string, string> | null
  source: DatasetRecordSource
  created_by_name: string | null
  created_at: string
  updated_at: string
}

/** 台账记录写入结果。 */
export interface DatasetRecordWrite {
  record: DatasetRecord
  has_stale_downstream: boolean
}

/** 台账记录删除结果。 */
export interface DatasetRecordDelete {
  deleted_row_id: string
  has_stale_downstream: boolean
}

/** 写入或撤销人工修正的结果。 */
export interface DatasetOverrideWrite extends DatasetRecordWrite {
  cleared: string[]
}

/** 批量撤销人工修正的执行结果。 */
export interface DatasetOverrideBulkClear {
  cleared_rows: number
  /** 已撤销修正的单元格总数。 */
  cleared_cells: number
  recomputed: number
  /** 重算发生求值错误的行数。 */
  failed: number
  /** 是否达到单批处理上限而截断。 */
  is_truncated: boolean
  limit: number
}

/** 台账最新一行的值快照。 */
export interface DatasetLatest {
  /** 最新行时间戳；无数据时为 null。 */
  ts: string | null
  values: Record<string, unknown>
  computed: Record<string, unknown>
}

/** 按台账编码批量读取最新值的请求载荷。 */
export interface DatasetBatchLatestInput {
  codes: string[]
}

/** 批量最新值响应中的单张台账结果。 */
export interface DatasetBatchLatestItem {
  code: string
  table_id: string | null
  collect_mode: DatasetCollectMode | null
  collect_interval_ms: number | null
  is_enabled: boolean | null
  ts: string | null
  values: Record<string, unknown>
  computed: Record<string, unknown>
  column_keys: string[]
  is_missing: boolean
}

/** 按台账编码批量查询最新值的响应载荷。 */
export interface DatasetBatchLatest {
  items: DatasetBatchLatestItem[]
}

/** 台账时序查询返回的单个数据点。 */
export interface DatasetSeriesPoint {
  ts: string
  value: unknown
}

/** 多列台账时间序列查询结果。 */
export interface DatasetSeries {
  series: Record<string, DatasetSeriesPoint[]>
  is_truncated: boolean
  limit: number
}

// 重算任务执行状态集合
export const DATASET_RECOMPUTE_STATUSES = ['running', 'done', 'failed'] as const
/** 重算任务执行状态。 */
export type DatasetRecomputeStatus = (typeof DATASET_RECOMPUTE_STATUSES)[number]

/** 公式重算任务状态与统计结果。 */
export interface DatasetRecomputeJob {
  table_id: string
  table_code: string
  status: DatasetRecomputeStatus
  /** 任务起始时间；为空表示不限起点。 */
  since: string | null
  until: string | null
  recomputed: number
  failed: number
  /** 待重算行数是否达到单批上限而截断。 */
  is_truncated: boolean
  limit: number
  started_at: string
  updated_at: string
  finished_at: string | null
  /** 失败原因说明（仅 failed 状态存在）。 */
  error: string | null
  message: string
}

// 历史回填任务执行状态集合
export const DATASET_BACKFILL_STATUSES = [
  'running',
  'done',
  'cancelled',
  'failed',
] as const
/** 历史回填任务执行状态。 */
export type DatasetBackfillStatus = (typeof DATASET_BACKFILL_STATUSES)[number]

/** 历史数据回填任务状态与进度明细。 */
export interface DatasetBackfillJob {
  table_id: string
  table_code: string
  status: DatasetBackfillStatus
  /** 单行覆盖的时间桶宽度（毫秒）。 */
  interval_ms: number
  /** 实际回填的时间区间起点与终点。 */
  since: string
  until: string
  /** 请求提交的原始时间区间起点与终点。 */
  requested_since: string
  requested_until: string
  is_clamped: boolean
  /** 历史取数路径标识。 */
  fast_path: string
  total_buckets: number
  done_buckets: number
  written_rows: number
  recomputed: number
  recompute_failed: number
  /** 触发重算时是否达到单批上限而截断。 */
  is_recompute_truncated: boolean
  /** 当前已处理的桶游标；尚未完成首批时为 null。 */
  cursor: string | null
  started_at: string
  updated_at: string
  finished_at: string | null
  /** 失败原因说明（仅 failed 状态存在）。 */
  error: string | null
  message: string
  /** 裁剪、路径与截断等提示说明列表。 */
  notes: string[]
}

// 库公式形参类型集合
export const DATASET_FORMULA_PARAM_KINDS = ['column', 'value'] as const
/** 库公式形参类型。 */
export type DatasetFormulaParamKind =
  (typeof DATASET_FORMULA_PARAM_KINDS)[number]

/** 库公式单个形参定义。 */
export interface DatasetFormulaParam {
  name: string
  kind: DatasetFormulaParamKind
  /** 形参展示标签。 */
  label: string
  hint: string
  /** 形参默认值声明。 */
  default: unknown
}

/** 可复用的全局库公式定义。 */
export interface DatasetFormulaDef {
  id: string
  /** 库公式调用编码（创建后不可修改）。 */
  code: string
  name: string
  category: string
  /** 包含形参占位符的公式体表达式。 */
  expression: string
  params: DatasetFormulaParam[]
  description: string | null
  /** 是否为系统内置预设公式。 */
  is_builtin: boolean
  /** 是否处于启用状态。 */
  is_enabled: boolean
  /** 公式调用签名展示文本。 */
  signature: string
  created_at: string
  updated_at: string
}

/** 库公式被某台账列引用的明细。 */
export interface DatasetFormulaUsage {
  table_id: string
  table_code: string
  table_name: string
  column_id: string
  column_key: string
  column_name: string
  formula: string
  /** 是否由列公式直接调用（false 表示通过其他库公式间接引用）。 */
  is_direct: boolean
}

/** 包含当前引用清单的库公式详情。 */
export interface DatasetFormulaDefWithUsages extends DatasetFormulaDef {
  usages: DatasetFormulaUsage[]
}
