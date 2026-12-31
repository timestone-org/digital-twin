/** @fileoverview 知识库、来源、文档上传与管理、检索及受保护文件读取的接口封装。 */
import type {
  KnowledgeBase as KnowledgeBaseWire,
  KnowledgeBaseMetadataPatch,
  KnowledgeCapability as KnowledgeCapabilityWire,
  KnowledgeDocument as KnowledgeDocumentWire,
  KnowledgeSearchResult as KnowledgeSearchResultWire,
  KnowledgeSource as KnowledgeSourceWire,
  KnowledgeSourceMetadataPatch,
  KnowledgeSyncResult,
  KnowledgeUploadTicket as KnowledgeUploadTicketWire,
  Page,
  PlatformSourceConfig as PlatformSourceWireConfig,
  PlatformSourcePreview,
} from '@dt/contracts'

import { request, requestBytes, requestData } from './client'
import { onKnowledge } from './helpers'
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

const BASES = '/knowledge-bases' // 知识库资源路径前缀
const DOCUMENTS = '/documents' // 文档资源路径前缀
const SOURCES = '/sources' // 来源资源路径前缀
const DEFAULT_DOCUMENT_PAGE_SIZE = 20 // 文档列表默认每页条数
const KNOWLEDGE_LONG_ACTION_TIMEOUT_MS = 190_000 // 检索与来源同步超时毫秒数

/**
 * 读取当前部署的知识库能力配置。
 * @param signal 请求中止信号
 */
export async function readCapability(
  signal?: AbortSignal,
): Promise<KnowledgeCapability> {
  return toCapability(
    await requestData<KnowledgeCapabilityWire>(
      '/capabilities',
      onKnowledge({ signal }),
    ),
  )
}

/**
 * 顺序读取全部知识库列表。
 * @param signal 请求中止信号
 */
export async function listBases(
  signal?: AbortSignal,
): Promise<KnowledgeBase[]> {
  const size = 100
  const rows = new Map<string, KnowledgeBase>()
  let pages = 1
  for (let page = 1; page <= pages; page += 1) {
    signal?.throwIfAborted()
    const result = await requestData<Page<KnowledgeBaseWire>>(
      BASES,
      onKnowledge({ query: { page, size }, signal }),
    )
    signal?.throwIfAborted()
    const items = result.items.map(toBase)
    if (page === 1) pages = Math.max(1, Math.ceil(result.total / size))
    if (items.length === 0 && (page !== 1 || result.total !== 0)) {
      throw new Error('知识库分页为空，请刷新重试')
    }
    for (const base of items) {
      if (!rows.has(base.id)) rows.set(base.id, base)
    }
  }
  return [...rows.values()]
}

/**
 * 读取指定知识库详情。
 * @param baseId 知识库标识
 * @param signal 请求中止信号
 */
export async function readBase(
  baseId: string,
  signal?: AbortSignal,
): Promise<KnowledgeBase> {
  return toBase(
    await requestData<KnowledgeBaseWire>(
      `${BASES}/${encodeURIComponent(baseId)}`,
      onKnowledge({ signal }),
    ),
  )
}

/**
 * 修改知识库名称或描述。
 * @param baseId 知识库标识
 * @param changes 实际修改的字段
 */
export async function updateBaseMetadata(
  baseId: string,
  changes: KnowledgeBaseMetadataPatch,
): Promise<KnowledgeBase> {
  return toBase(
    await requestData<KnowledgeBaseWire>(
      `${BASES}/${encodeURIComponent(baseId)}`,
      onKnowledge({ method: 'PATCH', body: changes }),
    ),
  )
}

/**
 * 创建新的知识库。
 * @param name 知识库名称
 * @param description 知识库描述
 * @param strategy 检索策略
 */
export async function createBase(
  name: string,
  description: string,
  strategy: string,
): Promise<KnowledgeBase> {
  return toBase(
    await requestData<KnowledgeBaseWire>(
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
 * 删除指定知识库及其关联数据。
 * @param baseId 知识库标识
 */
export async function deleteBase(baseId: string): Promise<void> {
  await request<null>(`${BASES}/${baseId}`, onKnowledge({ method: 'DELETE' }))
}

/**
 * 列出指定知识库下的来源列表。
 * @param baseId 知识库标识
 * @param signal 请求中止信号
 */
export async function listSources(
  baseId: string,
  signal?: AbortSignal,
): Promise<KnowledgeSource[]> {
  const rows = await requestData<KnowledgeSourceWire[]>(
    `${BASES}/${baseId}/sources`,
    onKnowledge({ signal }),
  )
  return rows.map(toSource)
}

/** 已注册平台来源的配置结构。 */
export type PlatformSourceConfig = Required<PlatformSourceWireConfig>

/**
 * 试读平台来源配置的一条样例。
 * @param baseId 知识库标识
 * @param config 平台来源配置
 * @param signal 请求中止信号
 */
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

/**
 * 为指定知识库添加平台来源。
 * @param baseId 知识库标识
 * @param body 来源创建参数
 */
export async function createSource(
  baseId: string,
  body: { kind: 'platform'; name: string; config: PlatformSourceConfig },
): Promise<KnowledgeSource> {
  return toSource(
    await requestData<KnowledgeSourceWire>(
      `${BASES}/${baseId}/sources`,
      onKnowledge({ method: 'POST', body }),
    ),
  )
}

/**
 * 更新平台来源的部分配置。
 * @param sourceId 来源标识
 * @param changes 实际修改的字段
 */
export async function updateSourceMetadata(
  sourceId: string,
  changes: KnowledgeSourceMetadataPatch,
): Promise<KnowledgeSource> {
  return toSource(
    await requestData<KnowledgeSourceWire>(
      `${SOURCES}/${encodeURIComponent(sourceId)}`,
      onKnowledge({ method: 'PATCH', body: changes }),
    ),
  )
}

/**
 * 解除来源同步并保留已有资料。
 * @param sourceId 来源标识
 */
export async function detachSource(sourceId: string): Promise<void> {
  await request<null>(
    `${SOURCES}/${encodeURIComponent(sourceId)}`,
    onKnowledge({ method: 'DELETE' }),
  )
}

/**
 * 触发一次来源同步并返回同步统计结果。
 * @param sourceId 来源标识
 */
export async function syncSource(sourceId: string): Promise<{
  registered: number
  skipped: number
  hasMore: boolean
}> {
  const made = await requestData<KnowledgeSyncResult>(
    `${SOURCES}/${sourceId}:sync`,
    onKnowledge({
      method: 'POST',
      timeoutMs: KNOWLEDGE_LONG_ACTION_TIMEOUT_MS,
    }),
  )
  return {
    registered: made.registered,
    skipped: made.skipped,
    hasMore: made.has_more,
  }
}

/** 文档列表分页查询参数。 */
export interface KnowledgeDocumentQuery {
  page?: number | undefined
  size?: number | undefined
}

/**
 * 分页列出指定知识库下的文档。
 * @param baseId 知识库标识
 * @param query 页码与每页条数参数
 * @param signal 请求中止信号
 */
export async function listDocuments(
  baseId: string,
  query: KnowledgeDocumentQuery = {},
  signal?: AbortSignal,
): Promise<Page<KnowledgeDocument>> {
  const page = await requestData<Page<KnowledgeDocumentWire>>(
    DOCUMENTS,
    onKnowledge({
      query: {
        base_id: baseId,
        page: query.page ?? 1,
        size: query.size ?? DEFAULT_DOCUMENT_PAGE_SIZE,
      },
      signal,
    }),
  )
  return {
    items: page.items.map(toDocument),
    page: page.page,
    size: page.size,
    total: page.total,
  }
}

/**
 * 上传并登记一份知识库文档。
 * @param baseId 目标知识库标识
 * @param file 待上传文件
 * @param options 取消信号与进度回调选项
 */
export async function uploadDocument(
  baseId: string,
  file: File,
  options: UploadOptions = {},
): Promise<KnowledgeDocument> {
  const ticket = toUploadTicket(
    await requestData<KnowledgeUploadTicketWire>(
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
    await requestData<KnowledgeDocumentWire>(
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
 * 重新解析指定文档。
 * @param documentId 文档标识
 */
export async function reparseDocument(
  documentId: string,
): Promise<KnowledgeDocument> {
  return toDocument(
    await requestData<KnowledgeDocumentWire>(
      `${DOCUMENTS}/${documentId}:reparse`,
      onKnowledge({ method: 'POST' }),
    ),
  )
}

/**
 * 删除指定文档及其关联数据。
 * @param documentId 文档标识
 */
export async function deleteDocument(documentId: string): Promise<void> {
  await request<null>(
    `${DOCUMENTS}/${documentId}`,
    onKnowledge({ method: 'DELETE' }),
  )
}

/**
 * 在指定知识库内执行检索。
 * @param baseId 知识库标识
 * @param query 检索词
 * @param strategy 检索策略
 * @param signal 请求中止信号
 */
export async function searchBase(
  baseId: string,
  query: string,
  strategy = '',
  signal?: AbortSignal,
): Promise<KnowledgeSearchResult> {
  return toSearchResult(
    await requestData<KnowledgeSearchResultWire>(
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
 * 读取文档中指定图片的二进制内容。
 * @param documentId 文档标识
 * @param figureId 图片标识
 * @param signal 请求中止信号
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
 * 读取文档原件的二进制内容。
 * @param documentId 文档标识
 * @param signal 请求中止信号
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
 * 读取文档的页面预览内容。
 * @param documentId 文档标识
 * @param signal 请求中止信号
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
