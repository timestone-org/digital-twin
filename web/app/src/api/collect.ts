/**
 * @fileoverview 数据采集配置接口封装，提供数据源与点位管理、证书管理、地址空间浏览、批量导入及控制写值能力。
 */
import type {
  CollectPointImportInput,
  CollectPointImportResult,
  CollectBrowseResult,
  CollectCertificateDiscovery,
  CollectClientCertificate,
  CollectConnectivity,
  CollectPoint,
  CollectPointBatch,
  CollectPointCreateInput,
  CollectPointDeleteInput,
  CollectPointSaved,
  CollectPointStatus,
  CollectPointUpdateInput,
  CollectSource,
  CollectSourceCreateInput,
  CollectSourceUpdateInput,
  CollectSubtreeResult,
  CollectWriteResult,
  Page,
} from '@dt/contracts'

import { PLATFORM_BASE_URL } from '@/config/app'
import { request, requestData, type RequestOptions } from './client'
import { newIdempotencyKey } from './idempotency'

export { newIdempotencyKey }

const BROWSE_PAGE_SIZE = 200 // 地址空间单层浏览默认分页大小

/** 点位与数据源列表共用的查询参数。 */
export interface CollectPageQuery {
  q?: string | undefined
  page?: number | undefined
  size?: number | undefined
}

/** 点位列表查询参数。 */
export interface PointQuery extends CollectPageQuery {
  sourceId?: string | undefined
  status?: CollectPointStatus | undefined
}

/** 数据源列表查询参数。 */
export interface SourceQuery extends CollectPageQuery {
  protocol?: string | undefined
  isEnabled?: boolean | undefined
}

/** 地址空间分页浏览参数。 */
export interface BrowsePageQuery {
  limit?: number
  continuationToken?: string
}

/**
 * 为请求补充平台服务基础地址。
 * @param options 原始请求选项
 */
function onPlatform(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: PLATFORM_BASE_URL }
}

/**
 * 构造写操作所需的幂等键请求头。
 * @param key 幂等键
 */
function idempotent(key: string): Record<'Idempotency-Key', string> {
  return { 'Idempotency-Key': key }
}

/**
 * 分页查询数据源列表及其运行态。
 * @param query 筛选与分页参数
 * @param signal 请求取消信号
 */
export async function listSources(
  query: SourceQuery = {},
  signal?: AbortSignal,
): Promise<Page<CollectSource>> {
  return await requestData<Page<CollectSource>>(
    '/collect-sources',
    onPlatform({
      signal,
      query: {
        q: query.q,
        protocol: query.protocol,
        is_enabled: query.isEnabled,
        page: query.page,
        size: query.size,
      },
    }),
  )
}

/**
 * 获取单个数据源详情。
 * @param sourceId 数据源标识
 * @param signal 请求取消信号
 */
export async function getSource(
  sourceId: string,
  signal?: AbortSignal,
): Promise<CollectSource> {
  return await requestData<CollectSource>(
    `/collect-sources/${sourceId}`,
    onPlatform({ signal }),
  )
}

/**
 * 发现目标端点的公开证书以供核验。
 * @param endpoint 目标端点地址
 * @param signal 请求取消信号
 */
export async function discoverOpcuaCertificate(
  endpoint: string,
  signal: AbortSignal,
): Promise<CollectCertificateDiscovery> {
  return await requestData<CollectCertificateDiscovery>(
    '/collect-sources:discover-certificate',
    onPlatform({ method: 'POST', body: { endpoint }, signal }),
  )
}

/**
 * 读取当前采集器已有的客户端证书。
 * @param signal 请求取消信号
 */
export function readOpcuaClientCertificate(
  signal: AbortSignal,
): Promise<CollectClientCertificate | null> {
  return request<CollectClientCertificate>(
    '/collect-sources:read-client-certificate',
    onPlatform({ method: 'POST', signal }),
  )
}

/**
 * 创建采集器客户端证书。
 * @param signal 请求取消信号
 */
export function createOpcuaClientCertificate(
  signal: AbortSignal,
): Promise<CollectClientCertificate> {
  return requestData<CollectClientCertificate>(
    '/collect-sources:create-client-certificate',
    onPlatform({
      method: 'POST',
      headers: idempotent(newIdempotencyKey()),
      signal,
    }),
  )
}

/**
 * 更换经确认的采集器客户端证书。
 * @param fingerprint 原证书指纹
 * @param signal 请求取消信号
 */
export function replaceOpcuaClientCertificate(
  fingerprint: string,
  signal: AbortSignal,
): Promise<CollectClientCertificate> {
  return requestData<CollectClientCertificate>(
    '/collect-sources:replace-client-certificate',
    onPlatform({
      method: 'POST',
      headers: idempotent(newIdempotencyKey()),
      body: { expected_sha256: fingerprint, confirmed: true },
      signal,
    }),
  )
}

/**
 * 创建数据源。
 * @param input 数据源创建参数
 * @param key 幂等键
 */
export async function createSource(
  input: CollectSourceCreateInput,
  key: string = newIdempotencyKey(),
): Promise<CollectSource> {
  return await requestData<CollectSource>(
    '/collect-sources',
    onPlatform({ method: 'POST', body: input, headers: idempotent(key) }),
  )
}

/**
 * 更新指定数据源配置。
 * @param sourceId 数据源标识
 * @param input 数据源更新字段
 */
export async function updateSource(
  sourceId: string,
  input: CollectSourceUpdateInput,
): Promise<CollectSource> {
  return await requestData<CollectSource>(
    `/collect-sources/${sourceId}`,
    onPlatform({ method: 'PATCH', body: input }),
  )
}

/**
 * 删除指定数据源。
 * @param sourceId 数据源标识
 * @param force 是否忽略下属点位绑定守卫强制删除
 */
export async function deleteSource(
  sourceId: string,
  force = false,
): Promise<void> {
  await request(
    `/collect-sources/${sourceId}`,
    onPlatform({
      method: 'DELETE',
      query: { force: force ? 'true' : undefined },
    }),
  )
}

/**
 * 测试指定数据源的连通性。
 * @param sourceId 数据源标识
 */
export async function testSource(
  sourceId: string,
): Promise<CollectConnectivity> {
  return await requestData<CollectConnectivity>(
    `/collect-sources/${sourceId}:test`,
    onPlatform({ method: 'POST' }),
  )
}

/**
 * 浏览数据源地址空间的单层节点。
 * @param sourceId 数据源标识
 * @param parent 父节点标识，为空时从根节点开始
 * @param signal 请求取消信号
 * @param page 分页浏览参数
 */
export async function browseSource(
  sourceId: string,
  parent: string | null,
  signal?: AbortSignal,
  page: BrowsePageQuery = {},
): Promise<CollectBrowseResult> {
  return await requestData<CollectBrowseResult>(
    `/collect-sources/${sourceId}:browse`,
    onPlatform({
      method: 'POST',
      body: {
        parent,
        limit: page.limit ?? BROWSE_PAGE_SIZE,
        ...(page.continuationToken === undefined
          ? {}
          : { continuation_token: page.continuationToken }),
      },
      ...(signal === undefined ? {} : { signal }),
    }),
  )
}

/**
 * 获取数据源指定节点下的子树列表。
 * @param sourceId 数据源标识
 * @param parent 起始节点标识，为空时从根节点开始
 * @param signal 请求取消信号
 */
export async function browseSubtree(
  sourceId: string,
  parent: string | null,
  signal?: AbortSignal,
): Promise<CollectSubtreeResult> {
  return await requestData<CollectSubtreeResult>(
    `/collect-sources/${sourceId}:browse-subtree`,
    onPlatform({
      method: 'POST',
      body: { parent },
      ...(signal === undefined ? {} : { signal }),
    }),
  )
}

/**
 * 分页查询采集点位列表。
 * @param query 数据源、关键词、状态与分页参数
 * @param signal 请求取消信号
 */
export async function listPoints(
  query: PointQuery = {},
  signal?: AbortSignal,
): Promise<Page<CollectPoint>> {
  return await requestData<Page<CollectPoint>>(
    '/collect-points',
    onPlatform({
      query: {
        source_id: query.sourceId,
        q: query.q,
        ...(query.status === undefined || query.status === 'all'
          ? {}
          : { status: query.status }),
        page: query.page,
        size: query.size,
      },
      ...(signal === undefined ? {} : { signal }),
    }),
  )
}

/**
 * 批量创建采集点位。
 * @param input 批量创建参数
 * @param key 幂等键
 */
export async function createPoints(
  input: CollectPointCreateInput,
  key: string = newIdempotencyKey(),
): Promise<CollectPointBatch> {
  return await requestData<CollectPointBatch>(
    '/collect-points',
    onPlatform({ method: 'POST', body: input, headers: idempotent(key) }),
  )
}

/**
 * 按编码批量导入采集点位。
 * @param input 点位导入参数
 * @param key 幂等键
 */
export async function importPoints(
  input: CollectPointImportInput,
  key: string = newIdempotencyKey(),
): Promise<CollectPointImportResult> {
  return await requestData<CollectPointImportResult>(
    '/collect-points:import',
    onPlatform({ method: 'POST', body: input, headers: idempotent(key) }),
  )
}

/**
 * 更新指定采集点位配置。
 * @param pointId 点位标识
 * @param input 点位更新字段
 */
export async function updatePoint(
  pointId: string,
  input: CollectPointUpdateInput,
): Promise<CollectPointSaved> {
  return await requestData<CollectPointSaved>(
    `/collect-points/${pointId}`,
    onPlatform({ method: 'PATCH', body: input }),
  )
}

/**
 * 删除指定采集点位。
 * @param pointId 点位标识
 * @param force 是否忽略绑定守卫强制删除
 */
export async function deletePoint(
  pointId: string,
  force = false,
): Promise<void> {
  await request(
    `/collect-points/${pointId}`,
    onPlatform({
      method: 'DELETE',
      query: { force: force ? 'true' : undefined },
    }),
  )
}

/**
 * 批量删除采集点位。
 * @param pointIds 待删除的点位标识列表
 * @param force 是否忽略绑定守卫强制删除
 */
export async function deletePoints(
  pointIds: readonly string[],
  force = false,
): Promise<void> {
  await request(
    '/collect-points:batch-delete',
    onPlatform({
      method: 'POST',
      body: {
        point_ids: [...pointIds],
        is_forced: force,
      } satisfies CollectPointDeleteInput,
    }),
  )
}

/**
 * 向指定采集点位下发写值请求。
 * @param pointId 点位标识
 * @param value 目标写入值
 * @param key 幂等键
 */
export async function writePoint(
  pointId: string,
  value: unknown,
  key: string = newIdempotencyKey(),
): Promise<CollectWriteResult> {
  return await requestData<CollectWriteResult>(
    `/collect-points/${pointId}:write`,
    onPlatform({
      method: 'POST',
      body: { value },
      headers: idempotent(key),
    }),
  )
}
