/** @fileoverview 空调台账、空间配置、开机事件、达标时长模型与预测下发的类型契约。 */

import type {
  AcEffectiveCompliance,
  AcModelPredictionMode,
  StartupSourceCheck,
} from './hvacCompliance'

/** 车间的引用形态。 */
export interface WorkshopRef {
  id: string
  name: string
}

/** 房间的引用形态。 */
export interface RoomRef {
  id: string
  name: string
}

/** 车间信息。 */
export interface Workshop {
  id: string
  name: string
  room_count: number
  ac_unit_count: number
  created_at: string
  updated_at: string
}

/** 房间信息。 */
export interface Room {
  id: string
  name: string
  workshop: WorkshopRef
  /** 房间内空调台数。 */
  ac_unit_count: number
  created_at: string
  updated_at: string
}

/** 空调机组信息。 */
export interface AcUnit {
  id: string
  /** 设备唯一编号。 */
  serial: string
  name: string
  room: RoomRef
  workshop: WorkshopRef
  created_at: string
  updated_at: string
}

/** 批量改派空调机组的结果。 */
export interface AcUnitRelocateResult {
  moved_count: number
  room: RoomRef
  workshop: WorkshopRef
}

/** 空调机组列表筛选参数。 */
export type AcUnitFilters = {
  q?: string | undefined
  room_id?: string | undefined
  workshop_id?: string | undefined
}

/** 不分页集合响应的列表容器。 */
export interface AcItemList<TItem> {
  items: TItem[]
}

// 指标 Y 轴分组列表
export const AC_METRIC_GROUPS = [
  'temperature',
  'humidity',
  'pressure',
  'frequency',
] as const
/** 指标 Y 轴分组。 */
export type AcMetricGroup = (typeof AC_METRIC_GROUPS)[number]

/** 数据集中的可读指标定义。 */
export interface AcMetric {
  key: string
  name: string
  unit: string
  group: AcMetricGroup
  /** 是否支持配置达标范围。 */
  is_limitable: boolean
  /** 是否在折线图中默认绘制。 */
  is_charted_by_default: boolean
}

/** 空调可读数据集定义。 */
export interface AcDataset {
  key: string
  name: string
  description: string
  metrics: AcMetric[]
}

/** 空调数据集与外部数据源对象的绑定关系。 */
export interface AcDataBinding {
  dataset: string
  /** 外部数据源对象名。 */
  source_object: string
  created_at: string
  updated_at: string
}

/** 指标达标范围配置，单边为空表示该侧不限制。 */
export interface AcMetricLimit {
  metric: string
  /** 下限值，以精确十进制字符串表示。 */
  lower_limit: string | null
  /** 上限值，以精确十进制字符串表示。 */
  upper_limit: string | null
}

export const AC_METRIC_LIMITS_MAX = 64 // 单次提交的指标达标范围上限

/** 外部数据源中可绑定的对象信息。 */
export interface AcSourceObject {
  name: string
  /** 对象别名，不可用时为空。 */
  caption: string | null
  row_count_hint: number | null
}

/** 原始数据单行测点读数。 */
export type RawSampleReadings = {
  workshop_temp_avg: number | null
  workshop_humidity_avg: number | null
  ac_temp_setpoint: number | null
  ac_humidity_setpoint: number | null
  fresh_air_temp: number | null
  fresh_air_humidity: number | null
  supply_air_temp: number | null
  supply_air_humidity: number | null
  return_air_temp: number | null
  return_air_humidity: number | null
  mixed_air_temp: number | null
  mixed_air_humidity: number | null
  chilled_water_supply_temp: number | null
  chilled_water_supply_pressure: number | null
  heat_steam_temp: number | null
  heat_steam_pressure: number | null
  humidify_steam_temp: number | null
  humidify_steam_pressure: number | null
  fan_frequency: number | null
}

/** 带时间戳的原始测点采样行。 */
export type RawSample = RawSampleReadings & { ts: string }

/** 聚合时序上的单个数据桶。 */
export interface SeriesPoint {
  ts: string
  values: Record<string, number | null>
}

/** 聚合后的时序数据。 */
export interface RawSeries {
  interval_minutes: number
  metrics: string[]
  points: SeriesPoint[]
}

// 开机事件结局枚举
export const STARTUP_OUTCOMES = [
  'usable',
  'set_changed',
  'timeout',
  'data_gap',
  'unassessed',
] as const
/** 开机事件结局类型。 */
export type StartupOutcome = (typeof STARTUP_OUTCOMES)[number]

// 开机事件抽取批次状态枚举
export const STARTUP_BATCH_STATUSES = ['running', 'ready', 'failed'] as const
/** 开机事件抽取批次状态。 */
export type StartupBatchStatus = (typeof STARTUP_BATCH_STATUSES)[number]

/** 开机预测值来源：真实记录（当时生效模型）或历史补全（当前生效模型）。 */
export const STARTUP_PREDICTION_SOURCES = ['recorded', 'backfilled'] as const
export type StartupPredictionSource =
  (typeof STARTUP_PREDICTION_SOURCES)[number]

/** 历史预测补全任务状态，与后端 `BACKFILL_STATUS_*` 常量一致。 */
export const STARTUP_BACKFILL_STATUSES = [
  'queued',
  'running',
  'succeeded',
  'failed',
] as const
export type StartupBackfillStatus = (typeof STARTUP_BACKFILL_STATUSES)[number]

/** 开机起始时刻各机组的原始读数映射。 */
export type StartupReadings = Record<string, Record<string, number | null>>

/** 房间级开机事件记录。 */
export interface StartupEpisode {
  started_at: string
  /** 本次开机同时运行的机组编号列表。 */
  running_set: string[]
  complied_at: string | null
  /** 达标耗时（分钟）；未达标时为空。 */
  duration_minutes: number | null
  outcome: StartupOutcome
  readings: StartupReadings
  /** 起始前连续全停分钟数；不可得时为空。 */
  idle_minutes: number | null
  /** 是否被人工排除。 */
  is_excluded: boolean
  exclusion_reason: string | null
  compliance?: AcEffectiveCompliance[]
  /** 对应生效模型预测的达标时长（分钟）；可为 0，缺测或无模型时为 null。 */
  predicted_duration_minutes?: number | null
  predicted_model_id?: string | null
  predicted_model_version_id?: string | null
  prediction_source?: StartupPredictionSource | null
}

/**
 * 一次关机的结局，与后端 `shutdowns.py` 由契约用例双向锁死。
 */
export const SHUTDOWN_OUTCOMES = [
  'usable',
  'pre_noncompliant',
  'restarted',
  'timeout',
  'data_gap',
  'unassessed',
] as const
export type ShutdownOutcome = (typeof SHUTDOWN_OUTCOMES)[number]

/** 一次全房关机事件。房间级，按全停首帧时刻记录。 */
export interface ShutdownEpisode {
  started_at: string
  /** 关机前一帧仍在运行的空调序号（升序）。 */
  running_set: string[]
  lost_at: string | null
  /** 首次确认失标分钟数；0 表示全停即失标，未确认失标为 null。 */
  loss_minutes: number | null
  /** 全停期间最后确认达标的维持时长（分钟）。 */
  hold_minutes: number | null
  outcome: ShutdownOutcome
  readings: StartupReadings
  temp_slope_5m?: number | null
  humidity_slope_5m?: number | null
  is_excluded: boolean
  exclusion_reason: string | null
  compliance?: AcEffectiveCompliance[]
  /** 对应生效关机模型预测的首次失标时长（分钟）。 */
  predicted_loss_minutes?: number | null
  predicted_model_id?: string | null
  predicted_model_version_id?: string | null
  prediction_source?: StartupPredictionSource | null
}

/** 散点图与误差趋势图的单个关机对比点。 */
export interface ShutdownPredictionPoint {
  started_at: string
  running_set: string[]
  actual_minutes: number
  predicted_loss_minutes: number
  prediction_source: StartupPredictionSource
  predicted_model_version_id: string
}

/** 房间历史/线上关机失标预测对比汇总。 */
export interface ShutdownPredictionSummary {
  total_episodes: number
  predicted_episodes: number
  missing_predictions: number
  overall: PredictionAccuracyBlock
  recorded: PredictionAccuracyBlock
  backfilled: PredictionAccuracyBlock
  versions: PredictionVersionRef[]
  points: ShutdownPredictionPoint[]
  is_points_truncated: boolean
  latest_backfill: StartupPredictionBackfill | null
}

/** 触发历史预测补全的入参。 */
export interface StartupPredictionBackfillInput {
  should_recompute_backfilled?: boolean
}

/** 一次历史开机预测补全任务的进度与统计。 */
export interface StartupPredictionBackfill {
  id: string
  room_id: string
  batch_id: string
  status: StartupBackfillStatus
  should_recompute_backfilled: boolean
  total_count: number
  processed_count: number
  predicted_count: number
  unavailable_count: number
  skipped_count: number
  error: string | null
  requested_by: string
  completed_at: string | null
  created_at: string
  updated_at: string
}

/** 房间最近的历史预测补全任务列表。 */
export interface StartupPredictionBackfills {
  items: StartupPredictionBackfill[]
}

/** 一组实际 vs 预测样本的误差统计，含 0 分钟与等待事件子指标。 */
export interface PredictionAccuracyBlock {
  sample_count: number
  mae: number | null
  rmse: number | null
  bias: number | null
  zero_count: number
  zero_mae: number | null
  waiting_count: number
  waiting_mae: number | null
}

/** 对比视图中出现过的模型版本引用与样本分布。 */
export interface PredictionVersionRef {
  model_version_id: string
  model_id: string | null
  name: string | null
  version: number | null
  count: number
  recorded_count: number
  backfilled_count: number
}

/** 散点图与误差趋势图的单个开机对比点。 */
export interface StartupPredictionPoint {
  started_at: string
  running_set: string[]
  actual_minutes: number
  predicted_duration_minutes: number
  prediction_source: StartupPredictionSource
  predicted_model_version_id: string
}

/** 房间历史/线上预测对比汇总。 */
export interface StartupPredictionSummary {
  total_episodes: number
  predicted_episodes: number
  missing_predictions: number
  overall: PredictionAccuracyBlock
  recorded: PredictionAccuracyBlock
  backfilled: PredictionAccuracyBlock
  versions: PredictionVersionRef[]
  points: StartupPredictionPoint[]
  is_points_truncated: boolean
  latest_backfill: StartupPredictionBackfill | null
}

/** 开机事件抽取批次信息。 */
export interface StartupBatch {
  id: string
  status: StartupBatchStatus
  is_current: boolean
  params_fingerprint: string
  logic_version: number
  window_start: string
  window_end: string
  shard_total: number
  shard_done: number
  episode_count: number
  /** 重算后未匹配任何事件的人工排除记录数。 */
  unmatched_exclusion_count: number
  created_at: string
  updated_at: string
}

/** 单个运行组合的可用事件覆盖数。 */
export interface CombinationCoverage {
  running_set: string[]
  usable_count: number
}

/** 房间开机事件批次列表及状态摘要。 */
export interface StartupBatches {
  items: StartupBatch[]
  current: StartupBatch | null
  coverage: CombinationCoverage[]
  expected_fingerprint: string
  /** 当前批次指纹是否与预期不符。 */
  is_stale: boolean
  /** 房间历史数据时间并集；无法确定时为空。 */
  source_range: SourceRange | null
  /** 数据源范围核查明细；未执行核查时为空。 */
  source_checks?: StartupSourceCheck[] | null
}

/** 外部数据源的实际数据时间范围。 */
export interface SourceRange {
  start: string
  end: string
}

/** 发起开机事件重算的结果。 */
export interface StartupRebuildResult {
  batch_id: string
  status: StartupBatchStatus
  shard_total: number
  /** 实际抽取窗口起点。 */
  window_start: string
  window_end: string
  /** 请求窗口是否被数据源实际范围裁剪。 */
  is_clamped: boolean
}

/** 人工排除开机事件记录。 */
export interface StartupExclusion {
  started_at: string
  reason: string
  excluded_by: string
  created_at: string
}

export const STARTUP_EXCLUSION_REASON_MAX = 500 // 排除原因最大长度

// 内置开机模型训练状态
export const AC_MODEL_STATUSES = [
  'not_requested',
  'queued',
  'training',
  'ready',
  'failed',
] as const
/** 内置开机模型训练状态。 */
export type AcModelStatus = (typeof AC_MODEL_STATUSES)[number]

// 模型预测可靠性分级
export const MODEL_RELIABILITIES = ['reliable', 'indicative', 'weak'] as const
/** 模型预测可靠性等级。 */
export type ModelReliability = (typeof MODEL_RELIABILITIES)[number]

/** 一组折外预测的误差统计。 */
export interface ModelErrorStats {
  count: number
  mae: number
  medae: number
  rmse: number
  coverage: number
  mean_width: number
  /** 决定系数；无法定义或未计算时为空。 */
  r2: number | null
  reliability: ModelReliability
}

/** 包含整体与热行子集统计的模型评估块。 */
export interface ModelMetricsBlock extends ModelErrorStats {
  hot: ModelErrorStats | null
  zero_count: number | null
  /** 零行命中率；无相关样本或未计算时为空。 */
  zero_hit_rate: number | null
  hot_hit_rate: number | null
}

/** 总体及按运行组合拆分的模型评估指标。 */
export interface ModelMetrics {
  overall: ModelMetricsBlock
  /** 按运行组合标识索引的评估块；无样本组合为空。 */
  by_set: Record<string, ModelMetricsBlock | null>
}

/** 房间达标时长模型配置与最近训练结果。 */
export interface AcModel {
  training_pipeline_id?: string | null
  workflow_run_id?: string | null
  id: string
  name: string
  description: string | null
  room: RoomRef
  workshop: WorkshopRef
  /** 模型预测用途模式。 */
  prediction_mode?: AcModelPredictionMode
  /** 模型服务的运行组合列表。 */
  serving_sets: string[][]
  half_life_days: number
  status: AcModelStatus
  error: string | null
  feature_version: number | null
  trained_at: string | null
  /** 显式沿用的开机事件批次标识。 */
  precomputed_batch_id?: string | null
  sample_count: number | null
  window_start: string | null
  window_end: string | null
  metrics: ModelMetrics | null
  /** 训练所依赖的批次指纹是否已变化。 */
  is_batch_stale: boolean
  /** 特征版本是否已过期。 */
  is_feature_stale: boolean
  created_by: string
  created_at: string
  updated_at: string
}

/** 单条折外预测与实测时长对比。 */
export interface ModelPrediction {
  started_at: string
  running_set: string[]
  actual_minutes: number
  p10: number
  p50: number
  p90: number
  fold: number
}

/** 试算时单台机组的工况读数。 */
export interface ModelPredictReadings {
  raw_values?: Record<string, number | null>
  raw_sampled_at?: string
  sampled_at?: string
  workshop_temp_avg?: number
  workshop_humidity_avg?: number
  fresh_air_temp?: number
  fresh_air_humidity?: number
  chilled_water_supply_temp?: number
  ac_temp_setpoint?: number
  ac_humidity_setpoint?: number
  supply_air_temp?: number
  supply_air_humidity?: number
  return_air_temp?: number
  return_air_humidity?: number
  mixed_air_temp?: number
  mixed_air_humidity?: number
  chilled_water_supply_pressure?: number
  heat_steam_temp?: number
  heat_steam_pressure?: number
  humidify_steam_temp?: number
  humidify_steam_pressure?: number
  fan_frequency?: number
  outdoor_temp?: number
  outdoor_humidity?: number
}

/** 达标时长试算入参。 */
export interface ModelPredictInput {
  running_set: string[]
  readings?: Record<string, ModelPredictReadings>
  at?: string
  idle_minutes?: number
}

/** 达标时长试算结果。 */
export interface ModelPredictResult {
  selection_model_id?: string | null
  workflow_model_version_id?: string | null
  p10: number | null
  p50: number
  p90: number | null
  interval_width_minutes: number | null
  /** 开机即达标的概率（0~1）。 */
  instant_probability: number | null
  reliability: ModelReliability | null
  is_in_serving_sets: boolean
  /** 是否由该运行组合专属子模型给出预测。 */
  is_dedicated: boolean
  trained_at: string
  effective_at?: string | null
  compliance?: AcEffectiveCompliance[]
  timezone?: string
}

/** 组合推荐入参。 */
export interface ModelRecommendInput {
  comparison_units?: string[]
  readings?: Record<string, ModelPredictReadings>
  at?: string
  idle_minutes?: number
}

/** 单个运行组合的推荐预测结果。 */
export interface ModelRecommendEntry {
  is_in_serving_sets?: boolean
  workflow_model_version_id?: string | null
  running_set: string[]
  set_key: string
  p10: number | null
  p50: number
  p90: number | null
  interval_width_minutes: number | null
  instant_probability: number | null
  reliability: ModelReliability | null
  is_dedicated: boolean
  /** 是否为当前最优推荐组合。 */
  is_recommended: boolean
}

/** 全部运行组合的推荐排序结果。 */
export interface ModelRecommendResult {
  selection_model_id?: string | null
  items: ModelRecommendEntry[]
  trained_at: string
  effective_at?: string | null
  compliance?: AcEffectiveCompliance[]
  timezone?: string
}

/** 单台机组的实时测点读数。 */
export interface AcUnitReadingValues {
  workshop_temp_avg: number | null
  workshop_humidity_avg: number | null
  fresh_air_temp: number | null
  fresh_air_humidity: number | null
  chilled_water_supply_temp: number | null
  ac_temp_setpoint?: number | null
  ac_humidity_setpoint?: number | null
  supply_air_temp?: number | null
  supply_air_humidity?: number | null
  return_air_temp?: number | null
  return_air_humidity?: number | null
  mixed_air_temp?: number | null
  mixed_air_humidity?: number | null
  chilled_water_supply_pressure?: number | null
  heat_steam_temp?: number | null
  heat_steam_pressure?: number | null
  humidify_steam_temp?: number | null
  humidify_steam_pressure?: number | null
  fan_frequency?: number | null
  outdoor_temp?: number | null
  outdoor_humidity?: number | null
}

/** 单台机组在回看窗口内的最新工况快照。 */
export interface AcUnitLiveReading {
  raw_values?: AcUnitReadingValues | null
  raw_sampled_at?: string | null
  serial: string
  sampled_at: string | null
  is_running: boolean | null
  readings: AcUnitReadingValues
}

/** 房间实时工况快照。 */
export interface RoomLiveReadings {
  prediction_at?: string | null
  idle_minutes?: number | null
  as_of: string
  lookback_minutes: number
  units: AcUnitLiveReading[]
}

export const MODEL_HALF_LIFE_DEFAULT_DAYS = 180 // 模型样本半衰期默认天数

// 预测下发状态枚举
export const MODEL_PUBLISH_STATUSES = ['ok', 'degraded', 'failed'] as const
/** 预测下发状态。 */
export type ModelPublishStatus = (typeof MODEL_PUBLISH_STATUSES)[number]

export const MODEL_NO_PREDICTION = -1 // 无法计算预测值时的哨兵值

export const MODEL_RECOMMENDATION_DATA_TYPE = 'string' // 区域推荐点位数据类型
export const MODEL_DURATION_DATA_TYPES = ['float', 'double'] as const // 组合时长点位数据类型

/** 单个服务组合绑定的 OPC UA 点位。 */
export interface AcModelSetBinding {
  set_key: string
  node_id: string
  identifier: string
  /** 该组合是否仍属于当前模型服务组合。 */
  is_serving: boolean
}

/** 模型预测下发配置与最近运行状态。 */
export interface AcModelPublication {
  model_id: string
  opcua_instance_id: string
  recommendation_node_id: string | null
  shutdown_loss_node_id: string | null
  shutdown_loss_identifier: string | null
  recommendation_identifier: string | null
  is_enabled: boolean
  /** 绑定配置是否完整可用。 */
  is_fully_bound: boolean
  /** 尚未绑定点位的服务组合标识列表。 */
  unbound_set_keys: string[]
  set_bindings: AcModelSetBinding[]
  last_published_at: string | null
  last_status: ModelPublishStatus | null
  last_error: string | null
}

/** 保存模型预测下发绑定的全量入参。 */
export interface AcModelPublicationInput {
  opcua_instance_id: string
  recommendation_node_id?: string | null
  shutdown_loss_node_id?: string | null
  set_bindings: { set_key: string; node_id: string }[]
  is_enabled: boolean
}

/** 单次预测下发中单个点位的写入结果。 */
export interface ModelPublishItem {
  kind?: 'recommendation' | 'startup_duration' | 'shutdown_loss'
  set_key: string | null
  identifier: string | null
  value: string | number | null
  is_written: boolean
  error: string | null
}

/** 单次模型预测下发的汇总结果。 */
export interface ModelPublishResult {
  model_id: string
  status: ModelPublishStatus
  published_at: string
  written_count: number
  items: ModelPublishItem[]
  error: string | null
}
