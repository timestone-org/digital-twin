/**
 * @fileoverview 知识库面的接口封装：库、来源、文档直传三步、检索。
 *
 * ⚠ 直传的第二步**不经过本站 API**：浏览器拿着签好的表单直接 POST 到对象存储。
 * 让字节穿过 API 进程的话，一个几百 MB 的手册会把一个 worker 占住几十秒。
 * ⚠ 路径写**相对知识库前缀**的那一段，前缀由 `onKnowledge` 铺进 `baseUrl`：
 * 把整条 `/api/v1/knowledge/...` 当 path 传，客户端会再拼一次缺省的 auth 前缀，
 * 拿回来的是一个 403 的 HTML 页，前端只说得出「服务端响应格式异常」。
 */
import type {
  KnowledgeBaseMetadataPatch,
  KnowledgeSourceMetadataPatch,
  PlatformSourceConfig as PlatformSourceWireConfig,
  PlatformSourcePreview,
} from '@dt/contracts'
import type { Page } from '@dt/contracts'

import { KNOWLEDGE_BASE_URL } from '@/config/app'
import { request, requestBytes, requestData } from './client'
import type { RequestOptions } from './client'
import { postUploadForm } from './upload'
import type { UploadOptions } from './upload'
import {
  toBase,
  toCapability,
  toDocument,
  toSearchResult,
  toSource,
  toUploadTicket,
} from './knowledgeWire'
import type {
  KnowledgeBase,
  KnowledgeCapability,
  KnowledgeDocument,
  KnowledgeSearchResult,
  KnowledgeSource,
} from './knowledgeWire'

export type {
  KnowledgeBase,
  KnowledgeCapability,
  KnowledgeDocument,
  KnowledgeHit,
  KnowledgeIndexLanes,
  KnowledgeRerankLane,
  KnowledgeSearchResult,
  KnowledgeSource,
  KnowledgeUploadTicket,
} from './knowledgeWire'

const BASES = '/knowledge-bases'
const DOCUMENTS = '/documents'
const SOURCES = '/sources'
// ⚠ 必须长于边缘 180s proxy_read_timeout，避免检索与来源同步先于网关被前端掐断
const KNOWLEDGE_LONG_ACTION_TIMEOUT_MS = 190_000

function onKnowledge(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: KNOWLEDGE_BASE_URL }
}

interface PageWire {
  items?: unknown
}

function itemsOf(value: unknown): unknown[] {
  const page = value as PageWire
  return Array.isArray(page.items) ? page.items : []
}

/** 这套部署此刻的知识库能力。 */
export async function readCapability(
  signal?: AbortSignal,
): Promise<KnowledgeCapability> {
  return toCapability(
    await requestData<unknown>('/capabilities', onKnowledge({ signal })),
  )
}

/** 顺序读取有限知识库列表的全部页，同一次中止信号贯穿各页。 */
export async function listBases(
  signal?: AbortSignal,
): Promise<KnowledgeBase[]> {
  const size = 100
  const rows = new Map<string, KnowledgeBase>()
  let pages = 1
  for (let page = 1; page <= pages; page += 1) {
    signal?.throwIfAborted()
    const result = await requestData<Page<unknown>>(
      BASES,
      onKnowledge({ query: { page, size }, signal }),
    )
    signal?.throwIfAborted()
    const items = itemsOf(result).map(toBase)
    if (page === 1) pages = basePageCount(result.total, size)
    if (items.length === 0 && (page !== 1 || result.total !== 0)) {
      throw new Error('知识库分页为空，请刷新重试')
    }
    for (const base of items) {
      if (!rows.has(base.id)) rows.set(base.id, base)
    }
  }
  return [...rows.values()]
}

function basePageCount(total: unknown, size: number): number {
  if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) {
    throw new Error('知识库分页总数异常，请刷新重试')
  }
  return Math.max(1, Math.ceil(total / size))
}

/** 读取一个知识库及其真实文档数。 */
export async function readBase(
  baseId: string,
  signal?: AbortSignal,
): Promise<KnowledgeBase> {
  return toBase(
    await requestData<unknown>(
      `${BASES}/${encodeURIComponent(baseId)}`,
      onKnowledge({ signal }),
    ),
  )
}

/** 修改知识库名或描述。
 * @param baseId 知识库标识
 * @param changes 实际修改的字段
 */
export async function updateBaseMetadata(
  baseId: string,
  changes: KnowledgeBaseMetadataPatch,
): Promise<KnowledgeBase> {
  return toBase(
    await requestData<unknown>(
      `${BASES}/${encodeURIComponent(baseId)}`,
      onKnowledge({ method: 'PATCH', body: changes }),
    ),
  )
}

/** 建一个知识库。 */
export async function createBase(
  name: string,
  description: string,
  strategy: string,
): Promise<KnowledgeBase> {
  return toBase(
    await requestData<unknown>(
      BASES,
      onKnowledge({
        method: 'POST',
        body: {
          name,
          description,
          retrieval_strategy: strategy,
        },
      }),
    ),
  )
}

/**
 * 删一个知识库。它名下的文档、块与原件一起没。
 *
 * ⚠ 走 `request` 而不是 `requestData`：204 没有响应体，而后者见 null 就抛
 * 「服务端未返回数据」——一次**成功**的删除会被读成失败。
 */
export async function deleteBase(baseId: string): Promise<void> {
  await request<unknown>(
    `${BASES}/${baseId}`,
    onKnowledge({ method: 'DELETE' }),
  )
}

/** 一个库下的来源。 */
export async function listSources(
  baseId: string,
  signal?: AbortSignal,
): Promise<KnowledgeSource[]> {
  const rows = await requestData<unknown[]>(
    `${BASES}/${baseId}/sources`,
    onKnowledge({ signal }),
  )
  return rows.map(toSource)
}

/** 已注册平台来源的配置；不存调用者凭据。 */
export type PlatformSourceConfig = Required<PlatformSourceWireConfig>

/** 用当前账号试读来源配置的一条样例。 */
export async function previewPlatformSource(
  baseId: string,
  config: PlatformSourceConfig,
  signal: AbortSignal,
): Promise<PlatformSourcePreview> {
  return requestData<PlatformSourcePreview>(
    `${BASES}/${encodeURIComponent(baseId)}/sources:preview`,
    onKnowledge({ method: 'POST', body: config, signal }),
  )
}

/** 给库添加已注册的平台来源。 */
export async function createSource(
  baseId: string,
  body: { kind: 'platform'; name: string; config: PlatformSourceConfig },
): Promise<KnowledgeSource> {
  return toSource(
    await requestData<unknown>(
      `${BASES}/${baseId}/sources`,
      onKnowledge({ method: 'POST', body }),
    ),
  )
}

/** 保存平台来源的部分配置。
 * @param sourceId 来源标识
 * @param changes 实际修改的字段
 */
export async function updateSourceMetadata(
  sourceId: string,
  changes: KnowledgeSourceMetadataPatch,
): Promise<KnowledgeSource> {
  return toSource(
    await requestData<unknown>(
      `${SOURCES}/${encodeURIComponent(sourceId)}`,
      onKnowledge({ method: 'PATCH', body: changes }),
    ),
  )
}

/** 停止来源同步并保留资料。
 * @param sourceId 来源标识
 */
export async function detachSource(sourceId: string): Promise<void> {
  await request<unknown>(
    `${SOURCES}/${encodeURIComponent(sourceId)}`,
    onKnowledge({ method: 'DELETE' }),
  )
}

/** 跑一次来源同步。回这一次登记了几条、跳过几条、还有没有更多。 */
export async function syncSource(sourceId: string): Promise<{
  registered: number
  skipped: number
  hasMore: boolean
}> {
  const made = await requestData<{
    registered?: number
    skipped?: number
    has_more?: boolean
  }>(
    `${SOURCES}/${sourceId}:sync`,
    onKnowledge({
      method: 'POST',
      timeoutMs: KNOWLEDGE_LONG_ACTION_TIMEOUT_MS,
    }),
  )
  return {
    registered: made.registered ?? 0,
    skipped: made.skipped ?? 0,
    hasMore: made.has_more === true,
  }
}

/**
 * 列一个库下的文档。
 * @param baseId 哪个库
 * @param signal 换库时用来中止上一次；不给即不可中止
 */
export async function listDocuments(
  baseId: string,
  signal?: AbortSignal,
): Promise<KnowledgeDocument[]> {
  const page = await requestData<unknown>(
    DOCUMENTS,
    onKnowledge({ query: { base_id: baseId, page: 1, size: 200 }, signal }),
  )
  return itemsOf(page).map(toDocument)
}

/**
 * 传一份文档：签凭证 → 浏览器直传 → 登记。
 *
 * ⚠ 三步缺一不可，而且**签凭证那一步不落行**：没传成的文档不会在库里留下
 * 半条记录，界面上也就不会出现一份永远停在「待处理」的鬼影。
 * @param baseId 传进哪个库
 * @param file 用户选的文件
 * @param options 取消信号与进度回调
 */
export async function uploadDocument(
  baseId: string,
  file: File,
  options: UploadOptions = {},
): Promise<KnowledgeDocument> {
  const ticket = toUploadTicket(
    await requestData<unknown>(
      `${DOCUMENTS}:upload-ticket`,
      onKnowledge({
        method: 'POST',
        query: { base_id: baseId },
        body: {
          filename: file.name,
          content_type: file.type,
          size_bytes: file.size,
        },
      }),
    ),
  )
  await postUploadForm(ticket.url, ticket.fields, file, options)
  return toDocument(
    await requestData<unknown>(
      DOCUMENTS,
      onKnowledge({
        method: 'POST',
        query: { base_id: baseId },
        body: { document_id: ticket.documentId, filename: file.name },
      }),
    ),
  )
}

/**
 * 重新解析一份文档。
 * ⚠ 这是这条链路上**唯一**的重试入口，而且它由人按：一份解不动的文档自动
 * 重试一万次也解不动，只会把后台占满。
 */
export async function reparseDocument(
  documentId: string,
): Promise<KnowledgeDocument> {
  return toDocument(
    await requestData<unknown>(
      `${DOCUMENTS}/${documentId}:reparse`,
      onKnowledge({ method: 'POST' }),
    ),
  )
}

/** 删一份文档。它的块与原件一起没。⚠ 同上走 `request`：204 没有响应体。 */
export async function deleteDocument(documentId: string): Promise<void> {
  await request<unknown>(
    `${DOCUMENTS}/${documentId}`,
    onKnowledge({ method: 'DELETE' }),
  )
}

/** 在一个库里检索。 */
export async function searchBase(
  baseId: string,
  query: string,
  strategy = '',
  signal?: AbortSignal,
): Promise<KnowledgeSearchResult> {
  return toSearchResult(
    await requestData<unknown>(
      `${BASES}/${baseId}:search`,
      onKnowledge({
        method: 'POST',
        body: { query, limit: 8, strategy },
        timeoutMs: KNOWLEDGE_LONG_ACTION_TIMEOUT_MS,
        signal,
      }),
    ),
  )
}

/**
 * 取一张图的字节。
 *
 * ⚠ **不能把这条地址直接写进 `<img src>`**：浏览器给图片请求带不上
 * `Authorization`，而这条路要认人（知识库的图不匿名可读，与素材那条 `/oss/`
 * 不同）。写进 src 的表现是整张图 401、界面上一个碎图标，且不报任何错。
 *
 * @param documentId 图属于哪份文档
 * @param figureId 图 id
 * @param signal 中止信号，调用方卸载时必须 abort
 */
export async function readFigureBytes(
  documentId: string,
  figureId: string,
  signal?: AbortSignal,
): Promise<Blob> {
  return await requestBytes(
    `${DOCUMENTS}/${documentId}/figures/${figureId}`,
    onKnowledge(signal ? { signal } : {}),
  )
}

/**
 * 取一份文档原件的字节，供页面里预览与下载。
 *
 * ⚠ 与图那条同源，**不能把这条地址直接写进 `<img src>` 或 `<iframe src>`**：
 * 浏览器给这类子资源请求带不上 `Authorization`，而知识库的原件要认人。
 * 写进 src 的表现是一个空白框，且不报任何错。
 *
 * ⚠ 也**不走预签名 URL**：预签名一旦生成就是一条「谁拿到谁能看」的链接，
 * 而知识库里可能有涉密图纸。
 *
 * @param documentId 哪份文档
 * @param signal 中止信号，调用方卸载时必须 abort
 */
export async function readDocumentRaw(
  documentId: string,
  signal?: AbortSignal,
): Promise<Blob> {
  return await requestBytes(
    `${DOCUMENTS}/${documentId}/raw`,
    onKnowledge(signal ? { signal } : {}),
  )
}

/**
 * 取 PDF 或 DOCX 的页面预览。DOCX 优先返回派生 PDF。
 * @param documentId 哪份文档
 * @param signal 中止信号，调用方卸载时必须 abort
 */
export async function readDocumentPreview(
  documentId: string,
  signal?: AbortSignal,
): Promise<Blob> {
  return await requestBytes(
    `${DOCUMENTS}/${documentId}/preview`,
    onKnowledge(signal ? { signal } : {}),
  )
}
