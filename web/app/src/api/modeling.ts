/** @fileoverview 分析建模的算子目录、流水线、运行、模型版本、公式绑定与服务部署接口封装。 */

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

/**
 * 为请求补充平台服务地址选项。
 * @param options 原始请求选项
 */
function onPlatform(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: PLATFORM_BASE_URL }
}

/**
 * 构造包含幂等键的请求头对象。
 * @param key 请求幂等键
 */
function idempotent(key: string): Record<'Idempotency-Key', string> {
  return { 'Idempotency-Key': key }
}

/** 建模列表通用分页查询参数。 */
export interface ModelingPageQuery {
  page?: number | undefined
  size?: number | undefined
  q?: string | undefined
  includeInstances?: boolean | undefined
}

/** 流水线列表分页查询参数。 */
export interface ModelingPipelinePageQuery extends ModelingPageQuery {
  hvacStartupRoomId?: string
  hvacRoomId?: string
  folderId?: string | undefined
}

/** 模型版本列表分页查询参数。 */
export interface ModelingVersionPageQuery extends ModelingPageQuery {
  pipelineId?: string | undefined
  isServable?: boolean | undefined
  archived?: 'active' | 'archived' | 'all' | undefined
  task?: ModelingTask | undefined
  folderId?: string | undefined
  isUnfiled?: boolean | undefined
}

/** 运行历史游标分页查询参数。 */
export interface ModelingRunHistoryQuery {
  after?: string | undefined
  limit?: number | undefined
  q?: string | undefined
  status?: ModelingRunStatus | undefined
}

/** 模型部署列表分页查询参数。 */
export interface ModelingDeploymentPageQuery extends ModelingPageQuery {
  isEnabled?: boolean | undefined
  modelVersionId?: string | undefined
  instanceId?: string | undefined
  code?: string | undefined
}

/**
 * 提取去除首尾空白后的关键词查询参数。
 * @param q 搜索关键词
 */
function keywordQuery(q: string | undefined): { q?: string } {
  const keyword = q?.trim()
  return keyword ? { q: keyword } : {}
}

/**
 * 请求管理列表的分页结果并校验响应为分页结构。
 * @param path 请求路径
 * @param query 查询参数
 * @param signal 请求中止信号
 */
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

/** 创建流水线的请求载荷。 */
export interface ModelingPipelineCreateInput {
  code: string
  name: string
  description?: string | null | undefined
  graph?: ModelingGraph | undefined
  folder_id?: string | null | undefined
}

/** 更新流水线的请求载荷。 */
export interface ModelingPipelinePatchInput {
  expected_graph_revision?: string | undefined
  name?: string | undefined
  description?: string | null | undefined
  graph?: ModelingGraph | undefined
}

/**
 * 获取建模算子目录。
 * @param signal 请求中止信号
 */
export async function listModelingOperators(
  signal?: AbortSignal,
): Promise<ModelingOperator[]> {
  return await requestData<ModelingOperator[]>(
    '/modeling-operators',
    onModelingCanvas(signal === undefined ? {} : { signal }),
  )
}

/**
 * 分页查询能管数据目录。
 * @param query 目录筛选与分页参数
 * @param signal 请求中止信号
 */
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

/**
 * 获取点位系统的分类与筛选能力。
 * @param signal 请求中止信号
 */
export async function listModelingBdmSystems(
  signal?: AbortSignal,
): Promise<ModelingBdmSystems> {
  return await requestData<ModelingBdmSystems>(
    '/modeling-bdm-systems',
    onPlatform(signal === undefined ? {} : { signal }),
  )
}

/**
 * 获取能管连接配置状态与取数边界。
 * @param signal 请求中止信号
 */
export async function getModelingBdmCapabilities(
  signal?: AbortSignal,
): Promise<ModelingBdmCapabilities> {
  return await requestData<ModelingBdmCapabilities>(
    '/modeling-bdm-capabilities',
    onPlatform(signal === undefined ? {} : { signal }),
  )
}

/**
 * 按编码精确查询指标来源绑定目录。
 * @param query 指标分页与编码查询参数
 * @param signal 请求中止信号
 */
export async function listModelingBdmIndicators(
  query: { page: number; code: string; size?: number },
  signal?: AbortSignal,
): Promise<ModelingBdmIndicators> {
  return await requestData<ModelingBdmIndicators>(
    '/modeling-bdm-indicators',
    onPlatform({ query, ...(signal ? { signal } : {}) }),
  )
}

/**
 * 分页列出建模流水线摘要。
 * @param query 筛选与分页参数
 * @param signal 请求中止信号
 */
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

const PIPELINE_FOLDERS_PATH = '/modeling-pipeline-folders' // 流水线文件夹资源路径前缀

/**
 * 分页列出流水线文件夹。
 * @param query 分页参数
 * @param signal 请求中止信号
 */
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

/**
 * 创建流水线文件夹。
 * @param name 文件夹名称
 * @param parentId 父文件夹标识
 * @param key 请求幂等键
 */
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

/**
 * 重命名指定流水线文件夹。
 * @param folderId 文件夹标识
 * @param name 新名称
 * @param key 请求幂等键
 */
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

/**
 * 删除指定流水线文件夹。
 * @param folderId 文件夹标识
 * @param key 请求幂等键
 */
export async function deleteModelingPipelineFolder(
  folderId: string,
  key: string,
): Promise<void> {
  await request(
    `${PIPELINE_FOLDERS_PATH}/${folderId}`,
    onPlatform({ method: 'DELETE', headers: idempotent(key) }),
  )
}

/**
 * 批量移动流水线到指定文件夹。
 * @param pipelineIds 流水线标识列表
 * @param folderId 目标文件夹标识
 * @param key 请求幂等键
 */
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

/**
 * 读取指定流水线详情及图定义。
 * @param pipelineId 流水线标识
 * @param signal 请求中止信号
 */
export async function getModelingPipeline(
  pipelineId: string,
  signal?: AbortSignal,
): Promise<ModelingPipeline> {
  return await requestData<ModelingPipeline>(
    `/modeling-pipelines/${pipelineId}`,
    onModelingCanvas(signal === undefined ? {} : { signal }),
  )
}

/**
 * 创建新的建模流水线。
 * @param input 流水线创建参数
 */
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

/**
 * 更新指定建模流水线。
 * @param pipelineId 流水线标识
 * @param input 流水线更新参数
 */
export async function updateModelingPipeline(
  pipelineId: string,
  input: ModelingPipelinePatchInput,
): Promise<ModelingPipeline> {
  return await requestData<ModelingPipeline>(
    `/modeling-pipelines/${pipelineId}`,
    onModelingCanvas({ method: 'PATCH', body: input }),
  )
}

/**
 * 删除指定流水线，提供确认令牌时执行二次确认删除。
 * @param pipelineId 流水线标识
 * @param confirmationToken 删除确认令牌
 */
export async function deleteModelingPipeline(
  pipelineId: string,
  confirmationToken?: string,
): Promise<void> {
  if (confirmationToken !== undefined)
    return confirmModelingDeletion('pipeline', pipelineId, confirmationToken)
  await request<null>(
    `/modeling-pipelines/${pipelineId}`,
    onPlatform({ method: 'DELETE', headers: idempotent(newIdempotencyKey()) }),
  )
}

/**
 * 静态校验流水线图定义合法性。
 * @param pipelineId 流水线标识
 * @param graph 待校验的图定义
 * @param signal 请求中止信号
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

/**
 * 发起指定流水线的一次运行。
 * @param pipelineId 流水线标识
 * @param trigger 触发来源类型
 * @param isKeepingFrames 是否保留中间帧数据
 * @param autoPublish 成功后是否自动发布模型版本
 */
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

/** 运行节点输出帧的定位参数。 */
export interface ModelingFrameTarget {
  readonly runId: string
  readonly nodeId: string
  readonly port: string
}

/**
 * 读取受保护的全量输出帧文件。
 * @param target 运行节点输出端口定位参数
 * @param signal 请求中止信号
 */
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
 * 分页列出指定流水线或全局的运行记录。
 * @param pipelineId 流水线标识，为空时查询全部
 * @param query 分页与搜索参数
 * @param signal 请求中止信号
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

/**
 * 按游标分页查询训练运行历史。
 * @param pipelineId 流水线标识，为空时查询全部
 * @param query 游标与筛选参数
 * @param signal 请求中止信号
 */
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
 * 获取指定运行的详情、节点状态及当时图快照。
 * @param runId 运行标识
 * @param signal 请求中止信号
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

/**
 * 获取单个运行节点的结果摘要。
 * @param runId 运行标识
 * @param nodeId 节点标识
 * @param signal 请求中止信号
 */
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

/**
 * 请求取消指定运行任务。
 * @param runId 运行标识
 */
export async function cancelModelingRun(runId: string): Promise<ModelingRun> {
  return await requestData<ModelingRun>(
    `/modeling-runs/${runId}:cancel`,
    onModelingCanvas({
      method: 'POST',
      headers: idempotent(newIdempotencyKey()),
    }),
  )
}

/**
 * 分页列出模型版本摘要。
 * @param query 筛选与分页参数
 * @param signal 请求中止信号
 */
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

/**
 * 分页读取模型版本文件夹。
 * @param query 分页参数
 * @param signal 请求中止信号
 */
export async function listModelingVersionFolders(
  query: ModelingPageQuery,
  signal: AbortSignal,
): Promise<Page<ModelingVersionFolder>> {
  return await requestData<Page<ModelingVersionFolder>>(
    '/modeling-model-versions/folders',
    onPlatform({ query: { page: query.page, size: query.size }, signal }),
  )
}

/**
 * 新建或重命名模型版本文件夹。
 * @param name 文件夹名称
 * @param folderId 待修改文件夹标识
 */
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

/**
 * 将成功运行发布为新的模型版本。
 * @param input 发布参数
 */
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

/**
 * 获取指定模型版本详情。
 * @param versionId 模型版本标识
 * @param signal 请求中止信号
 */
export async function getModelingVersion(
  versionId: string,
  signal?: AbortSignal,
): Promise<ModelingVersion> {
  return await requestData<ModelingVersion>(
    `/modeling-model-versions/${versionId}`,
    onPlatform(signal === undefined ? {} : { signal }),
  )
}

/**
 * 更新模型版本的展示名称、说明或所属文件夹。
 * @param versionId 模型版本标识
 * @param input 更新字段
 */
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

/**
 * 归档下线指定模型版本。
 * @param versionId 模型版本标识
 */
export async function archiveModelingVersion(
  versionId: string,
): Promise<ModelingVersion> {
  return await requestData<ModelingVersion>(
    `/modeling-model-versions/${versionId}:archive`,
    onPlatform({ method: 'POST', headers: idempotent(newIdempotencyKey()) }),
  )
}

/**
 * 分页列出模型与公式的绑定关系。
 * @param query 分页与搜索参数
 * @param signal 请求中止信号
 */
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

/**
 * 创建模型版本与公式条目的绑定。
 * @param input 公式编码与模型版本标识
 */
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

/**
 * 更新公式绑定的目标模型版本或启用状态。
 * @param bindingId 绑定标识
 * @param input 更新字段
 */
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

/**
 * 删除指定公式绑定。
 * @param bindingId 绑定标识
 */
export async function deleteModelingBinding(bindingId: string): Promise<void> {
  await request<null>(
    `/modeling-bindings/${bindingId}`,
    onPlatform({ method: 'DELETE', headers: idempotent(newIdempotencyKey()) }),
  )
}

/**
 * 将指定模型版本注册为库公式并完成绑定。
 * @param versionId 模型版本标识
 * @param fxCode 目标公式编码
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

/**
 * 分页列出模型部署服务。
 * @param query 筛选与分页参数
 * @param signal 请求中止信号
 */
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

/**
 * 获取指定模型部署服务详情。
 * @param deploymentId 部署标识
 * @param signal 请求中止信号
 */
export function getModelDeployment(
  deploymentId: string,
  signal?: AbortSignal,
): Promise<ModelDeployment> {
  return requestData<ModelDeployment>(
    `/modeling-deployments/${deploymentId}`,
    onPlatform(signal === undefined ? {} : { signal }),
  )
}

/**
 * 更新模型部署的版本、配额、说明或启用状态。
 * @param deploymentId 部署标识
 * @param input 更新字段
 */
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

/**
 * 删除指定模型部署服务。
 * @param deploymentId 部署标识
 */
export async function deleteModelDeployment(
  deploymentId: string,
): Promise<void> {
  await request<null>(
    `/modeling-deployments/${deploymentId}`,
    onPlatform({ method: 'DELETE', headers: idempotent(newIdempotencyKey()) }),
  )
}

/**
 * 列出指定模型部署服务下的 API 密钥摘要。
 * @param deploymentId 部署标识
 */
export async function listModelApiKeys(
  deploymentId: string,
): Promise<ModelApiKey[]> {
  return await requestData<ModelApiKey[]>(
    `/modeling-deployments/${deploymentId}/api-keys`,
    onPlatform(),
  )
}

/**
 * 为指定模型部署服务创建新的 API 密钥。
 * @param deploymentId 部署标识
 * @param input 密钥名称与过期时间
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

/**
 * 查询指定模型部署服务近一个月的按天调用统计。
 * @param deploymentId 部署标识
 * @param signal 请求中止信号
 */
export async function listModelCallStats(
  deploymentId: string,
  signal?: AbortSignal,
): Promise<ModelCallStat[]> {
  return await requestData<ModelCallStat[]>(
    `/modeling-deployments/${deploymentId}/call-stats`,
    onPlatform({ signal }),
  )
}
