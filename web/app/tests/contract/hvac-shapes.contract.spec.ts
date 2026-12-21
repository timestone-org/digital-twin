/** @fileoverview 校验空调与空间领域前端契约类型、取值集合及端点响应与平台 OpenAPI 契约一致。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PREDICTION_MODES } from '@/features/hvac/modelView'
import type {
  AcCompliancePolicy,
  AcCompliancePolicyInput,
  AcEffectiveCompliance,
  AcShutdownLoss,
  AcShutdownLossInput,
  AcTrainingSchedule,
  AcTrainingScheduleInput,
  AcWinterPeriod,
  AcWorkflowBinding,
  AcWorkflowBindingAssessment,
  AcWorkflowCandidate,
  AcModel,
  AcModelPublication,
  AcModelPublicationInput,
  AcModelSetBinding,
  AcUnitLiveReading,
  AcUnitReadingValues,
  RoomLiveReadings,
  ModelErrorStats,
  ModelMetrics,
  ModelMetricsBlock,
  ModelPrediction,
  ModelPredictResult,
  ModelPublishItem,
  ModelPublishResult,
  ModelRecommendEntry,
  ModelRecommendResult,
  AcDataBinding,
  AcDataset,
  AcItemList,
  AcMetric,
  AcMetricLimit,
  AcSourceObject,
  AcUnit,
  AcUnitRelocateResult,
  CombinationCoverage,
  CursorPage,
  Page,
  RawSample,
  RawSeries,
  Room,
  RoomRef,
  SeriesPoint,
  ShutdownEpisode,
  ShutdownPredictionPoint,
  ShutdownPredictionSummary,
  StartupBatch,
  StartupBatches,
  StartupSourceCheck,
  StartupEpisode,
  StartupExclusion,
  StartupPredictionBackfill,
  StartupPredictionBackfillInput,
  StartupPredictionBackfills,
  StartupPredictionPoint,
  StartupPredictionSummary,
  PredictionAccuracyBlock,
  PredictionVersionRef,
  SourceRange,
  StartupRebuildResult,
  Workshop,
  WorkshopRef,
} from '@dt/contracts'
import {
  AC_METRIC_GROUPS,
  AC_METRIC_LIMITS_MAX,
  STARTUP_BACKFILL_STATUSES,
  STARTUP_BATCH_STATUSES,
  STARTUP_EXCLUSION_REASON_MAX,
  SHUTDOWN_OUTCOMES,
  STARTUP_OUTCOMES,
  STARTUP_PREDICTION_SOURCES,
} from '@dt/contracts'

/** OpenAPI Schema 字段与枚举定义。 */
interface OpenApiSchema {
  properties?: Record<string, unknown>
  enum?: string[]
}

// 平台服务 OpenAPI 契约文件路径
const SPEC_PATH = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'platform-server',
  'openapi.json',
)

// 后端指标目录源码文件路径
const CATALOG_PATH = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'platform-server',
  'src',
  'platform_server',
  'apps',
  'hvac',
  'datasets.py',
)

const schemas = (
  JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as {
    components: { schemas: Record<string, OpenApiSchema> }
  }
).components.schemas

/** OpenAPI 属性约束描述。 */
interface OpenApiProperty {
  format?: string
  maxItems?: number
  maxLength?: number
  anyOf?: { type?: string }[]
}

/** OpenAPI 对象结构与必填字段描述。 */
interface OpenApiShape {
  required?: string[]
  properties?: Record<string, OpenApiProperty | undefined>
}

/** 获取批次重算或预测补全端点的响应码映射表。 */
function rebuildResponses(
  path = '/api/v1/platform/rooms/{room_id}/startup-batches:rebuild',
): Record<string, unknown> | undefined {
  const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as {
    paths: Record<
      string,
      Record<string, { responses?: Record<string, unknown> }>
    >
  }
  return spec.paths[path]?.post?.responses
}

/** 获取契约模型的详细属性约束视图。 */
function detailed(): Record<string, OpenApiShape | undefined> {
  return (
    JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as {
      components: { schemas: Record<string, OpenApiShape> }
    }
  ).components.schemas
}

/** 类型键集完整性校验辅助类型。 */
type Keys<T> = Record<keyof T, true>

// 契约名与前端类型键集映射表
const SHAPES: Record<string, Record<string, true>> = {
  WorkshopRef: {
    id: true,
    name: true,
  } satisfies Keys<WorkshopRef>,

  RoomRef: {
    id: true,
    name: true,
  } satisfies Keys<RoomRef>,

  WorkshopOut: {
    id: true,
    name: true,
    room_count: true,
    ac_unit_count: true,
    created_at: true,
    updated_at: true,
  } satisfies Keys<Workshop>,

  RoomOut: {
    id: true,
    name: true,
    workshop: true,
    ac_unit_count: true,
    created_at: true,
    updated_at: true,
  } satisfies Keys<Room>,

  AcUnitOut: {
    id: true,
    serial: true,
    name: true,
    room: true,
    workshop: true,
    created_at: true,
    updated_at: true,
  } satisfies Keys<AcUnit>,

  AcUnitRelocateOut: {
    moved_count: true,
    room: true,
    workshop: true,
  } satisfies Keys<AcUnitRelocateResult>,

  Page_AcUnitOut_: {
    items: true,
    page: true,
    size: true,
    total: true,
  } satisfies Keys<Page<AcUnit>>,

  DatasetsOut: {
    items: true,
  } satisfies Keys<AcItemList<AcDataset>>,

  DatasetOut: {
    key: true,
    name: true,
    description: true,
    metrics: true,
  } satisfies Keys<AcDataset>,

  MetricOut: {
    key: true,
    name: true,
    unit: true,
    group: true,
    is_limitable: true,
    is_charted_by_default: true,
  } satisfies Keys<AcMetric>,

  AcDataBindingsOut: {
    items: true,
  } satisfies Keys<AcItemList<AcDataBinding>>,

  AcDataBindingOut: {
    dataset: true,
    source_object: true,
    created_at: true,
    updated_at: true,
  } satisfies Keys<AcDataBinding>,

  MetricLimitsOut: {
    items: true,
  } satisfies Keys<AcItemList<AcMetricLimit>>,

  MetricLimitOut: {
    metric: true,
    lower_limit: true,
    upper_limit: true,
  } satisfies Keys<AcMetricLimit>,

  SourceObjectsOut: {
    items: true,
  } satisfies Keys<AcItemList<AcSourceObject>>,

  SourceObjectOut: {
    name: true,
    caption: true,
    row_count_hint: true,
  } satisfies Keys<AcSourceObject>,

  CursorPage_RawSampleOut_: {
    items: true,
    next: true,
    has_more: true,
  } satisfies Keys<CursorPage<RawSample>>,

  RawSampleOut: {
    ts: true,
    workshop_temp_avg: true,
    workshop_humidity_avg: true,
    ac_temp_setpoint: true,
    ac_humidity_setpoint: true,
    fresh_air_temp: true,
    fresh_air_humidity: true,
    supply_air_temp: true,
    supply_air_humidity: true,
    return_air_temp: true,
    return_air_humidity: true,
    mixed_air_temp: true,
    mixed_air_humidity: true,
    chilled_water_supply_temp: true,
    chilled_water_supply_pressure: true,
    heat_steam_temp: true,
    heat_steam_pressure: true,
    humidify_steam_temp: true,
    humidify_steam_pressure: true,
    fan_frequency: true,
  } satisfies Keys<RawSample>,

  RawSeriesOut: {
    interval_minutes: true,
    metrics: true,
    points: true,
  } satisfies Keys<RawSeries>,

  SeriesPointOut: {
    ts: true,
    values: true,
  } satisfies Keys<SeriesPoint>,

  WinterPeriodIn: { start: true, end: true } satisfies Keys<AcWinterPeriod>,
  CompliancePolicyIn: {
    winter_period: true,
    non_winter: true,
    winter: true,
  } satisfies Keys<AcCompliancePolicyInput>,
  CompliancePolicyOut: {
    winter_period: true,
    non_winter: true,
    winter: true,
    effective_at: true,
    effective_season: true,
    timezone: true,
  } satisfies Keys<AcCompliancePolicy>,
  EffectiveComplianceOut: {
    serial: true,
    season: true,
    limits: true,
  } satisfies Keys<AcEffectiveCompliance>,
  AcTrainingScheduleIn: {
    is_enabled: true,
    interval_minutes: true,
    first_run_at: true,
    expected_revision: true,
  } satisfies Keys<AcTrainingScheduleInput>,
  AcTrainingScheduleOut: {
    is_enabled: true,
    interval_minutes: true,
    revision: true,
    next_run_at: true,
    last_run_at: true,
    last_status: true,
    last_reason: true,
    sample_count: true,
    incumbent_mae: true,
    candidate_mae: true,
  } satisfies Keys<AcTrainingSchedule>,
  AcWorkflowBindingOut: {
    kind: true,
    serial: true,
    running_set: true,
    model_version_id: true,
    assessment: true,
  } satisfies Keys<AcWorkflowBinding>,
  AcWorkflowBindingAssessmentOut: {
    is_eligible: true,
    reason: true,
    name: true,
    version: true,
    pipeline_id: true,
  } satisfies Keys<AcWorkflowBindingAssessment>,
  AcWorkflowCandidateOut: {
    pipeline_id: true,
    evaluation_mae: true,
    evaluation_rmse: true,
    kind: true,
    serial: true,
    running_set: true,
    model_version_id: true,
    name: true,
    version: true,
  } satisfies Keys<AcWorkflowCandidate>,

  StartupEpisodeOut: {
    started_at: true,
    running_set: true,
    complied_at: true,
    duration_minutes: true,
    outcome: true,
    readings: true,
    idle_minutes: true,
    is_excluded: true,
    exclusion_reason: true,
    compliance: true,
    predicted_duration_minutes: true,
    predicted_model_id: true,
    predicted_model_version_id: true,
    prediction_source: true,
  } satisfies Keys<StartupEpisode>,

  StartupPredictionBackfillIn: {
    should_recompute_backfilled: true,
  } satisfies Keys<StartupPredictionBackfillInput>,

  StartupPredictionBackfillOut: {
    id: true,
    room_id: true,
    batch_id: true,
    status: true,
    should_recompute_backfilled: true,
    total_count: true,
    processed_count: true,
    predicted_count: true,
    unavailable_count: true,
    skipped_count: true,
    error: true,
    requested_by: true,
    completed_at: true,
    created_at: true,
    updated_at: true,
  } satisfies Keys<StartupPredictionBackfill>,

  StartupPredictionBackfillsOut: {
    items: true,
  } satisfies Keys<StartupPredictionBackfills>,

  PredictionAccuracyBlockOut: {
    sample_count: true,
    mae: true,
    rmse: true,
    bias: true,
    zero_count: true,
    zero_mae: true,
    waiting_count: true,
    waiting_mae: true,
  } satisfies Keys<PredictionAccuracyBlock>,

  PredictionVersionRefOut: {
    model_version_id: true,
    model_id: true,
    name: true,
    version: true,
    count: true,
    recorded_count: true,
    backfilled_count: true,
  } satisfies Keys<PredictionVersionRef>,

  StartupPredictionPointOut: {
    started_at: true,
    running_set: true,
    actual_minutes: true,
    predicted_duration_minutes: true,
    prediction_source: true,
    predicted_model_version_id: true,
  } satisfies Keys<StartupPredictionPoint>,

  StartupPredictionSummaryOut: {
    total_episodes: true,
    predicted_episodes: true,
    missing_predictions: true,
    overall: true,
    recorded: true,
    backfilled: true,
    versions: true,
    points: true,
    is_points_truncated: true,
    latest_backfill: true,
  } satisfies Keys<StartupPredictionSummary>,

  StartupBatchOut: {
    id: true,
    status: true,
    is_current: true,
    params_fingerprint: true,
    logic_version: true,
    window_start: true,
    window_end: true,
    shard_total: true,
    shard_done: true,
    episode_count: true,
    unmatched_exclusion_count: true,
    created_at: true,
    updated_at: true,
  } satisfies Keys<StartupBatch>,

  StartupSourceCheckOut: {
    ac_unit_id: true,
    serial: true,
    status: true,
    available_range: true,
  } satisfies Keys<StartupSourceCheck>,

  StartupBatchesOut: {
    source_checks: true,
    items: true,
    current: true,
    coverage: true,
    expected_fingerprint: true,
    is_stale: true,
    source_range: true,
  } satisfies Keys<StartupBatches>,

  SourceRangeOut: {
    start: true,
    end: true,
  } satisfies Keys<SourceRange>,

  CombinationCoverageOut: {
    running_set: true,
    usable_count: true,
  } satisfies Keys<CombinationCoverage>,

  StartupRebuildOut: {
    batch_id: true,
    status: true,
    shard_total: true,
    window_start: true,
    window_end: true,
    is_clamped: true,
  } satisfies Keys<StartupRebuildResult>,

  StartupExclusionOut: {
    started_at: true,
    reason: true,
    excluded_by: true,
    created_at: true,
  } satisfies Keys<StartupExclusion>,

  CursorPage_StartupEpisodeOut_: {
    items: true,
    next: true,
    has_more: true,
  } satisfies Keys<CursorPage<StartupEpisode>>,

  ShutdownEpisodeOut: {
    started_at: true,
    running_set: true,
    lost_at: true,
    loss_minutes: true,
    hold_minutes: true,
    outcome: true,
    readings: true,
    temp_slope_5m: true,
    humidity_slope_5m: true,
    is_excluded: true,
    exclusion_reason: true,
    compliance: true,
    predicted_loss_minutes: true,
    predicted_model_id: true,
    predicted_model_version_id: true,
    prediction_source: true,
  } satisfies Keys<ShutdownEpisode>,

  ShutdownPredictionPointOut: {
    started_at: true,
    running_set: true,
    actual_minutes: true,
    predicted_loss_minutes: true,
    prediction_source: true,
    predicted_model_version_id: true,
  } satisfies Keys<ShutdownPredictionPoint>,

  ShutdownPredictionSummaryOut: {
    total_episodes: true,
    predicted_episodes: true,
    missing_predictions: true,
    overall: true,
    recorded: true,
    backfilled: true,
    versions: true,
    points: true,
    is_points_truncated: true,
    latest_backfill: true,
  } satisfies Keys<ShutdownPredictionSummary>,

  CursorPage_ShutdownEpisodeOut_: {
    items: true,
    next: true,
    has_more: true,
  } satisfies Keys<CursorPage<ShutdownEpisode>>,

  AcModelOut: {
    id: true,
    name: true,
    description: true,
    room: true,
    workshop: true,
    prediction_mode: true,
    serving_sets: true,
    half_life_days: true,
    status: true,
    error: true,
    training_pipeline_id: true,
    workflow_run_id: true,
    feature_version: true,
    trained_at: true,
    precomputed_batch_id: true,
    sample_count: true,
    window_start: true,
    window_end: true,
    metrics: true,
    is_batch_stale: true,
    is_feature_stale: true,
    created_by: true,
    created_at: true,
    updated_at: true,
  } satisfies Keys<AcModel>,

  ErrorStatsOut: {
    count: true,
    mae: true,
    medae: true,
    rmse: true,
    coverage: true,
    mean_width: true,
    r2: true,
    reliability: true,
  } satisfies Keys<ModelErrorStats>,

  MetricsBlockOut: {
    count: true,
    mae: true,
    medae: true,
    rmse: true,
    coverage: true,
    mean_width: true,
    r2: true,
    reliability: true,
    hot: true,
    zero_count: true,
    zero_hit_rate: true,
    hot_hit_rate: true,
  } satisfies Keys<ModelMetricsBlock>,

  LiveReadingValuesOut: {
    outdoor_temp: true,
    outdoor_humidity: true,
    workshop_temp_avg: true,
    workshop_humidity_avg: true,
    ac_temp_setpoint: true,
    ac_humidity_setpoint: true,
    fresh_air_temp: true,
    fresh_air_humidity: true,
    supply_air_temp: true,
    supply_air_humidity: true,
    return_air_temp: true,
    return_air_humidity: true,
    mixed_air_temp: true,
    mixed_air_humidity: true,
    chilled_water_supply_temp: true,
    chilled_water_supply_pressure: true,
    heat_steam_temp: true,
    heat_steam_pressure: true,
    humidify_steam_temp: true,
    humidify_steam_pressure: true,
    fan_frequency: true,
  } satisfies Keys<AcUnitReadingValues>,

  LiveUnitReadingOut: {
    raw_sampled_at: true,
    raw_values: true,
    serial: true,
    sampled_at: true,
    is_running: true,
    readings: true,
  } satisfies Keys<AcUnitLiveReading>,

  LiveReadingsOut: {
    prediction_at: true,
    idle_minutes: true,
    as_of: true,
    lookback_minutes: true,
    units: true,
  } satisfies Keys<RoomLiveReadings>,

  ModelMetricsOut: {
    overall: true,
    by_set: true,
  } satisfies Keys<ModelMetrics>,

  ModelPredictionOut: {
    started_at: true,
    running_set: true,
    actual_minutes: true,
    p10: true,
    p50: true,
    p90: true,
    fold: true,
  } satisfies Keys<ModelPrediction>,

  PredictOut: {
    p10: true,
    p50: true,
    p90: true,
    interval_width_minutes: true,
    instant_probability: true,
    reliability: true,
    is_in_serving_sets: true,
    is_dedicated: true,
    selection_model_id: true,
    trained_at: true,
    effective_at: true,
    compliance: true,
    timezone: true,
    workflow_model_version_id: true,
  } satisfies Keys<ModelPredictResult>,

  RecommendEntryOut: {
    is_in_serving_sets: true,
    running_set: true,
    set_key: true,
    p10: true,
    p50: true,
    p90: true,
    interval_width_minutes: true,
    instant_probability: true,
    reliability: true,
    is_dedicated: true,
    is_recommended: true,
    workflow_model_version_id: true,
  } satisfies Keys<ModelRecommendEntry>,

  RecommendOut: {
    items: true,
    selection_model_id: true,
    trained_at: true,
    effective_at: true,
    compliance: true,
    timezone: true,
  } satisfies Keys<ModelRecommendResult>,

  Page_ModelPredictionOut_: {
    items: true,
    page: true,
    size: true,
    total: true,
  } satisfies Keys<Page<ModelPrediction>>,

  ShutdownLossPredictIn: {
    at: true,
    lookback_days: true,
    readings: true,
    running_set: true,
  } satisfies Keys<AcShutdownLossInput>,
  ShutdownLossPredictOut: {
    is_trend_unavailable: true,
    predicted_loss_at: true,
    predicted_loss_minutes: true,
    sample_count: true,
    shutdown_at: true,
    status: true,
    workflow_model_version_id: true,
  } satisfies Keys<AcShutdownLoss>,

  PublicationOut: {
    model_id: true,
    opcua_instance_id: true,
    recommendation_node_id: true,
    recommendation_identifier: true,
    shutdown_loss_node_id: true,
    shutdown_loss_identifier: true,
    is_enabled: true,
    is_fully_bound: true,
    unbound_set_keys: true,
    set_bindings: true,
    last_published_at: true,
    last_status: true,
    last_error: true,
  } satisfies Keys<AcModelPublication>,

  SetBindingOut: {
    set_key: true,
    node_id: true,
    identifier: true,
    is_serving: true,
  } satisfies Keys<AcModelSetBinding>,

  PublicationPutIn: {
    opcua_instance_id: true,
    recommendation_node_id: true,
    shutdown_loss_node_id: true,
    set_bindings: true,
    is_enabled: true,
  } satisfies Keys<AcModelPublicationInput>,

  PublishOut: {
    model_id: true,
    status: true,
    published_at: true,
    written_count: true,
    items: true,
    error: true,
  } satisfies Keys<ModelPublishResult>,

  PublishItemOut: {
    kind: true,
    set_key: true,
    identifier: true,
    value: true,
    is_written: true,
    error: true,
  } satisfies Keys<ModelPublishItem>,
}

/** 验证空调领域前端类型与平台 OpenAPI 契约字段一致。 */
describe('@dt/contracts 与 platform openapi.json 的字段一致', () => {
  /** 验证单个契约模型的字段键集完全匹配。 */
  it.each(Object.keys(SHAPES))('%s', (schemaName) => {
    const schema = schemas[schemaName]
    expect(schema, `openapi.json 里没有 ${schemaName}`).toBeDefined()
    const actual = Object.keys(schema?.properties ?? {}).sort()
    const declared = Object.keys(SHAPES[schemaName] ?? {}).sort()
    expect(actual).toEqual(declared)
  })

  /** 验证空调输出结构包含所属房间与车间信息。 */
  it('空调的所属位置逐级展开，列表页不必再为每台空调回查一次', () => {
    const keys = Object.keys(schemas.AcUnitOut?.properties ?? {})
    expect(keys).toContain('room')
    expect(keys).toContain('workshop')
  })

  /** 验证空调时间字段均声明为日期时间格式。 */
  it('时刻字段声明成 date-time，前端由此保住时间语义', () => {
    const properties = detailed().AcUnitOut?.properties ?? {}
    expect(properties.created_at?.format).toBe('date-time')
    expect(properties.updated_at?.format).toBe('date-time')
  })

  /** 验证数据绑定时间字段均声明为日期时间格式。 */
  it('绑定的两个时刻同样是 date-time', () => {
    const properties = detailed().AcDataBindingOut?.properties ?? {}
    expect(properties.created_at?.format).toBe('date-time')
    expect(properties.updated_at?.format).toBe('date-time')
  })

  /** 验证首次失标状态与发布点位用途枚举与契约一致。 */
  it('首次失标状态及发布点位用途与接口一致', () => {
    const states = {
      predicted: true,
      workflow_unavailable: true,
      insufficient_samples: true,
      no_compliance: true,
      incomplete_sources: true,
      missing_readings: true,
    } satisfies Record<AcShutdownLoss['status'], true>
    const kinds = {
      recommendation: true,
      startup_duration: true,
      shutdown_loss: true,
    } satisfies Record<NonNullable<ModelPublishItem['kind']>, true>
    expect(
      schemas['ShutdownLossPredictOut']?.properties?.['status'],
    ).toMatchObject({ enum: Object.keys(states) })
    expect(schemas['PublishItemOut']?.properties?.['kind']).toMatchObject({
      enum: Object.keys(kinds),
    })
  })

  /** 验证空调工作流用途枚举与契约一致。 */
  it('空调工作流用途与接口枚举逐项一致', () => {
    const kinds = {
      hvac_startup: true,
      hvac_shutdown: true,
      hvac_shutdown_loss: true,
    } satisfies Record<AcWorkflowBinding['kind'], true>
    expect([...(schemas['WorkflowKind']?.enum ?? [])].sort()).toEqual(
      Object.keys(kinds).sort(),
    )
  })

  /** 验证模型创建预测用途枚举及默认值与契约一致。 */
  it('新建房间模型可选择的预测用途与创建契约一致', () => {
    expect([...(schemas['PredictionMode']?.enum ?? [])].sort()).toEqual(
      PREDICTION_MODES.map(({ value }) => value).sort(),
    )
    expect(
      schemas['AcModelCreateIn']?.properties?.['prediction_mode'],
    ).toMatchObject({
      $ref: '#/components/schemas/PredictionMode',
      default: 'startup',
    })
  })

  /** 验证工作流运行组合字段为有界字符串数组。 */
  it('空调工作流的精确组合为有界数组', () => {
    expect(schemas['WorkflowRunningSet']).toMatchObject({
      type: 'array',
      minItems: 2,
      maxItems: 32,
      items: { type: 'string' },
    })
  })
})

/** 验证可空数值与状态字段在契约中显式允许 null。 */
describe('缺席不是零', () => {
  /** 验证决定系数指标为必填且允许为 null。 */
  it('R² 可以是 null——老评估没算过，或热行没有离散度，都不是 0', () => {
    const property = detailed().ErrorStatsOut?.properties?.r2
    expect(property?.anyOf?.map((item) => item.type)).toEqual([
      'number',
      'null',
    ])
    expect(detailed().ErrorStatsOut?.required ?? []).toContain('r2')
  })

  /** 验证实时原始读数各字段均允许为 null。 */
  it('实时原始读数全部可空，null = 窗内没读到', () => {
    const properties = detailed().LiveReadingValuesOut?.properties ?? {}
    const entries = Object.entries(properties)
    expect(entries).toHaveLength(21)
    for (const [key, property] of entries) {
      expect(
        property?.anyOf?.map((item) => item.type),
        key,
      ).toEqual(['number', 'null'])
    }
  })

  /** 验证运行状态字段支持三态取值。 */
  it('is_running 是三态：null 不等于停机', () => {
    const property = detailed().LiveUnitReadingOut?.properties?.is_running
    expect(property?.anyOf?.map((item) => item.type)).toEqual([
      'boolean',
      'null',
    ])
  })
})

/** 验证达标范围上下限采用精确字符串表示。 */
describe('达标范围的上下限是精确小数', () => {
  /** 验证上下限字段在契约中声明为可空字符串。 */
  it.each(['lower_limit', 'upper_limit'])(
    '%s 后端按 string 传，不是 JSON number',
    (field) => {
      const property = detailed().MetricLimitOut?.properties?.[field]
      expect(property?.anyOf?.map((item) => item.type)).toEqual([
        'string',
        'null',
      ])
    },
  )

  /** 验证前端达标范围上下限类型为可空字符串。 */
  it('前端类型也是 string | null——写成 number 会把 20.15 读成 20.149999999999999', () => {
    const limit: AcMetricLimit = {
      metric: 'workshop_temp_avg',
      lower_limit: '20.15',
      upper_limit: null,
    }
    expect(typeof limit.lower_limit).toBe('string')
    expect(limit.upper_limit).toBeNull()
  })
})

/** 验证空调相关写接口入参结构与约束。 */
describe('入参形状', () => {
  /** 验证数据绑定请求体仅包含源对象字段。 */
  it('设绑定只送对象名，数据集在路径上', () => {
    const keys = Object.keys(schemas.AcDataBindingPutIn?.properties ?? {})
    expect(keys).toEqual(['source_object'])
  })

  /** 验证达标范围写入请求体仅包含条目列表字段。 */
  it('写达标范围是覆盖式的整包，只有 items 一个键', () => {
    const keys = Object.keys(schemas.MetricLimitsPutIn?.properties ?? {})
    expect(keys).toEqual(['items'])
  })

  /** 验证达标范围条数上限与前端常量一致。 */
  it('条数上限与后端同值', () => {
    const items = detailed().MetricLimitsPutIn?.properties?.items
    expect(items?.maxItems).toBe(AC_METRIC_LIMITS_MAX)
  })
})

/** 验证采样行字段与指标目录保持一一对应。 */
describe('表格一行与指标目录逐一对应', () => {
  /** 验证采样行字段集合等于时刻字段加全部指标键。 */
  it('RawSampleOut 的字段就是「时刻 + 目录里的每一个指标」，不多不少', () => {
    const source = readFileSync(CATALOG_PATH, 'utf8')
    const catalogKeys = [...source.matchAll(/^\s+key="([a-z0-9_]+)",$/gm)].map(
      (match) => match[1],
    )
    const shape = Object.keys(schemas.RawSampleOut?.properties ?? {})
    expect(catalogKeys).not.toHaveLength(0)
    expect([...shape].sort()).toEqual([...catalogKeys, 'ts'].sort())
  })

  /** 验证采样行中全部测点字段均声明为可空数值。 */
  it('每个测点都是 number | null——null 是断档，不许折成 0', () => {
    const properties = detailed().RawSampleOut?.properties ?? {}
    const readings = Object.entries(properties).filter(([key]) => key !== 'ts')
    expect(readings).not.toHaveLength(0)
    for (const [key, property] of readings) {
      expect(
        property?.anyOf?.map((item) => item.type),
        key,
      ).toEqual(['number', 'null'])
    }
  })
})

/** 验证指标分组集合与后端目录常量一致。 */
describe('指标分组的闭集与后端目录一致', () => {
  /** 验证前端指标分组常量与后端分组声明完全一致。 */
  it('AC_METRIC_GROUPS 与 datasets.py 的 GROUP_* 常量逐项对上', () => {
    const source = readFileSync(CATALOG_PATH, 'utf8')
    const declared = [
      ...source.matchAll(/^GROUP_[A-Z_]+ = "([a-z_]+)"$/gm),
    ].map((match) => match[1])
    expect(declared).not.toHaveLength(0)
    expect([...declared].sort()).toEqual([...AC_METRIC_GROUPS].sort())
  })
})

/** 验证开机事件结局与批次状态集合及接口约束。 */
describe('开机事件的可读闭集与后端常量一致', () => {
  const STARTUP_SOURCE = join(
    process.cwd(),
    '..',
    'server',
    'services',
    'platform-server',
    'src',
    'platform_server',
    'apps',
    'hvac',
    'startups.py',
  )

  /** 验证结局与批次状态常量集合与前端联合类型一致。 */
  it.each([
    ['OUTCOME', STARTUP_OUTCOMES],
    ['BATCH_STATUS', STARTUP_BATCH_STATUSES],
    ['PREDICTION_SOURCE', STARTUP_PREDICTION_SOURCES],
    ['BACKFILL_STATUS', STARTUP_BACKFILL_STATUSES],
  ])('%s_* 与前端的联合类型逐项对上', (prefix, declared) => {
    const source = readFileSync(STARTUP_SOURCE, 'utf8')
    const acceptedPrefix =
      prefix === 'OUTCOME' ? '(?:OUTCOME|READ_ONLY_OUTCOME)' : prefix
    const found = [
      ...source.matchAll(
        new RegExp(`^${acceptedPrefix}_[A-Z_]+ = "([a-z_]+)"$`, 'gm'),
      ),
    ].map((match) => match[1])
    expect(found).not.toHaveLength(0)
    expect([...found].sort()).toEqual([...declared].sort())
  })

  /** 验证排除原因最大长度与前端常量一致。 */
  it('排除原因的长度上限与后端同值', () => {
    const property = detailed().StartupExclusionIn?.properties?.reason
    expect(property?.maxLength).toBe(STARTUP_EXCLUSION_REASON_MAX)
  })

  /** 验证达标时长字段声明为可空整数。 */
  it('达标时长可以为 null，也可以是 0——0 是「一起来就达标」，不是没有值', () => {
    const property = detailed().StartupEpisodeOut?.properties?.duration_minutes
    expect(property?.anyOf?.map((item) => item.type)).toEqual([
      'integer',
      'null',
    ])
  })

  /** 验证重算区间起止字段均可省略或传入 null。 */
  it('抽取区间两端都可省——空请求体就是全部可用历史', () => {
    const shape = detailed().StartupRebuildIn
    expect(shape?.required ?? []).toEqual([])
    for (const key of ['window_start', 'window_end']) {
      expect(
        shape?.properties?.[key]?.anyOf?.map((item) => item.type),
        key,
      ).toContain('null')
    }
  })

  /** 验证触发重算接口返回异步入队状态码。 */
  it('触发重算只入队：202 而不是 200', () => {
    const responses = Object.keys(rebuildResponses() ?? {})
    expect(responses).toContain('202')
    expect(responses).not.toContain('200')
  })

  it('预测来源与补全任务状态的 OpenAPI 枚举与前端联合类型一致', () => {
    expect([...(schemas['PredictionSource']?.enum ?? [])].sort()).toEqual(
      [...STARTUP_PREDICTION_SOURCES].sort(),
    )
    expect([...(schemas['BackfillStatus']?.enum ?? [])].sort()).toEqual(
      [...STARTUP_BACKFILL_STATUSES].sort(),
    )
  })
})

describe('关机事件的可读闭集与后端常量一致', () => {
  const SHUTDOWN_SOURCE = join(
    process.cwd(),
    '..',
    'server',
    'services',
    'platform-server',
    'src',
    'platform_server',
    'apps',
    'hvac',
    'shutdowns.py',
  )

  it('SHUTDOWN_OUTCOME_* 与前端的联合类型逐项对上', () => {
    const source = readFileSync(SHUTDOWN_SOURCE, 'utf8')
    const found = [
      ...source.matchAll(/^SHUTDOWN_OUTCOME_[A-Z_]+ = "([a-z_]+)"$/gm),
    ].map((match) => match[1])
    expect(found).not.toHaveLength(0)
    expect([...found].sort()).toEqual([...SHUTDOWN_OUTCOMES].sort())
  })

  it('失标时长与保持时长可以为 null 或 0——0 是停机即失标，不是缺值', () => {
    for (const field of ['loss_minutes', 'hold_minutes']) {
      const property = detailed().ShutdownEpisodeOut?.properties?.[field]
      expect(
        property?.anyOf?.map((item) => item.type),
        field,
      ).toEqual(['integer', 'null'])
    }
  })

  it('触发关机重算与关机预测补全只入队：202 而不是 200', () => {
    for (const path of [
      '/api/v1/platform/rooms/{room_id}/shutdown-batches:rebuild',
      '/api/v1/platform/rooms/{room_id}/shutdown-predictions:backfill',
    ]) {
      const responses = Object.keys(rebuildResponses(path) ?? {})
      expect(responses, path).toContain('202')
      expect(responses, path).not.toContain('200')
    }
  })
})
