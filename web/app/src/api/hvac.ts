/** @fileoverview 空调台账、空间配置、采集绑定、开机事件及达标时长模型的接口封装。 */

import type {
  AcCompliancePolicy,
  AcCompliancePolicyInput,
  AcDataBinding,
  AcModel,
  AcModelCreateInput,
  AcModelPublication,
  AcModelPublicationInput,
  AcShutdownLoss,
  AcShutdownLossInput,
  AcTrainingSchedule,
  AcTrainingScheduleInput,
  AcWorkflowBinding,
  AcWorkflowBindingsInput,
  AcWorkflowCandidate,
  ModelPublishResult,
  ModelPrediction,
  ModelRecommendInput,
  ModelRecommendResult,
  AcDataset,
  AcItemList,
  AcSourceObject,
  AcUnit,
  AcUnitFilters,
  AcUnitRelocateResult,
  CursorPage,
  Page,
  RawSample,
  RawSeries,
  Room,
  RoomLiveReadings,
  ShutdownEpisode,
  ShutdownPredictionSummary,
  StartupBatches,
  StartupEpisode,
  StartupExclusion,
  StartupPredictionBackfill,
  StartupPredictionBackfillInput,
  StartupPredictionBackfills,
  StartupPredictionSource,
  StartupPredictionSummary,
  StartupRebuildResult,
  Workshop,
} from '@dt/contracts'

import { PLATFORM_BASE_URL } from '@/config/app'

import { request, requestData, type RequestOptions } from './client'
import { newIdempotencyKey } from './idempotency'

/** 列表分页与排序查询参数。 */
export type PageQuery = {
  page?: number | undefined
  size?: number | undefined
  sort?: string | undefined
}

/**
 * 为请求选项附加平台服务 API 前缀。
 * @param options 原始请求选项
 */
function onPlatform(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: PLATFORM_BASE_URL }
}

/**
 * 分页查询车间列表。
 * @param query 关键词与分页参数
 */
export async function listWorkshops(
  query: PageQuery & { q?: string | undefined } = {},
): Promise<Page<Workshop>> {
  return await requestData<Page<Workshop>>('/workshops', onPlatform({ query }))
}

/**
 * 创建新车间。
 * @param name 车间名称
 */
export async function createWorkshop(name: string): Promise<Workshop> {
  return await requestData<Workshop>(
    '/workshops',
    onPlatform({ method: 'POST', body: { name } }),
  )
}

/**
 * 更新指定车间名称。
 * @param workshopId 车间 ID
 * @param name 新的车间名称
 */
export async function updateWorkshop(
  workshopId: string,
  name: string,
): Promise<Workshop> {
  return await requestData<Workshop>(
    `/workshops/${workshopId}`,
    onPlatform({ method: 'PATCH', body: { name } }),
  )
}

/**
 * 删除指定车间。
 * @param workshopId 车间 ID
 */
export async function deleteWorkshop(workshopId: string): Promise<void> {
  await request<null>(
    `/workshops/${workshopId}`,
    onPlatform({ method: 'DELETE' }),
  )
}

/**
 * 分页查询房间列表。
 * @param query 车间筛选、关键词与分页参数
 * @param signal 请求取消信号
 */
export async function listRooms(
  query: PageQuery & {
    workshop_id?: string | undefined
    q?: string | undefined
  } = {},
  signal?: AbortSignal,
): Promise<Page<Room>> {
  return await requestData<Page<Room>>('/rooms', onPlatform({ query, signal }))
}

/** 创建房间的请求载荷。 */
export interface RoomInput {
  workshop_id: string
  name: string
}

/**
 * 创建新房间。
 * @param input 房间所属车间与名称
 */
export async function createRoom(input: RoomInput): Promise<Room> {
  return await requestData<Room>(
    '/rooms',
    onPlatform({ method: 'POST', body: input }),
  )
}

/**
 * 更新指定房间的名称或所属车间。
 * @param roomId 房间 ID
 * @param input 待更新的房间字段
 */
export async function updateRoom(
  roomId: string,
  input: { name?: string | undefined; workshop_id?: string | undefined },
): Promise<Room> {
  return await requestData<Room>(
    `/rooms/${roomId}`,
    onPlatform({ method: 'PATCH', body: input }),
  )
}

/**
 * 删除指定房间。
 * @param roomId 房间 ID
 */
export async function deleteRoom(roomId: string): Promise<void> {
  await request<null>(`/rooms/${roomId}`, onPlatform({ method: 'DELETE' }))
}

/**
 * 分页查询空调台账列表。
 * @param query 筛选条件与分页参数
 * @param signal 请求取消信号
 */
export async function listAcUnits(
  query: AcUnitFilters & PageQuery = {},
  signal?: AbortSignal,
): Promise<Page<AcUnit>> {
  return await requestData<Page<AcUnit>>(
    '/ac-units',
    onPlatform({ query, signal }),
  )
}

/**
 * 按台账 ID 获取单台空调详情。
 * @param id 空调 ID
 * @param signal 请求取消信号
 */
export async function getAcUnit(
  id: string,
  signal?: AbortSignal,
): Promise<AcUnit> {
  return requestData<AcUnit>(
    `/ac-units/${encodeURIComponent(id)}`,
    onPlatform({ signal }),
  )
}

/** 创建空调台账的请求载荷。 */
export interface AcUnitInput {
  serial: string
  name: string
  room_id: string
}

/**
 * 创建新空调台账记录。
 * @param input 空调序号、名称与所属房间
 */
export async function createAcUnit(input: AcUnitInput): Promise<AcUnit> {
  return await requestData<AcUnit>(
    '/ac-units',
    onPlatform({ method: 'POST', body: input }),
  )
}

/**
 * 更新指定空调台账记录。
 * @param acUnitId 空调 ID
 * @param input 待更新的空调字段
 */
export async function updateAcUnit(
  acUnitId: string,
  input: Partial<AcUnitInput>,
): Promise<AcUnit> {
  return await requestData<AcUnit>(
    `/ac-units/${acUnitId}`,
    onPlatform({ method: 'PATCH', body: input }),
  )
}

/**
 * 删除指定空调台账记录。
 * @param acUnitId 空调 ID
 */
export async function deleteAcUnit(acUnitId: string): Promise<void> {
  await request<null>(`/ac-units/${acUnitId}`, onPlatform({ method: 'DELETE' }))
}

/**
 * 将多台空调批量迁移至目标房间。
 * @param acUnitIds 待迁移的空调 ID 列表
 * @param roomId 目标房间 ID
 */
export async function relocateAcUnits(
  acUnitIds: string[],
  roomId: string,
): Promise<AcUnitRelocateResult> {
  return await requestData<AcUnitRelocateResult>(
    '/ac-units:relocate',
    onPlatform({
      method: 'POST',
      body: { ac_unit_ids: acUnitIds, room_id: roomId },
    }),
  )
}

/** 获取全部空调数据集及指标目录。 */
export async function listAcDatasets(): Promise<AcDataset[]> {
  const data = await requestData<AcItemList<AcDataset>>(
    '/ac-datasets',
    onPlatform(),
  )
  return data.items
}

/**
 * 查询指定数据集可绑定的外部数据源对象。
 * @param dataset 数据集键名
 */
export async function listAcSourceObjects(
  dataset: string,
): Promise<AcSourceObject[]> {
  const data = await requestData<AcItemList<AcSourceObject>>(
    `/ac-datasets/${dataset}/source-objects`,
    onPlatform(),
  )
  return data.items
}

/** 查询区间，采用 UTC RFC3339 半开范围。 */
export type RawRange = {
  from: string
  to: string
}

/**
 * 按游标分页查询原始采样记录。
 * @param acUnitId 空调 ID
 * @param query 时间区间、单页条数与游标
 */
export async function listRawSamples(
  acUnitId: string,
  query: RawRange & { limit?: number | undefined; after?: string | undefined },
): Promise<CursorPage<RawSample>> {
  return await requestData<CursorPage<RawSample>>(
    `/ac-units/${acUnitId}/raw-samples`,
    onPlatform({ query }),
  )
}

/**
 * 查询按点数上限聚合的原始指标时序。
 * @param acUnitId 空调 ID
 * @param query 时间区间、指标列表与最大点数
 */
export async function getRawSeries(
  acUnitId: string,
  query: RawRange & {
    metrics: readonly string[]
    max_points?: number | undefined
  },
): Promise<RawSeries> {
  return await requestData<RawSeries>(
    `/ac-units/${acUnitId}/raw-series`,
    onPlatform({ query: { ...query, metrics: query.metrics.join(',') } }),
  )
}

/**
 * 查询房间内各空调机组的最新实时读数。
 * @param roomId 房间 ID
 */
export async function getRoomLiveReadings(
  roomId: string,
): Promise<RoomLiveReadings> {
  return await requestData<RoomLiveReadings>(
    `/rooms/${roomId}/live-readings`,
    onPlatform(),
  )
}

/**
 * 查询指定空调的全部数据源绑定。
 * @param acUnitId 空调 ID
 */
export async function listAcDataBindings(
  acUnitId: string,
): Promise<AcDataBinding[]> {
  const data = await requestData<AcItemList<AcDataBinding>>(
    `/ac-units/${acUnitId}/data-bindings`,
    onPlatform(),
  )
  return data.items
}

/**
 * 设置或替换空调在指定数据集下的源对象绑定。
 * @param acUnitId 空调 ID
 * @param dataset 数据集键名
 * @param sourceObject 外部数据源对象名
 */
export async function putAcDataBinding(
  acUnitId: string,
  dataset: string,
  sourceObject: string,
): Promise<AcDataBinding> {
  return await requestData<AcDataBinding>(
    `/ac-units/${acUnitId}/data-bindings/${dataset}`,
    onPlatform({ method: 'PUT', body: { source_object: sourceObject } }),
  )
}

/**
 * 删除空调在指定数据集下的源对象绑定。
 * @param acUnitId 空调 ID
 * @param dataset 数据集键名
 */
export async function deleteAcDataBinding(
  acUnitId: string,
  dataset: string,
): Promise<void> {
  await request<null>(
    `/ac-units/${acUnitId}/data-bindings/${dataset}`,
    onPlatform({ method: 'DELETE' }),
  )
}

/** 开机事件游标分页筛选条件。 */
export type StartupEpisodeFilters = {
  outcome?: string | undefined
  /** 逗号分隔的空调序号。 */
  running_set?: string | undefined
  prediction_source?: StartupPredictionSource | undefined
  model_version_id?: string | undefined
  started_at__gte?: string | undefined
  started_at__lt?: string | undefined
  include_excluded?: boolean | undefined
  has_prediction?: boolean | undefined
  limit?: number | undefined
  after?: string | undefined
}

export type StartupPredictionSummaryFilters = {
  running_set?: string | undefined
  prediction_source?: StartupPredictionSource | undefined
  model_version_id?: string | undefined
  started_at__gte?: string | undefined
  started_at__lt?: string | undefined
}

/**
 * 按游标分页查询房间开机事件列表。
 * @param roomId 房间 ID
 * @param query 筛选条件与分页游标
 */
export async function listStartupEpisodes(
  roomId: string,
  query: StartupEpisodeFilters = {},
  signal?: AbortSignal,
): Promise<CursorPage<StartupEpisode>> {
  return await requestData<CursorPage<StartupEpisode>>(
    `/rooms/${roomId}/startup-episodes`,
    onPlatform({ query, signal }),
  )
}

/** 房间历史/线上开机预测对比汇总与图表点位。 */
export async function getStartupPredictionSummary(
  roomId: string,
  query: StartupPredictionSummaryFilters = {},
  signal?: AbortSignal,
): Promise<StartupPredictionSummary> {
  return await requestData<StartupPredictionSummary>(
    `/rooms/${roomId}/startup-prediction-summary`,
    onPlatform({ query, signal }),
  )
}

/** 房间最近的历史开机预测补全任务列表。 */
export async function listStartupPredictionBackfills(
  roomId: string,
  limit = 10,
  signal?: AbortSignal,
): Promise<StartupPredictionBackfill[]> {
  const data = await requestData<StartupPredictionBackfills>(
    `/rooms/${roomId}/startup-prediction-backfills`,
    onPlatform({ query: { limit }, signal }),
  )
  return data.items
}

/**
 * 触发房间历史开机预测补全（202 异步入队）。
 * ⚠ 绝不覆盖已有 `recorded` 记录；`should_recompute_backfilled` 仅重算 `backfilled`。
 */
export async function backfillStartupPredictions(
  roomId: string,
  input: StartupPredictionBackfillInput = {},
  key: string = newIdempotencyKey(),
): Promise<StartupPredictionBackfill> {
  return await requestData<StartupPredictionBackfill>(
    `/rooms/${roomId}/startup-predictions:backfill`,
    onPlatform({
      method: 'POST',
      body: {
        should_recompute_backfilled: Boolean(input.should_recompute_backfilled),
      },
      headers: { 'Idempotency-Key': key },
    }),
  )
}

/**
 * 查询房间的开机事件批次、覆盖度及指纹信息。
 * @param roomId 房间 ID
 * @param options 是否包含外部数据范围及取消信号
 */
export async function getStartupBatches(
  roomId: string,
  options: { includeSourceRange?: boolean; signal?: AbortSignal } = {},
): Promise<StartupBatches> {
  return await requestData<StartupBatches>(
    `/rooms/${roomId}/startup-batches`,
    onPlatform({
      query: { include_source_range: options.includeSourceRange },
      signal: options.signal,
    }),
  )
}

/**
 * 触发房间开机事件重算任务。
 * @param roomId 房间 ID
 * @param window 重算时间窗，缺省覆盖全部可用历史
 */
export async function rebuildStartupBatches(
  roomId: string,
  window: {
    window_start?: string | undefined
    window_end?: string | undefined
  } = {},
): Promise<StartupRebuildResult> {
  return await requestData<StartupRebuildResult>(
    `/rooms/${roomId}/startup-batches:rebuild`,
    onPlatform({ method: 'POST', body: window }),
  )
}

/**
 * 构造指定开机事件排除记录的接口路径。
 * @param roomId 房间 ID
 * @param startedAt 事件起始时刻
 */
function exclusionPath(roomId: string, startedAt: string): string {
  return `/rooms/${roomId}/startup-exclusions/${encodeURIComponent(startedAt)}`
}

/**
 * 将指定开机事件标记为排除状态。
 * @param roomId 房间 ID
 * @param startedAt 事件起始时刻
 * @param reason 排除原因说明
 */
export async function putStartupExclusion(
  roomId: string,
  startedAt: string,
  reason: string,
): Promise<StartupExclusion> {
  return await requestData<StartupExclusion>(
    exclusionPath(roomId, startedAt),
    onPlatform({ method: 'PUT', body: { reason } }),
  )
}

/**
 * 取消指定开机事件的排除标记。
 * @param roomId 房间 ID
 * @param startedAt 事件起始时刻
 */
export async function deleteStartupExclusion(
  roomId: string,
  startedAt: string,
): Promise<void> {
  await request<null>(
    exclusionPath(roomId, startedAt),
    onPlatform({ method: 'DELETE' }),
  )
}

/* 关机事件 */

/** 一页关机事件。游标分页，被人工排除的事件照样置灰保留。 */
export async function listShutdownEpisodes(
  roomId: string,
  query: StartupEpisodeFilters = {},
  signal?: AbortSignal,
): Promise<CursorPage<ShutdownEpisode>> {
  return await requestData<CursorPage<ShutdownEpisode>>(
    `/rooms/${roomId}/shutdown-episodes`,
    onPlatform({ query, signal }),
  )
}

/** 房间历史/线上关机预测对比汇总与图表点位。 */
export async function getShutdownPredictionSummary(
  roomId: string,
  query: StartupPredictionSummaryFilters = {},
  signal?: AbortSignal,
): Promise<ShutdownPredictionSummary> {
  return await requestData<ShutdownPredictionSummary>(
    `/rooms/${roomId}/shutdown-prediction-summary`,
    onPlatform({ query, signal }),
  )
}

/** 房间最近的历史关机预测补全任务列表。 */
export async function listShutdownPredictionBackfills(
  roomId: string,
  limit = 10,
  signal?: AbortSignal,
): Promise<StartupPredictionBackfill[]> {
  const data = await requestData<StartupPredictionBackfills>(
    `/rooms/${roomId}/shutdown-prediction-backfills`,
    onPlatform({ query: { limit }, signal }),
  )
  return data.items
}

/** 触发房间历史关机预测补全（202 异步入队）。 */
export async function backfillShutdownPredictions(
  roomId: string,
  input: StartupPredictionBackfillInput = {},
  key: string = newIdempotencyKey(),
): Promise<StartupPredictionBackfill> {
  return await requestData<StartupPredictionBackfill>(
    `/rooms/${roomId}/shutdown-predictions:backfill`,
    onPlatform({
      method: 'POST',
      body: {
        should_recompute_backfilled: Boolean(input.should_recompute_backfilled),
      },
      headers: { 'Idempotency-Key': key },
    }),
  )
}

/** 关机批次列表、当前批次、组合覆盖度与指纹。 */
export async function getShutdownBatches(
  roomId: string,
  options: { includeSourceRange?: boolean; signal?: AbortSignal } = {},
): Promise<StartupBatches> {
  return await requestData<StartupBatches>(
    `/rooms/${roomId}/shutdown-batches`,
    onPlatform({
      query: { include_source_range: options.includeSourceRange },
      signal: options.signal,
    }),
  )
}

/** 触发一次关机事件全量重算（202 入队）。 */
export async function rebuildShutdownBatches(
  roomId: string,
  window: {
    window_start?: string | undefined
    window_end?: string | undefined
  } = {},
): Promise<StartupRebuildResult> {
  return await requestData<StartupRebuildResult>(
    `/rooms/${roomId}/shutdown-batches:rebuild`,
    onPlatform({ method: 'POST', body: window }),
  )
}

function shutdownExclusionPath(roomId: string, startedAt: string): string {
  return `/rooms/${roomId}/shutdown-exclusions/${encodeURIComponent(startedAt)}`
}

/** 把某次关机事件标记为不可用于训练。 */
export async function putShutdownExclusion(
  roomId: string,
  startedAt: string,
  reason: string,
): Promise<StartupExclusion> {
  return await requestData<StartupExclusion>(
    shutdownExclusionPath(roomId, startedAt),
    onPlatform({ method: 'PUT', body: { reason } }),
  )
}

/** 幂等取消关机人工排除（204）。 */
export async function deleteShutdownExclusion(
  roomId: string,
  startedAt: string,
): Promise<void> {
  await request<null>(
    shutdownExclusionPath(roomId, startedAt),
    onPlatform({ method: 'DELETE' }),
  )
}

/* 达标时长模型 —— docs/AC_MODEL_DESIGN.md */

/**
 * 将模型切换为指定已训练版本。
 * @param id 模型 ID
 * @param versionId 目标版本 ID
 * @param key 请求幂等键
 */
export function adoptAcVersion(
  id: string,
  versionId: string,
  key: string,
): Promise<AcModel> {
  return requestData<AcModel>(
    `/ac-models/${id}:adopt-version`,
    onPlatform({
      method: 'POST',
      body: { version_id: versionId },
      headers: { 'Idempotency-Key': key },
    }),
  )
}

/**
 * 查询达标时长模型列表，可按房间过滤。
 * @param roomId 可选的房间 ID
 */
export async function listAcModels(roomId?: string): Promise<AcModel[]> {
  return await requestData<AcModel[]>(
    '/ac-models',
    onPlatform(roomId ? { query: { room_id: roomId } } : {}),
  )
}

export type { AcModelCreateInput } from '@dt/contracts'

/**
 * 创建房间达标时长预测模型。
 * @param input 模型配置与服务组合
 * @param key 请求幂等键
 */
export async function createAcModel(
  input: AcModelCreateInput,
  key = newIdempotencyKey(),
): Promise<AcModel> {
  return await requestData<AcModel>(
    '/ac-models',
    onPlatform({
      method: 'POST',
      body: input,
      headers: { 'Idempotency-Key': key },
    }),
  )
}

/**
 * 查询指定达标时长模型详情。
 * @param modelId 模型 ID
 */
export async function getAcModel(modelId: string): Promise<AcModel> {
  return await requestData<AcModel>(`/ac-models/${modelId}`, onPlatform())
}

/**
 * 更新参与正式推荐的空调服务组合。
 * @param modelId 模型 ID
 * @param groups 新的服务组合分组列表
 */
export function saveServingSets(
  modelId: string,
  groups: string[][],
): Promise<AcModel> {
  return requestData<AcModel>(
    `/ac-models/${modelId}`,
    onPlatform({
      method: 'PATCH',
      body: { serving_sets: groups },
    }),
  )
}

/**
 * 查询模型的定时训练配置。
 * @param modelId 模型 ID
 * @param signal 请求取消信号
 */
export function getAcTrainingSchedule(
  modelId: string,
  signal?: AbortSignal,
): Promise<AcTrainingSchedule> {
  return requestData<AcTrainingSchedule>(
    `/ac-models/${modelId}/training-schedule`,
    onPlatform(signal ? { signal } : {}),
  )
}

/**
 * 保存模型的定时训练配置。
 * @param modelId 模型 ID
 * @param body 定时训练计划配置
 */
export function saveAcTrainingSchedule(
  modelId: string,
  body: AcTrainingScheduleInput,
): Promise<AcTrainingSchedule> {
  return requestData<AcTrainingSchedule>(
    `/ac-models/${modelId}/training-schedule`,
    onPlatform({ method: 'PUT', body }),
  )
}

/**
 * 预测指定工况下的停机冷量损失。
 * @param modelId 模型 ID
 * @param body 预测输入参数
 * @param signal 请求取消信号
 */
export function predictShutdownLoss(
  modelId: string,
  body: AcShutdownLossInput,
  signal: AbortSignal,
): Promise<AcShutdownLoss> {
  return requestData<AcShutdownLoss>(
    `/ac-models/${modelId}:predict-shutdown-loss`,
    onPlatform({ method: 'POST', body, signal }),
  )
}

/**
 * 查询模型关联的工作流绑定列表。
 * @param modelId 模型 ID
 * @param signal 请求取消信号
 */
export function listAcWorkflowBindings(
  modelId: string,
  signal: AbortSignal,
): Promise<AcWorkflowBinding[]> {
  return requestData<AcWorkflowBinding[]>(
    `/ac-models/${modelId}/workflow-bindings`,
    onPlatform({ signal }),
  )
}

/**
 * 查询模型可绑定的候选工作流列表。
 * @param modelId 模型 ID
 * @param signal 请求取消信号
 */
export function listAcWorkflowCandidates(
  modelId: string,
  signal: AbortSignal,
): Promise<AcWorkflowCandidate[]> {
  return requestData<AcWorkflowCandidate[]>(
    `/ac-models/${modelId}/workflow-candidates`,
    onPlatform({ signal }),
  )
}

/**
 * 保存模型关联的工作流绑定配置。
 * @param modelId 模型 ID
 * @param body 工作流绑定列表载荷
 */
export function saveAcWorkflowBindings(
  modelId: string,
  body: AcWorkflowBindingsInput,
): Promise<AcWorkflowBinding[]> {
  return requestData<AcWorkflowBinding[]>(
    `/ac-models/${modelId}/workflow-bindings`,
    onPlatform({ method: 'PUT', body }),
  )
}

/**
 * 删除指定达标时长模型。
 * @param modelId 模型 ID
 */
export async function deleteAcModel(modelId: string): Promise<void> {
  await request<null>(`/ac-models/${modelId}`, onPlatform({ method: 'DELETE' }))
}

/**
 * 提交模型重训任务。
 * @param modelId 模型 ID
 * @param key 请求幂等键
 * @param pipelineId 可选的训练流水线 ID
 */
export async function retrainAcModel(
  modelId: string,
  key = newIdempotencyKey(),
  pipelineId?: string,
): Promise<AcModel> {
  return await requestData<AcModel>(
    `/ac-models/${modelId}:retrain`,
    onPlatform({
      method: 'POST',
      ...(pipelineId ? { body: { training_pipeline_id: pipelineId } } : {}),
      headers: { 'Idempotency-Key': key },
    }),
  )
}

/** 模型折外预测明细筛选与分页参数。 */
export type ModelPredictionFilters = {
  /** 逗号分隔的空调序号。 */
  running_set?: string | undefined
  page?: number | undefined
  size?: number | undefined
}

/**
 * 分页查询模型折外预测与实际值的对比结果。
 * @param modelId 模型 ID
 * @param query 筛选条件与分页参数
 */
export async function listModelPredictions(
  modelId: string,
  query: ModelPredictionFilters = {},
): Promise<Page<ModelPrediction>> {
  return await requestData<Page<ModelPrediction>>(
    `/ac-models/${modelId}/predictions`,
    onPlatform({ query }),
  )
}

/**
 * 使用指定模型评估并排序推荐开机策略。
 * @param modelId 模型 ID
 * @param input 工况推荐输入参数
 */
export async function recommendWithAcModel(
  modelId: string,
  input: ModelRecommendInput,
): Promise<ModelRecommendResult> {
  return await requestData<ModelRecommendResult>(
    `/ac-models/${modelId}:recommend`,
    onPlatform({ method: 'POST', body: input }),
  )
}

/**
 * 查询模型的预测结果下发配置。
 * @param modelId 模型 ID
 * @param signal 请求取消信号
 */
export async function getModelPublication(
  modelId: string,
  signal?: AbortSignal,
): Promise<AcModelPublication> {
  return await requestData<AcModelPublication>(
    `/ac-models/${modelId}/publication`,
    onPlatform(signal === undefined ? {} : { signal }),
  )
}

/**
 * 整份保存模型的预测下发绑定配置。
 * @param modelId 模型 ID
 * @param input 下发目标与点位映射配置
 */
export async function putModelPublication(
  modelId: string,
  input: AcModelPublicationInput,
): Promise<AcModelPublication> {
  return await requestData<AcModelPublication>(
    `/ac-models/${modelId}/publication`,
    onPlatform({ method: 'PUT', body: input }),
  )
}

/**
 * 删除模型的预测下发绑定配置。
 * @param modelId 模型 ID
 */
export async function deleteModelPublication(modelId: string): Promise<void> {
  await request(
    `/ac-models/${modelId}/publication`,
    onPlatform({ method: 'DELETE' }),
  )
}

/**
 * 立即触发一次模型预测结果下发。
 * @param modelId 模型 ID
 * @param key 请求幂等键
 */
export async function publishModelNow(
  modelId: string,
  key: string = newIdempotencyKey(),
): Promise<ModelPublishResult> {
  return await requestData<ModelPublishResult>(
    `/ac-models/${modelId}/publication:publish`,
    onPlatform({ method: 'POST', headers: { 'Idempotency-Key': key } }),
  )
}

/**
 * 查询指定空调的达标判定策略。
 * @param acUnitId 空调 ID
 */
export async function getAcCompliancePolicy(
  acUnitId: string,
): Promise<AcCompliancePolicy> {
  return await requestData<AcCompliancePolicy>(
    `/ac-units/${acUnitId}/compliance-policies`,
    onPlatform(),
  )
}

/**
 * 保存指定空调的达标判定策略。
 * @param acUnitId 空调 ID
 * @param body 达标判定策略配置
 */
export async function putAcCompliancePolicy(
  acUnitId: string,
  body: AcCompliancePolicyInput,
): Promise<AcCompliancePolicy> {
  return await requestData<AcCompliancePolicy>(
    `/ac-units/${acUnitId}/compliance-policies`,
    onPlatform({ method: 'PUT', body }),
  )
}
