/**
 * @fileoverview 分析建模（`modeling`）的接口封装：算子目录、流水线、运行、
 * 模型版本与公式绑定。
 *
 * ⚠ 这一组打的是 platform-server，每个函数都要给 `baseUrl`；漏给会打到
 * auth-server 上，拿回来的是一个 404 信封（同 `dataset.ts`）。
 * ⚠ 写动作一律带 `Idempotency-Key`：发起运行、发布版本这两条重放一次的代价
 * 分别是一轮白跑的训练与一个多出来的版本号（MODELING_DESIGN §7.5）。
 */

import type {
  CursorPage,
  ModelApiKey,
  ModelApiKeyMinted,
  ModelCallStat,
  ModelDeployment,
  ModelFormulaRegistration,
  ModelingBinding,
  ModelingBdmCatalog,
  ModelingBdmSystems,
  ModelingBdmCapabilities,
  ModelingBdmIndicators,
  ModelingBindingImpact,
  ModelingGraph,
  ModelingGraphCheck,
  ModelingNodeRun,
  ModelingOperator,
  ModelingPipeline,
  ModelingPipelineFolder,
  ModelingPipelineMoveResult,
  ModelingPipelineSummary,
  ModelingRun,
  ModelingRunSummary,
  ModelingRunStatus,
  ModelingTask,
  ModelingTrigger,
  ModelingVersion,
  ModelingVersionFolder,
  ModelingVersionUpdateInput,
  ModelingVersionSummary,
  Page,
} from '@dt/contracts'

import { PLATFORM_BASE_URL } from '@/config/app'

import {
  TransportError,
  request,
  requestBytes,
  requestData,
  type RequestOptions,
} from './client'
import { onModelingCanvas } from './modelingCanvasProtocol'
import { newIdempotencyKey } from './idempotency'
import { confirmModelingDeletion } from './modelingWorkflow'

function onPlatform(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: PLATFORM_BASE_URL }
}

function idempotent(key: string): Record<'Idempotency-Key', string> {
  return { 'Idempotency-Key': key }
}

/** 翻页参数。后端 `size` 上限 200。 */
export interface ModelingPageQuery {
  page?: number | undefined
  size?: number | undefined
  q?: string | undefined
  includeInstances?: boolean | undefined
}

export interface ModelingPipelinePageQuery extends ModelingPageQuery {
  hvacStartupRoomId?: string
  hvacRoomId?: string
  folderId?: string | undefined
}

export interface ModelingVersionPageQuery extends ModelingPageQuery {
  pipelineId?: string | undefined
  isServable?: boolean | undefined
  archived?: 'active' | 'archived' | 'all' | undefined
  task?: ModelingTask | undefined
  folderId?: string | undefined
  isUnfiled?: boolean | undefined
}

export interface ModelingRunHistoryQuery {
  after?: string | undefined
  limit?: number | undefined
  q?: string | undefined
  status?: ModelingRunStatus | undefined
}

export interface ModelingDeploymentPageQuery extends ModelingPageQuery {
  isEnabled?: boolean | undefined
  modelVersionId?: string | undefined
  instanceId?: string | undefined
  code?: string | undefined
}

function keywordQuery(q: string | undefined): { q?: string } {
  const keyword = q?.trim()
  return keyword ? { q: keyword } : {}
}

async function readManagementPage<TRow>(
  path: string,
  query: NonNullable<RequestOptions['query']>,
  signal?: AbortSignal,
): Promise<Page<TRow>> {
  const result = await requestData<Page<TRow> | TRow[]>(
    path,
    onPlatform({
      query,
      ...(signal ? { signal } : {}),
    }),
  )
  if (Array.isArray(result))
    throw new TransportError(502, '服务端尚未支持分页查询，请更新后端后重试')
  return result
}

export interface ModelingPipelineCreateInput {
  /** ASCII 标识，全局唯一，**建后不可改**。 */
  code: string
  name: string
  description?: string | null | undefined
  graph?: ModelingGraph | undefined
  folder_id?: string | null | undefined
}

/** 改流水线。缺省的字段不动；`description` 给 `null` 是清空。 */
export interface ModelingPipelinePatchInput {
  expected_graph_revision?: string | undefined
  name?: string | undefined
  description?: string | null | undefined
  graph?: ModelingGraph | undefined
}

/** 算子目录。前端的算子面板与参数表单都由它驱动。 */
export async function listModelingOperators(
  signal?: AbortSignal,
): Promise<ModelingOperator[]> {
  return await requestData<ModelingOperator[]>(
    '/modeling-operators',
    onModelingCanvas(signal === undefined ? {} : { signal }),
  )
}

/** 服务端代理的单页 BDM 目录，外部 Key 不进入浏览器。 */
export async function listModelingBdmCatalog(
  query: {
    kind: ModelingBdmCatalog['kind']
    page: number
    size?: number | undefined
    keyword?: string | undefined
    name?: string | undefined
    system?: string | undefined
    code?: string | undefined
    include_unqueryable?: boolean | undefined
  },
  signal?: AbortSignal,
): Promise<ModelingBdmCatalog> {
  return await requestData<ModelingBdmCatalog>(
    '/modeling-bdm-catalogs',
    onPlatform({
      query: { ...query, size: query.size ?? 50 },
      ...(signal ? { signal } : {}),
    }),
  )
}

/** 点位系统的实际分类与筛选能力。 */
export async function listModelingBdmSystems(
  signal?: AbortSignal,
): Promise<ModelingBdmSystems> {
  return await requestData<ModelingBdmSystems>(
    '/modeling-bdm-systems',
    onPlatform(signal === undefined ? {} : { signal }),
  )
}

/** 能管连接的配置状态及取数边界。 */
export async function getModelingBdmCapabilities(
  signal?: AbortSignal,
): Promise<ModelingBdmCapabilities> {
  return await requestData<ModelingBdmCapabilities>(
    '/modeling-bdm-capabilities',
    onPlatform(signal === undefined ? {} : { signal }),
  )
}

/** 指标来源绑定目录，编码精确匹配。 */
export async function listModelingBdmIndicators(
  query: { page: number; code: string; size?: number },
  signal?: AbortSignal,
): Promise<ModelingBdmIndicators> {
  return await requestData<ModelingBdmIndicators>(
    '/modeling-bdm-indicators',
    onPlatform({ query, ...(signal ? { signal } : {}) }),
  )
}

/** 一页流水线。列表项是摘要，**不带图**。 */
export async function listModelingPipelines(
  query: ModelingPipelinePageQuery = {},
  signal?: AbortSignal,
): Promise<Page<ModelingPipelineSummary>> {
  return await requestData<Page<ModelingPipelineSummary>>(
    '/modeling-pipelines',
    onPlatform({
      query: {
        page: query.page,
        size: query.size,
        ...keywordQuery(query.q),
        ...(query.hvacRoomId ? { hvac_room_id: query.hvacRoomId } : {}),
        ...(query.hvacStartupRoomId
          ? { hvac_startup_room_id: query.hvacStartupRoomId }
          : {}),
        ...(query.includeInstances === undefined
          ? {}
          : { include_instances: query.includeInstances }),
        ...(query.folderId === undefined ? {} : { folder_id: query.folderId }),
      },
      ...(signal ? { signal } : {}),
    }),
  )
}

const PIPELINE_FOLDERS_PATH = '/modeling-pipeline-folders'

export function listModelingPipelineFolders(
  query: Pick<ModelingPageQuery, 'page' | 'size'>,
  signal?: AbortSignal,
): Promise<Page<ModelingPipelineFolder>> {
  return requestData(
    PIPELINE_FOLDERS_PATH,
    onPlatform({
      query: { page: query.page, size: query.size },
      ...(signal ? { signal } : {}),
    }),
  )
}

export function createModelingPipelineFolder(
  name: string,
  parentId: string | null,
  key: string,
): Promise<ModelingPipelineFolder> {
  return requestData(
    PIPELINE_FOLDERS_PATH,
    onPlatform({
      method: 'POST',
      body: { name, parent_id: parentId },
      headers: idempotent(key),
    }),
  )
}

export function renameModelingPipelineFolder(
  folderId: string,
  name: string,
  key: string,
): Promise<ModelingPipelineFolder> {
  return requestData(
    `${PIPELINE_FOLDERS_PATH}/${folderId}`,
    onPlatform({ method: 'PATCH', body: { name }, headers: idempotent(key) }),
  )
}

export async function deleteModelingPipelineFolder(
  folderId: string,
  key: string,
): Promise<void> {
  await request(
    `${PIPELINE_FOLDERS_PATH}/${folderId}`,
    onPlatform({ method: 'DELETE', headers: idempotent(key) }),
  )
}

export function moveModelingPipelines(
  pipelineIds: readonly string[],
  folderId: string | null,
  key: string,
): Promise<ModelingPipelineMoveResult> {
  return requestData(
    '/modeling-pipelines:move',
    onPlatform({
      method: 'POST',
      body: { pipeline_ids: pipelineIds, folder_id: folderId },
      headers: idempotent(key),
    }),
  )
}

export async function getModelingPipeline(
  pipelineId: string,
  signal?: AbortSignal,
): Promise<ModelingPipeline> {
  return await requestData<ModelingPipeline>(
    `/modeling-pipelines/${pipelineId}`,
    onModelingCanvas(signal === undefined ? {} : { signal }),
  )
}

export async function createModelingPipeline(
  input: ModelingPipelineCreateInput,
): Promise<ModelingPipeline> {
  return await requestData<ModelingPipeline>(
    '/modeling-pipelines',
    onModelingCanvas({
      method: 'POST',
      body: input,
      headers: idempotent(newIdempotencyKey()),
    }),
  )
}

export async function updateModelingPipeline(
  pipelineId: string,
  input: ModelingPipelinePatchInput,
): Promise<ModelingPipeline> {
  return await requestData<ModelingPipeline>(
    `/modeling-pipelines/${pipelineId}`,
    onModelingCanvas({ method: 'PATCH', body: input }),
  )
}

export async function deleteModelingPipeline(
  pipelineId: string,
  confirmationToken?: string,
): Promise<void> {
  if (confirmationToken !== undefined)
    return confirmModelingDeletion('pipeline', pipelineId, confirmationToken)
  // ⚠ 走 request 不走 requestData：这条返回 204，没有 data
  await request<null>(
    `/modeling-pipelines/${pipelineId}`,
    onPlatform({ method: 'DELETE', headers: idempotent(newIdempotencyKey()) }),
  )
}

/**
 * 静态检查一张图。**不落库、不排队**，画布上随时可以按。
 * @param graph 当前画布上那张图，可以是还没保存的
 * @param signal 边改边校验用；下一次发起时要能把上一次作废
 */
export async function validateModelingGraph(
  pipelineId: string,
  graph: ModelingGraph,
  signal?: AbortSignal,
): Promise<ModelingGraphCheck> {
  return await requestData<ModelingGraphCheck>(
    `/modeling-pipelines/${pipelineId}:validate`,
    onModelingCanvas({
      method: 'POST',
      body: { graph },
      ...(signal === undefined ? {} : { signal }),
    }),
  )
}

/** 发起一次运行。同一条流水线同时只允许一轮在跑，撞上会拿到 409。 */
export async function startModelingRun(
  pipelineId: string,
  trigger: ModelingTrigger = 'manual',
  isKeepingFrames = false,
  autoPublish = false,
): Promise<ModelingRun> {
  return await requestData<ModelingRun>(
    `/modeling-pipelines/${pipelineId}:run`,
    onModelingCanvas({
      method: 'POST',
      body: {
        trigger,
        is_keeping_frames: isKeepingFrames,
        auto_publish: autoPublish,
      },
      headers: idempotent(newIdempotencyKey()),
    }),
  )
}

export interface ModelingFrameTarget {
  readonly runId: string
  readonly nodeId: string
  readonly port: string
}

/** 取回受保护的全量帧文件；Args: target, signal。 */
export async function readModelingFrame(
  target: ModelingFrameTarget,
  signal?: AbortSignal,
): Promise<Blob> {
  return await requestBytes(
    `/modeling-runs/${encodeURIComponent(target.runId)}/frames/${encodeURIComponent(target.nodeId)}`,
    onPlatform({ query: { port: target.port }, ...(signal ? { signal } : {}) }),
  )
}

/**
 * 一页运行记录。给流水线 id 就只看这一条流水线的；给 `null` 就是全部。
 *
 * ⚠ 跨流水线那一档不是「顺手加的」：一次训练跑在 worker 上，用户离开画布之后
 * 就再也找不到它了——运行面存在的理由就是这个。
 */
export async function listModelingRuns(
  pipelineId: string | null,
  query: ModelingPageQuery = {},
  signal?: AbortSignal,
): Promise<Page<ModelingRunSummary>> {
  return await requestData<Page<ModelingRunSummary>>(
    '/modeling-runs',
    onPlatform({
      ...(signal === undefined ? {} : { signal }),
      query: {
        ...(pipelineId === null ? {} : { pipeline_id: pipelineId }),
        page: query.page,
        size: query.size,
        ...keywordQuery(query.q),
      },
    }),
  )
}

/** 训练记录按游标取一页，游标只原样传递。 */
export async function listModelingRunHistory(
  pipelineId: string | null,
  query: ModelingRunHistoryQuery = {},
  signal?: AbortSignal,
): Promise<CursorPage<ModelingRunSummary>> {
  return requestData(
    '/modeling-runs',
    onPlatform({
      query: {
        pagination: 'cursor',
        limit: query.limit ?? 20,
        ...(pipelineId ? { pipeline_id: pipelineId } : {}),
        ...(query.after ? { after: query.after } : {}),
        ...keywordQuery(query.q),
        ...(query.status ? { status: query.status } : {}),
      },
      ...(signal ? { signal } : {}),
    }),
  )
}

/**
 * 一次运行的详情：状态、节点清单，外加**当时那份图**。
 * @param signal 轮询用；换页或离开时要能取消
 */
export async function getModelingRun(
  runId: string,
  signal?: AbortSignal,
): Promise<ModelingRun> {
  return await requestData<ModelingRun>(
    `/modeling-runs/${runId}`,
    onModelingCanvas(signal === undefined ? {} : { signal }),
  )
}

/** 单个节点的结果摘要。按需拉，**不随轮询一起拉**。 */
export async function getModelingNodeRun(
  runId: string,
  nodeId: string,
  signal?: AbortSignal,
): Promise<ModelingNodeRun> {
  return await requestData<ModelingNodeRun>(
    `/modeling-runs/${runId}/nodes/${nodeId}`,
    onPlatform(signal === undefined ? {} : { signal }),
  )
}

/** 请求取消。回执是「已受理」，真正停下来要等当前这一步跑完。 */
export async function cancelModelingRun(runId: string): Promise<ModelingRun> {
  return await requestData<ModelingRun>(
    `/modeling-runs/${runId}:cancel`,
    onModelingCanvas({
      method: 'POST',
      headers: idempotent(newIdempotencyKey()),
    }),
  )
}

/** 一页模型版本。给流水线 id 就只看这一条流水线产出的。 */
export async function listModelingVersions(
  query: ModelingVersionPageQuery = {},
  signal?: AbortSignal,
): Promise<Page<ModelingVersionSummary>> {
  return await requestData<Page<ModelingVersionSummary>>(
    '/modeling-model-versions',
    onPlatform({
      query: {
        pipeline_id: query.pipelineId,
        page: query.page,
        size: query.size,
        ...keywordQuery(query.q),
        ...(query.isServable === undefined
          ? {}
          : { is_servable: query.isServable }),
        ...(query.archived ? { archived: query.archived } : {}),
        ...(query.task ? { task: query.task } : {}),
        ...(query.folderId === undefined ? {} : { folder_id: query.folderId }),
        ...(query.isUnfiled ? { is_unfiled: true } : {}),
      },
      ...(signal === undefined ? {} : { signal }),
    }),
  )
}

/** 分页读取模型版本文件夹。 */
export async function listModelingVersionFolders(
  query: ModelingPageQuery,
  signal: AbortSignal,
): Promise<Page<ModelingVersionFolder>> {
  return await requestData<Page<ModelingVersionFolder>>(
    '/modeling-model-versions/folders',
    onPlatform({ query: { page: query.page, size: query.size }, signal }),
  )
}

export async function saveModelingVersionFolder(
  name: string,
  folderId?: string,
): Promise<ModelingVersionFolder> {
  const url = '/modeling-model-versions/folders'
  return await requestData<ModelingVersionFolder>(
    folderId === undefined ? url : `${url}/${folderId}`,
    onPlatform({
      method: folderId === undefined ? 'POST' : 'PATCH',
      body: { name },
      headers: idempotent(newIdempotencyKey()),
    }),
  )
}

/** 把一次成功的运行发布成一个模型版本。版本号由后端递增。 */
export async function publishModelingVersion(input: {
  run_id: string
  name: string
  description?: string | null | undefined
}): Promise<ModelingVersion> {
  return await requestData<ModelingVersion>(
    '/modeling-model-versions',
    onPlatform({
      method: 'POST',
      body: input,
      headers: idempotent(newIdempotencyKey()),
    }),
  )
}

export async function getModelingVersion(
  versionId: string,
  signal?: AbortSignal,
): Promise<ModelingVersion> {
  return await requestData<ModelingVersion>(
    `/modeling-model-versions/${versionId}`,
    onPlatform(signal === undefined ? {} : { signal }),
  )
}

/** 修改版本展示名称与说明。 */
export async function updateModelingVersion(
  versionId: string,
  input: ModelingVersionUpdateInput,
): Promise<ModelingVersion> {
  return await requestData<ModelingVersion>(
    `/modeling-model-versions/${versionId}`,
    onPlatform({
      method: 'PATCH',
      body: input,
      ...('folder_id' in input
        ? { headers: idempotent(newIdempotencyKey()) }
        : {}),
    }),
  )
}

/** 下线（归档）一个版本。仍有部署或公式绑定时服务端回 409；可恢复。 */
export async function archiveModelingVersion(
  versionId: string,
): Promise<ModelingVersion> {
  return await requestData<ModelingVersion>(
    `/modeling-model-versions/${versionId}:archive`,
    onPlatform({ method: 'POST', headers: idempotent(newIdempotencyKey()) }),
  )
}

/** 全部公式绑定。`is_orphaned` 是每次列表时现算的。 */
export async function listModelingBindings(
  query: ModelingPageQuery = {},
  signal?: AbortSignal,
): Promise<Page<ModelingBinding>> {
  return readManagementPage(
    '/modeling-bindings',
    {
      page: query.page ?? 1,
      size: query.size ?? 20,
      ...keywordQuery(query.q),
    },
    signal,
  )
}

/** 把一个版本绑到一条公式条目上。回执带受影响的台账列。 */
export async function createModelingBinding(input: {
  fx_code: string
  model_version_id: string
}): Promise<ModelingBinding> {
  return await requestData<ModelingBinding>(
    '/modeling-bindings',
    onPlatform({
      method: 'POST',
      body: input,
      headers: idempotent(newIdempotencyKey()),
    }),
  )
}

/** 换版本或启停。回执同样带受影响的台账列。 */
export async function updateModelingBinding(
  bindingId: string,
  input: {
    model_version_id?: string | undefined
    is_enabled?: boolean | undefined
    is_remap_confirmed?: boolean | undefined
  },
): Promise<ModelingBindingImpact> {
  return await requestData<ModelingBindingImpact>(
    `/modeling-bindings/${bindingId}`,
    onPlatform({ method: 'PATCH', body: input }),
  )
}

export async function deleteModelingBinding(bindingId: string): Promise<void> {
  await request<null>(
    `/modeling-bindings/${bindingId}`,
    onPlatform({ method: 'DELETE', headers: idempotent(newIdempotencyKey()) }),
  )
}

/**
 * 一键把一个版本注册成库公式并绑上。
 *
 * ⚠ 要**同时**有 `modeling:publish` 与 `dataset:manage`：绝不能让发布权顺带
 * 获得往公式库写的能力。没有后者时按钮要禁用并说明原因。
 */
export async function registerModelingFormula(
  versionId: string,
  fxCode: string,
): Promise<ModelFormulaRegistration> {
  return await requestData<ModelFormulaRegistration>(
    `/modeling-model-versions/${versionId}:register-formula`,
    onPlatform({
      method: 'POST',
      body: { fx_code: fxCode },
      headers: idempotent(newIdempotencyKey()),
    }),
  )
}

/** 管理列表显式请求后端页，不把兼容数组冒充已分页结果。 */
export async function listModelDeploymentsPage(
  query: ModelingDeploymentPageQuery = {},
  signal?: AbortSignal,
): Promise<Page<ModelDeployment>> {
  return readManagementPage(
    '/modeling-deployments',
    {
      page: query.page ?? 1,
      size: query.size ?? 20,
      ...keywordQuery(query.q),
      ...(query.isEnabled === undefined ? {} : { is_enabled: query.isEnabled }),
      ...(query.code ? { code: query.code } : {}),
      ...(query.modelVersionId
        ? { model_version_id: query.modelVersionId }
        : {}),
      ...(query.instanceId ? { instance_id: query.instanceId } : {}),
    },
    signal,
  )
}

export function getModelDeployment(
  deploymentId: string,
  signal?: AbortSignal,
): Promise<ModelDeployment> {
  return requestData<ModelDeployment>(
    `/modeling-deployments/${deploymentId}`,
    onPlatform(signal === undefined ? {} : { signal }),
  )
}

/** 换版本、改配额、启停。`code` 不可改——第三方的代码里写着它。 */
export async function updateModelDeployment(
  deploymentId: string,
  input: {
    name?: string | undefined
    description?: string | undefined
    model_version_id?: string | undefined
    is_enabled?: boolean | undefined
    max_rows_per_call?: number | undefined
    rate_limit_per_minute?: number | undefined
    is_signature_change_confirmed?: boolean | undefined
    expected_revision?: number | undefined
  },
): Promise<ModelDeployment> {
  return await requestData<ModelDeployment>(
    `/modeling-deployments/${deploymentId}`,
    onPlatform({
      method: 'PATCH',
      body: input,
      ...(input.model_version_id === undefined
        ? {}
        : { headers: idempotent(newIdempotencyKey()) }),
    }),
  )
}

export async function deleteModelDeployment(
  deploymentId: string,
): Promise<void> {
  await request<null>(
    `/modeling-deployments/${deploymentId}`,
    onPlatform({ method: 'DELETE', headers: idempotent(newIdempotencyKey()) }),
  )
}

/** 一个服务下的全部密钥。⚠ 回执里没有明文。 */
export async function listModelApiKeys(
  deploymentId: string,
): Promise<ModelApiKey[]> {
  return await requestData<ModelApiKey[]>(
    `/modeling-deployments/${deploymentId}/api-keys`,
    onPlatform(),
  )
}

/**
 * 铸一把新钥匙。
 *
 * ⚠ 回执里的 `plaintext` 是**唯一**一次拿得到明文的机会，之后任何接口都取不
 * 回来。界面上必须当场说清楚并给「复制」。
 */
export async function createModelApiKey(
  deploymentId: string,
  input: { name: string; expires_at?: string | undefined },
): Promise<ModelApiKeyMinted> {
  return await requestData<ModelApiKeyMinted>(
    `/modeling-deployments/${deploymentId}/api-keys`,
    onPlatform({
      method: 'POST',
      body: input,
      headers: idempotent(newIdempotencyKey()),
    }),
  )
}

/** 近一个月按天的调用量与出错量。 */
export async function listModelCallStats(
  deploymentId: string,
  signal?: AbortSignal,
): Promise<ModelCallStat[]> {
  return await requestData<ModelCallStat[]>(
    `/modeling-deployments/${deploymentId}/call-stats`,
    onPlatform({ signal }),
  )
}
