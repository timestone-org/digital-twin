/**
 * @fileoverview 数据采集配置面的接口封装。组件不直接发请求，一律经这里。
 *
 * ⚠ 这一组打的是 platform-server，每个请求都要给 `baseUrl`：漏了会静默打到
 * auth-server 上，现象是「页面永远搜不到东西」而不是一个报错。
 * ⚠ 这里的「点位」是采集侧的 point，不是画布上的 node——两个 node 不是一回事
 * （docs/DASHBOARD_DESIGN.md §1）。
 * ⚠ 建数据源、批量建点、下发写值三处必须带 `Idempotency-Key`：网络抖动引发的
 * 重试在没有幂等键时会**建两个数据源**、**建两批点位**或**向 PLC 写两次**。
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

const BROWSE_PAGE_SIZE = 200

/** 点位与数据源列表共用的查询面。 */
export interface CollectPageQuery {
  q?: string | undefined
  page?: number | undefined
  size?: number | undefined
}

export interface PointQuery extends CollectPageQuery {
  sourceId?: string | undefined
  status?: CollectPointStatus | undefined
}

export interface SourceQuery extends CollectPageQuery {
  protocol?: string | undefined
  isEnabled?: boolean | undefined
}

export interface BrowsePageQuery {
  limit?: number
  continuationToken?: string
}

function onPlatform(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: PLATFORM_BASE_URL }
}

function idempotent(key: string): Record<'Idempotency-Key', string> {
  return { 'Idempotency-Key': key }
}

/* ---------------- 数据源 ---------------- */

/** 分页列出数据源，每行带采集运行态。 */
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

export async function getSource(
  sourceId: string,
  signal?: AbortSignal,
): Promise<CollectSource> {
  return await requestData<CollectSource>(
    `/collect-sources/${sourceId}`,
    onPlatform({ signal }),
  )
}

/** 发现端点公开证书供配置员核验。 */
export async function discoverOpcuaCertificate(
  endpoint: string,
  signal: AbortSignal,
): Promise<CollectCertificateDiscovery> {
  return await requestData<CollectCertificateDiscovery>(
    '/collect-sources:discover-certificate',
    onPlatform({ method: 'POST', body: { endpoint }, signal }),
  )
}

/** 读取当前采集器已有的客户端证书。@param signal 取消信号 */
export function readOpcuaClientCertificate(
  signal: AbortSignal,
): Promise<CollectClientCertificate | null> {
  return request<CollectClientCertificate>(
    '/collect-sources:read-client-certificate',
    onPlatform({ method: 'POST', signal }),
  )
}

/** 在没有客户端身份时创建。@param signal 取消信号 */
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

/** 更换用户确认过的证书。@param fingerprint 原证书指纹 @param signal 取消信号 */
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

export async function createSource(
  input: CollectSourceCreateInput,
  key: string = newIdempotencyKey(),
): Promise<CollectSource> {
  return await requestData<CollectSource>(
    '/collect-sources',
    onPlatform({ method: 'POST', body: input, headers: idempotent(key) }),
  )
}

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
 * 删数据源。⚠ 下面还有点位时后端 409——不级联删，点位要一条条过绑定检查。
 * `force` 显式跳过守卫：点位随外键 CASCADE 一起删，仍绑着它们的大屏引用
 * 就此失效——调用方要在二次确认里把这句话说出来。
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

/** 连通性测试。⚠ 连不上也是 200，结论在 `is_reachable` 里。 */
export async function testSource(
  sourceId: string,
): Promise<CollectConnectivity> {
  return await requestData<CollectConnectivity>(
    `/collect-sources/${sourceId}:test`,
    onPlatform({ method: 'POST' }),
  )
}

/**
 * 浏览地址空间的一层。
 * @param sourceId 数据源
 * @param parent 从哪个节点往下走；不给表示从根开始
 * @param signal 取消信号；连续展开节点时用它掐掉在途请求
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
 * 一次收齐一棵子树：勾上层节点时用。
 *
 * ⚠ 递归在**采集侧**做，不由这里逐层拉：逐层拉一个几百节点的通道就是几百个
 * 串行请求，每一个都要过一遍边缘、总线与设备，而现场看到的只是界面卡住。
 * ⚠ 结果是**平铺**的，每一项带 `parent`，由调用方拼回层级。
 * ⚠ 采集侧有刹车：`is_truncated` 为真时只收到了一部分，界面必须说出来。
 * @param sourceId 数据源
 * @param parent 从哪个节点往下收；不给表示从根开始
 * @param signal 取消信号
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

/* ---------------- 点位 ---------------- */

/**
 * 分页找点位。
 * @param query 数据源、关键字、运行状态与分页
 * @param signal 取消信号；连续输入关键字时用它掐掉在途请求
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
 * 批量建点。一批只对一个数据源，单批上限 `COLLECT_POINT_BATCH_MAX`。
 * ⚠ 整批原子：一条编码撞了就整批 409，不会「一半成功一半失败」。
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

/** 按编码导入，缺省字段保留；每批使用独立幂等键。 */
export async function importPoints(
  input: CollectPointImportInput,
  key: string = newIdempotencyKey(),
): Promise<CollectPointImportResult> {
  return await requestData<CollectPointImportResult>(
    '/collect-points:import',
    onPlatform({ method: 'POST', body: input, headers: idempotent(key) }),
  )
}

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
 * 删点位。⚠ 被大屏绑着时后端 409 并列出那些大屏。
 * `force` 显式跳过绑定守卫：仍绑着它的大屏槽会静默失去数据源——
 * 调用方要在二次确认里把这句话说出来。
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
 * 批量删点。⚠ 整批全删或全不删：这批里有一个被大屏绑着，后端就 409 并点名
 * 那几个，一个都不删。
 * `force` 显式跳过绑定守卫：仍绑着它们的大屏槽会静默失去数据源——
 * 调用方要在二次确认里把这句话说出来。
 * ⚠ 单批上限 `COLLECT_POINT_DELETE_BATCH_MAX`，超了后端 400。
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
 * 下发写值。
 * ⚠ 幂等键**必填**：写超时不代表没写成功，盲目重试可能向 PLC 下发两次。
 * ⚠ 调用方失败后不许自动重试，只能由人拿着同一个键再来一次。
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
