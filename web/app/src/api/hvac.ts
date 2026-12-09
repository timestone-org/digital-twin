/**
 * @fileoverview 空调台账、空间配置与空调数据面的接口封装。
 * 组件不直接发请求，一律经这里。分页一律带 page/size，后端 size 上限 200。
 *
 * ⚠ 这一组打的是 platform-server，不是 auth-server：每个函数都要给 `baseUrl`。
 * 漏给就会打到 `/api/v1/auth/...`，边缘按前缀反代，拿回来的是一个 404 信封。
 */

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
  StartupBatches,
  StartupEpisode,
  StartupExclusion,
  StartupRebuildResult,
  Workshop,
} from '@dt/contracts'

import { PLATFORM_BASE_URL } from '@/config/app'

import { request, requestData, type RequestOptions } from './client'
import { newIdempotencyKey } from './idempotency'

export type PageQuery = {
  page?: number | undefined
  size?: number | undefined
  sort?: string | undefined
}

/** 给一次调用补上 platform 前缀。 */
function onPlatform(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: PLATFORM_BASE_URL }
}

/* 车间 */

export async function listWorkshops(
  query: PageQuery & { q?: string | undefined } = {},
): Promise<Page<Workshop>> {
  return await requestData<Page<Workshop>>('/workshops', onPlatform({ query }))
}

export async function createWorkshop(name: string): Promise<Workshop> {
  return await requestData<Workshop>(
    '/workshops',
    onPlatform({ method: 'POST', body: { name } }),
  )
}

export async function updateWorkshop(
  workshopId: string,
  name: string,
): Promise<Workshop> {
  return await requestData<Workshop>(
    `/workshops/${workshopId}`,
    onPlatform({ method: 'PATCH', body: { name } }),
  )
}

export async function deleteWorkshop(workshopId: string): Promise<void> {
  await request<null>(
    `/workshops/${workshopId}`,
    onPlatform({ method: 'DELETE' }),
  )
}

/* 房间 */

export async function listRooms(
  query: PageQuery & {
    workshop_id?: string | undefined
    q?: string | undefined
  } = {},
  signal?: AbortSignal,
): Promise<Page<Room>> {
  return await requestData<Page<Room>>('/rooms', onPlatform({ query, signal }))
}

export interface RoomInput {
  workshop_id: string
  name: string
}

export async function createRoom(input: RoomInput): Promise<Room> {
  return await requestData<Room>(
    '/rooms',
    onPlatform({ method: 'POST', body: input }),
  )
}

export async function updateRoom(
  roomId: string,
  input: { name?: string | undefined; workshop_id?: string | undefined },
): Promise<Room> {
  return await requestData<Room>(
    `/rooms/${roomId}`,
    onPlatform({ method: 'PATCH', body: input }),
  )
}

export async function deleteRoom(roomId: string): Promise<void> {
  await request<null>(`/rooms/${roomId}`, onPlatform({ method: 'DELETE' }))
}

/* 空调 */

export async function listAcUnits(
  query: AcUnitFilters & PageQuery = {},
  signal?: AbortSignal,
): Promise<Page<AcUnit>> {
  return await requestData<Page<AcUnit>>(
    '/ac-units',
    onPlatform({ query, signal }),
  )
}

/** 按台账 ID 读取配置目标，包含完整房间和车间信息。 */
export async function getAcUnit(
  id: string,
  signal?: AbortSignal,
): Promise<AcUnit> {
  return requestData<AcUnit>(
    `/ac-units/${encodeURIComponent(id)}`,
    onPlatform({ signal }),
  )
}

export interface AcUnitInput {
  serial: string
  name: string
  room_id: string
}

export async function createAcUnit(input: AcUnitInput): Promise<AcUnit> {
  return await requestData<AcUnit>(
    '/ac-units',
    onPlatform({ method: 'POST', body: input }),
  )
}

export async function updateAcUnit(
  acUnitId: string,
  input: Partial<AcUnitInput>,
): Promise<AcUnit> {
  return await requestData<AcUnit>(
    `/ac-units/${acUnitId}`,
    onPlatform({ method: 'PATCH', body: input }),
  )
}

export async function deleteAcUnit(acUnitId: string): Promise<void> {
  await request<null>(`/ac-units/${acUnitId}`, onPlatform({ method: 'DELETE' }))
}

/**
 * 把一批空调改派到同一个房间。动作端点用 `:verb`，与后端口径一致。
 * ⚠ 任一 id 不存在即整批拒绝，后端不会静默跳过。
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

/* 数据集目录 */

/** 全部数据集与它们的指标。目录随后端版本走，前端不硬编码任何指标。 */
export async function listAcDatasets(): Promise<AcDataset[]> {
  const data = await requestData<AcItemList<AcDataset>>(
    '/ac-datasets',
    onPlatform(),
  )
  return data.items
}

/**
 * 某个数据集在外部库里可绑定的对象。
 * ⚠ 后端按**列形状**过滤而不是按名字：同前缀但没有时间列的那几个视图不会出现
 * 在这里，所以这一项只能选、不能让人手打。
 * @param dataset 数据集 key，取自目录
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

/* 原始数据 */

// ⚠ 用 type 而不是 interface：interface 没有隐式索引签名，
// 传给 `request` 的 `query`（Record<...>）会被类型检查拒掉（同 AcUnitFilters）。
/** 查询区间，UTC RFC3339，半开 `[from, to)`。两端都是必填。 */
export type RawRange = {
  from: string
  to: string
}

/**
 * 一页原始采样。
 * ⚠ 游标分页而不是页码：时序集合边写边翻页时，页码会静默重复或漏行。
 * `after` 只能填上一页响应里的 `next`，不许自己拼。
 * @param acUnitId 空调 id
 * @param query 区间、单页条数与上一页给的游标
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
 * 按点数上限聚合过的时序。
 * @param acUnitId 空调 id
 * @param query 区间、要哪几个指标、以及最多要多少个桶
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
    // ⚠ metrics 是逗号分隔的**一个** query 参数，不是重复的同名参数
    onPlatform({ query: { ...query, metrics: query.metrics.join(',') } }),
  )
}

/**
 * 房间里每台机组在回看窗内的最后一行读数。
 * ⚠ 外库不可达时是 503（不是空数组）：这条接口绝不拿旧数据顶上，
 * 页面照着 503 说「读不到」，不许静默降级成一份陈旧快照。
 * @param roomId 房间 id
 */
export async function getRoomLiveReadings(
  roomId: string,
): Promise<RoomLiveReadings> {
  return await requestData<RoomLiveReadings>(
    `/rooms/${roomId}/live-readings`,
    onPlatform(),
  )
}

/* 数据源绑定 */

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
 * 设定一台空调某个数据集读哪个对象。已有绑定会被换掉。
 * @param acUnitId 空调 id
 * @param dataset 数据集 key，取自目录
 * @param sourceObject 外部库里的视图名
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

export async function deleteAcDataBinding(
  acUnitId: string,
  dataset: string,
): Promise<void> {
  // ⚠ 走 request 而不是 requestData：这条返回 204，没有 data，
  // requestData 会把它当成「服务端未返回数据」抛出来
  await request<null>(
    `/ac-units/${acUnitId}/data-bindings/${dataset}`,
    onPlatform({ method: 'DELETE' }),
  )
}

/* 开机事件 */

// ⚠ 用 type 而不是 interface：要当 `query` 传给 request（同 AcUnitFilters）
export type StartupEpisodeFilters = {
  outcome?: string | undefined
  /** 逗号分隔的空调序号，与后端一致。 */
  running_set?: string | undefined
  limit?: number | undefined
  after?: string | undefined
}

/**
 * 一页开机事件。游标分页，`after` 只填上一页的 `next`。
 * ⚠ 被人工排除的事件照样在结果里，由页面置灰保留。
 * @param roomId 房间 id
 * @param query 过滤条件与游标
 */
export async function listStartupEpisodes(
  roomId: string,
  query: StartupEpisodeFilters = {},
): Promise<CursorPage<StartupEpisode>> {
  return await requestData<CursorPage<StartupEpisode>>(
    `/rooms/${roomId}/startup-episodes`,
    onPlatform({ query }),
  )
}

/** 批次列表、当前批次、组合覆盖度与指纹。可跳过外部数据范围。 */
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
 * 触发一次重算。
 * ⚠ 只入队立刻返回（202），进度要回头轮 `getStartupBatches`——
 * 把它当同步接口等结果的话，页面会挂在那儿直到超时。
 * ⚠ 两端都可省，**空对象即全部可用历史**；省掉的那端由后端按数据源的实际范围
 * 算，前端不写死任何日期。
 * @param roomId 房间 id
 * @param window 要重算的时间窗，UTC RFC3339；缺省即全部历史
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

// ⚠ 起始时刻是路径里的一段，且带 `:` 与 `+`，必须转义后再拼
function exclusionPath(roomId: string, startedAt: string): string {
  return `/rooms/${roomId}/startup-exclusions/${encodeURIComponent(startedAt)}`
}

/**
 * 把某次开机标记为不可用于训练。
 * @param roomId 房间 id
 * @param startedAt 事件起始时刻，UTC RFC3339
 * @param reason 排除原因，长度上限 `STARTUP_EXCLUSION_REASON_MAX`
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

export async function deleteStartupExclusion(
  roomId: string,
  startedAt: string,
): Promise<void> {
  // ⚠ 走 request 而不是 requestData：这条返回 204，没有 data
  await request<null>(
    exclusionPath(roomId, startedAt),
    onPlatform({ method: 'DELETE' }),
  )
}

/* 达标时长模型 —— docs/AC_MODEL_DESIGN.md */

/** 全部模型；`roomId` 给了就按房间过滤。 */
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

export async function listAcModels(roomId?: string): Promise<AcModel[]> {
  return await requestData<AcModel[]>(
    '/ac-models',
    onPlatform(roomId ? { query: { room_id: roomId } } : {}),
  )
}

export type { AcModelCreateInput } from '@dt/contracts'

/**
 * 创建房间预测模型或采用已训练版本。
 * @param input 房间、名称与服务组合
 * @param key 同一份请求重试时复用的幂等键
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

export async function getAcModel(modelId: string): Promise<AcModel> {
  return await requestData<AcModel>(`/ac-models/${modelId}`, onPlatform())
}

/** 更新参与正式推荐的组合，并取得重算后的分组评估。 */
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

export function getAcTrainingSchedule(
  modelId: string,
  signal?: AbortSignal,
): Promise<AcTrainingSchedule> {
  return requestData<AcTrainingSchedule>(
    `/ac-models/${modelId}/training-schedule`,
    onPlatform(signal ? { signal } : {}),
  )
}

export function saveAcTrainingSchedule(
  modelId: string,
  body: AcTrainingScheduleInput,
): Promise<AcTrainingSchedule> {
  return requestData<AcTrainingSchedule>(
    `/ac-models/${modelId}/training-schedule`,
    onPlatform({ method: 'PUT', body }),
  )
}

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

export function listAcWorkflowBindings(
  modelId: string,
  signal: AbortSignal,
): Promise<AcWorkflowBinding[]> {
  return requestData<AcWorkflowBinding[]>(
    `/ac-models/${modelId}/workflow-bindings`,
    onPlatform({ signal }),
  )
}

export function listAcWorkflowCandidates(
  modelId: string,
  signal: AbortSignal,
): Promise<AcWorkflowCandidate[]> {
  return requestData<AcWorkflowCandidate[]>(
    `/ac-models/${modelId}/workflow-candidates`,
    onPlatform({ signal }),
  )
}

export function saveAcWorkflowBindings(
  modelId: string,
  body: AcWorkflowBindingsInput,
): Promise<AcWorkflowBinding[]> {
  return requestData<AcWorkflowBinding[]>(
    `/ac-models/${modelId}/workflow-bindings`,
    onPlatform({ method: 'PUT', body }),
  )
}

export async function deleteAcModel(modelId: string): Promise<void> {
  // ⚠ 走 request 而不是 requestData：这条返回 204，没有 data
  await request<null>(`/ac-models/${modelId}`, onPlatform({ method: 'DELETE' }))
}

/** 重训入队（202）。queued/training 期间再点是 409。 */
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

// ⚠ 用 type 而不是 interface：要当 `query` 传给 request（同 AcUnitFilters）
export type ModelPredictionFilters = {
  /** 逗号分隔的空调序号，与后端一致。 */
  running_set?: string | undefined
  page?: number | undefined
  size?: number | undefined
}

/** 一页折外预测与实际的对比。页码分页——折外是有界快照，总数可知。 */
export async function listModelPredictions(
  modelId: string,
  query: ModelPredictionFilters = {},
): Promise<Page<ModelPrediction>> {
  return await requestData<Page<ModelPrediction>>(
    `/ac-models/${modelId}/predictions`,
    onPlatform({ query }),
  )
}

/** 推荐开机策略：全部服务组合同台比，返回已按「更快达标」排好的清单。 */
export async function recommendWithAcModel(
  modelId: string,
  input: ModelRecommendInput,
): Promise<ModelRecommendResult> {
  return await requestData<ModelRecommendResult>(
    `/ac-models/${modelId}:recommend`,
    onPlatform({ method: 'POST', body: input }),
  )
}

/* 预测下发 —— 模型的预测写进哪些 OPC UA 点位 */

/** 这个模型往哪台实例、哪些点位下发。⚠ 没配过是 404，不是一份空配置。 */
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
 * 整份保存绑定。
 * ⚠ 不是补丁：换了实例，底下每一个 node_id 都得跟着换，逐字段改会留下
 * 「节点属于旧实例」的中间态，而它每分钟往现场写一次。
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

/** 解绑。⚠ 只删配置，不动点位上此刻的值。 */
export async function deleteModelPublication(modelId: string): Promise<void> {
  await request(
    `/ac-models/${modelId}/publication`,
    onPlatform({ method: 'DELETE' }),
  )
}

/**
 * 立刻下发一次。走的是与每分钟那条循环完全相同的代码路径。
 * ⚠ 必须带 `Idempotency-Key`：网络抖动导致的重试在没有它时会向上位机可见的
 * 点位写两次。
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

export async function getAcCompliancePolicy(
  acUnitId: string,
): Promise<AcCompliancePolicy> {
  return await requestData<AcCompliancePolicy>(
    `/ac-units/${acUnitId}/compliance-policies`,
    onPlatform(),
  )
}

export async function putAcCompliancePolicy(
  acUnitId: string,
  body: AcCompliancePolicyInput,
): Promise<AcCompliancePolicy> {
  return await requestData<AcCompliancePolicy>(
    `/ac-units/${acUnitId}/compliance-policies`,
    onPlatform({ method: 'PUT', body }),
  )
}
