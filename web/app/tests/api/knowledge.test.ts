/** @fileoverview 知识库接口的路径前缀、上传流程与分页单元测试。 */
import type {
  KnowledgeBase as KnowledgeBaseWire,
  KnowledgeCapability as KnowledgeCapabilityWire,
  KnowledgeDocument as KnowledgeDocumentWire,
  KnowledgeSearchResult as KnowledgeSearchResultWire,
  KnowledgeSource as KnowledgeSourceWire,
  KnowledgeUploadTicket as KnowledgeUploadTicketWire,
} from '@dt/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as client from '@/api/client'
import * as knowledge from '@/api/knowledge'
import * as upload from '@/api/upload'

const KNOWLEDGE_PREFIX = '/api/v1/knowledge' // 知识库服务请求前缀

let requestData: ReturnType<typeof vi.fn<typeof client.requestData>>
let request: ReturnType<typeof vi.fn<typeof client.request>>
let requestBytes: ReturnType<typeof vi.fn<typeof client.requestBytes>>
let postUploadForm: ReturnType<typeof vi.fn<typeof upload.postUploadForm>>

// 示例知识库响应数据
const BASE_WIRE: KnowledgeBaseWire = {
  id: 'b1',
  name: '运维手册',
  description: '',
  retrieval_strategy: 'hybrid',
  embedding_model: 'text-embedding-3-small',
  dimensions: 1536,
  owner_id: 'u1',
  document_count: 3,
  created_at: '2026-09-01T00:00:00.000Z',
  updated_at: '2026-09-01T00:00:00.000Z',
}

// 示例文档响应数据
const DOCUMENT_WIRE: KnowledgeDocumentWire = {
  id: 'd1',
  base_id: 'b1',
  source_id: 's1',
  title: '一号机组.docx',
  media_type:
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  status: 'ready',
  failure_reason: '',
  chunk_count: 12,
  byte_size: 2048,
  has_raw: true,
  created_at: '2026-09-01T00:00:00.000Z',
  ready_at: '2026-09-01T00:01:00.000Z',
}

// 示例直传凭证响应数据
const TICKET_WIRE: KnowledgeUploadTicketWire = {
  document_id: 'd1',
  url: '/oss/',
  fields: { key: 'staging/kb/d1', policy: 'p', signature: 's' },
  object_key: 'staging/kb/d1',
  expires_seconds: 900,
}

// 示例来源响应数据
const SOURCE_WIRE: KnowledgeSourceWire = {
  id: 's1',
  base_id: 'b1',
  kind: 'platform',
  can_change_identity: true,
  name: '台账',
  config: { path: '/api/v1/platform/tables' },
  last_synced_at: null,
  last_error: '',
  created_at: '2026-09-01T00:00:00.000Z',
}

// 示例能力响应数据
const CAPABILITY_WIRE: KnowledgeCapabilityWire = {
  supports_base_metadata: true,
  is_embedding_enabled: true,
  is_model_enabled: true,
  is_asr_enabled: false,
  strategies: ['naive'],
  ready_strategies: ['naive'],
  source_kinds: ['upload', 'platform'],
  accepted_suffixes: ['.md'],
  parsing: {
    local_backends: ['markitdown'],
    external_backends: [],
    reason: '',
  },
  index: { vector: 'pgvector', keyword: 'trgm', reason: '' },
  rerank: { is_enabled: false, model: '', reason: '' },
}

// 示例空检索响应数据
const EMPTY_SEARCH_WIRE: KnowledgeSearchResultWire = {
  hits: [],
  strategy: 'hybrid',
  rounds: 1,
  is_complete: true,
  note: '',
}

beforeEach(() => {
  requestData = vi
    .fn<typeof client.requestData>()
    .mockResolvedValue({ items: [], page: 1, size: 100, total: 0 })
  request = vi.fn<typeof client.request>().mockResolvedValue(null)
  requestBytes = vi
    .fn<typeof client.requestBytes>()
    .mockResolvedValue(new Blob(['x']))
  postUploadForm = vi
    .fn<typeof upload.postUploadForm>()
    .mockResolvedValue(undefined)
  vi.spyOn(client, 'requestData').mockImplementation(requestData)
  vi.spyOn(client, 'request').mockImplementation(request)
  vi.spyOn(client, 'requestBytes').mockImplementation(requestBytes)
  vi.spyOn(upload, 'postUploadForm').mockImplementation(postUploadForm)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 读取指定序号的请求调用路径与选项。
 * @param spy 需要检查的请求替身
 * @param index 调用序号
 */
function callAt(
  spy: ReturnType<typeof vi.fn>,
  index: number,
): [string, Record<string, unknown>] {
  const args = spy.mock.calls[index]
  return [args?.[0] as string, (args?.[1] ?? {}) as Record<string, unknown>]
}

/**
 * 读取最近一次请求调用的路径与选项。
 * @param spy 需要检查的请求替身
 */
function lastCall(
  spy: ReturnType<typeof vi.fn>,
): [string, Record<string, unknown>] {
  return callAt(spy, spy.mock.calls.length - 1)
}

/** 知识库接口前缀测试。 */
describe('知识库面的前缀', () => {
  /** 验证能力、列表与创建接口使用知识库前缀。 */
  it('能力、列库、建库都打在 knowledge 前缀上', async () => {
    requestData.mockResolvedValue(CAPABILITY_WIRE)
    await knowledge.readCapability()
    expect(lastCall(requestData)[0]).toBe('/capabilities')
    expect(lastCall(requestData)[1].baseUrl).toBe(KNOWLEDGE_PREFIX)

    requestData.mockResolvedValue({
      items: [BASE_WIRE],
      page: 1,
      size: 100,
      total: 1,
    })
    await knowledge.listBases()
    expect(lastCall(requestData)[0]).toBe('/knowledge-bases')
    expect(lastCall(requestData)[1].baseUrl).toBe(KNOWLEDGE_PREFIX)

    requestData.mockResolvedValue(BASE_WIRE)
    await knowledge.createBase('运维手册', '', 'hybrid')
    expect(lastCall(requestData)[1].method).toBe('POST')
    expect(lastCall(requestData)[1].baseUrl).toBe(KNOWLEDGE_PREFIX)
  })

  /** 验证来源、同步、文档、重解析与检索接口使用知识库前缀。 */
  it('来源、同步、文档、重解析、检索也都在 knowledge 前缀上', async () => {
    requestData.mockResolvedValue(BASE_WIRE)
    const updated = await knowledge.updateBaseMetadata('b/1', {
      description: '',
    })
    expect(lastCall(requestData)[0]).toBe('/knowledge-bases/b%2F1')
    expect(lastCall(requestData)[1]).toMatchObject({
      method: 'PATCH',
      body: { description: '' },
    })
    expect(updated.id).toBe('b1')

    requestData.mockResolvedValue([SOURCE_WIRE])
    const sources = await knowledge.listSources('b1')
    expect(lastCall(requestData)[0]).toBe('/knowledge-bases/b1/sources')
    expect(lastCall(requestData)[1].baseUrl).toBe(KNOWLEDGE_PREFIX)
    expect(sources[0]?.id).toBe('s1')

    requestData.mockResolvedValue(SOURCE_WIRE)
    const patchedSource = await knowledge.updateSourceMetadata('s/1', {
      name: '新台账',
    })
    expect(lastCall(requestData)[0]).toBe('/sources/s%2F1')
    expect(lastCall(requestData)[1]).toMatchObject({
      baseUrl: KNOWLEDGE_PREFIX,
      method: 'PATCH',
      body: { name: '新台账' },
    })
    expect(patchedSource.id).toBe('s1')

    requestData.mockResolvedValue({ registered: 2, skipped: 1, has_more: true })
    const synced = await knowledge.syncSource('s1')
    expect(lastCall(requestData)[0]).toBe('/sources/s1:sync')
    expect(lastCall(requestData)[1].timeoutMs).toBe(190_000)
    expect(synced).toEqual({ registered: 2, skipped: 1, hasMore: true })

    requestData.mockResolvedValue({
      items: [DOCUMENT_WIRE],
      page: 1,
      size: 20,
      total: 1,
    })
    const documents = await knowledge.listDocuments('b1')
    expect(lastCall(requestData)[0]).toBe('/documents')
    expect(lastCall(requestData)[1].baseUrl).toBe(KNOWLEDGE_PREFIX)
    expect(documents.total).toBe(1)

    requestData.mockResolvedValue(DOCUMENT_WIRE)
    await knowledge.reparseDocument('d1')
    expect(lastCall(requestData)[0]).toBe('/documents/d1:reparse')

    requestData.mockResolvedValue(EMPTY_SEARCH_WIRE)
    await knowledge.searchBase('b1', '锅炉')
    expect(lastCall(requestData)[0]).toBe('/knowledge-bases/b1:search')
    expect(lastCall(requestData)[1].baseUrl).toBe(KNOWLEDGE_PREFIX)
    expect(lastCall(requestData)[1].timeoutMs).toBe(190_000)
  })
})

/** 单库读取与检索取消测试。 */
describe('检索取消', () => {
  /** 验证单库读取返回值与取消信号透传。 */
  it('单库读取使用既有知识库GET，返回真实文档数并透传取消信号', async () => {
    const signal = new AbortController().signal
    requestData.mockResolvedValue(BASE_WIRE)

    const base = await knowledge.readBase('b1', signal)

    expect(base.documentCount).toBe(3)
    expect(lastCall(requestData)).toEqual([
      '/knowledge-bases/b1',
      { baseUrl: KNOWLEDGE_PREFIX, signal },
    ])
  })

  /** 验证检索请求透传取消信号并保留策略参数。 */
  it('检索透传取消信号，保留原请求路径与策略', async () => {
    const controller = new AbortController()
    requestData.mockResolvedValue(EMPTY_SEARCH_WIRE)
    await knowledge.searchBase('b1', '锅炉', 'hybrid', controller.signal)
    expect(lastCall(requestData)).toEqual([
      '/knowledge-bases/b1:search',
      expect.objectContaining({
        baseUrl: KNOWLEDGE_PREFIX,
        method: 'POST',
        body: { query: '锅炉', limit: 8, strategy: 'hybrid' },
        signal: controller.signal,
      }),
    ])
  })
})

/** 无响应体删除接口测试。 */
describe('无响应体删除端点', () => {
  /** 验证删除知识库使用无响应体请求入口。 */
  it('删库走 request 而不是 requestData', async () => {
    await knowledge.deleteBase('b1')

    expect(requestData).not.toHaveBeenCalled()
    expect(lastCall(request)[0]).toBe('/knowledge-bases/b1')
    expect(lastCall(request)[1].method).toBe('DELETE')
    expect(lastCall(request)[1].baseUrl).toBe(KNOWLEDGE_PREFIX)
  })

  /** 验证删除文档使用无响应体请求入口。 */
  it('删文档同理', async () => {
    await knowledge.deleteDocument('d1')

    expect(requestData).not.toHaveBeenCalled()
    expect(lastCall(request)[0]).toBe('/documents/d1')
    expect(lastCall(request)[1].method).toBe('DELETE')
  })

  /** 验证解绑来源使用无响应体请求入口并编码来源标识。 */
  it('解绑来源走 request 并编码路径参数', async () => {
    await knowledge.detachSource('s/1')

    expect(requestData).not.toHaveBeenCalled()
    expect(lastCall(request)[0]).toBe('/sources/s%2F1')
    expect(lastCall(request)[1].method).toBe('DELETE')
    expect(lastCall(request)[1].baseUrl).toBe(KNOWLEDGE_PREFIX)
  })
})

/** 文档直传流程测试。 */
describe('直传三步', () => {
  /** 验证文档上传依次完成签发凭证、直传文件与登记。 */
  it('先签凭证、再直传对象存储、最后才登记', async () => {
    requestData
      .mockResolvedValueOnce(TICKET_WIRE)
      .mockResolvedValueOnce(DOCUMENT_WIRE)
    const file = new File(['x'], '一号机组.docx', {
      type:
        'application/vnd.openxmlformats-officedocument' +
        '.wordprocessingml.document',
    })

    const made = await knowledge.uploadDocument('b1', file)

    expect(callAt(requestData, 0)[0]).toBe('/documents:upload-ticket')
    expect(postUploadForm).toHaveBeenCalledWith(
      '/oss/',
      TICKET_WIRE.fields,
      file,
      {},
    )
    expect(callAt(requestData, 1)[0]).toBe('/documents')
    expect(made.id).toBe('d1')
  })

  /** 验证登记请求携带凭证返回的文档标识。 */
  it('登记那一步带上凭证给的 document_id', async () => {
    requestData
      .mockResolvedValueOnce(TICKET_WIRE)
      .mockResolvedValueOnce(DOCUMENT_WIRE)

    await knowledge.uploadDocument(
      'b1',
      new File(['x'], 'a.md', { type: 'text/markdown' }),
    )

    const body = callAt(requestData, 1)[1].body as Record<string, unknown>
    expect(body.document_id).toBe('d1')
  })

  /** 验证直传失败时中止后续登记。 */
  it('直传失败时不去登记', async () => {
    requestData.mockResolvedValueOnce(TICKET_WIRE)
    postUploadForm.mockRejectedValueOnce(new Error('网络断了'))

    await expect(
      knowledge.uploadDocument(
        'b1',
        new File(['x'], 'a.md', { type: 'text/markdown' }),
      ),
    ).rejects.toThrow('网络断了')
    expect(requestData).toHaveBeenCalledTimes(1)
  })
})

/** 文档图片读取测试。 */
describe('取图', () => {
  /** 验证图片读取请求路径与知识库前缀。 */
  it('走取图端点并带上知识库前缀', async () => {
    await knowledge.readFigureBytes('d1', 'f1')

    expect(lastCall(requestBytes)[0]).toBe('/documents/d1/figures/f1')
    expect(lastCall(requestBytes)[1].baseUrl).toBe(KNOWLEDGE_PREFIX)
  })

  /** 验证图片读取透传取消信号。 */
  it('给了中止信号就带上', async () => {
    const controller = new AbortController()

    await knowledge.readFigureBytes('d1', 'f1', controller.signal)

    expect(lastCall(requestBytes)[1].signal).toBe(controller.signal)
  })
})

/** 文档原件与预览读取测试。 */
describe('取原件', () => {
  /** 验证原件读取请求路径与知识库前缀。 */
  it('走取原件端点并带上知识库前缀', async () => {
    await knowledge.readDocumentRaw('d1')

    expect(lastCall(requestBytes)[0]).toBe('/documents/d1/raw')
    expect(lastCall(requestBytes)[1].baseUrl).toBe(KNOWLEDGE_PREFIX)
  })

  /** 验证原件读取透传取消信号。 */
  it('给了中止信号就带上', async () => {
    const controller = new AbortController()

    await knowledge.readDocumentRaw('d1', controller.signal)

    expect(lastCall(requestBytes)[1].signal).toBe(controller.signal)
  })

  /** 验证文档预览读取路径与取消信号透传。 */
  it('DOCX 页面预览走派生物端点并带上中止信号', async () => {
    const controller = new AbortController()

    await knowledge.readDocumentPreview('d1', controller.signal)

    expect(lastCall(requestBytes)[0]).toBe('/documents/d1/preview')
    expect(lastCall(requestBytes)[1].baseUrl).toBe(KNOWLEDGE_PREFIX)
    expect(lastCall(requestBytes)[1].signal).toBe(controller.signal)
  })
})

/** 来源创建与取消信号测试。 */
describe('来源创建与竞态信号', () => {
  /** 验证创建来源只提交声明的配置字段。 */
  it('创建仅提交已声明的平台配置字段到所属库', async () => {
    requestData.mockResolvedValue(SOURCE_WIRE)
    const config = {
      path: '/api/v1/platform/tables',
      id_field: 'row_id',
      title_field: '',
      page_param: 'page',
      size_param: 'size',
    }
    const made = await knowledge.createSource('b1', {
      kind: 'platform',
      name: '台账',
      config,
    })
    expect(lastCall(requestData)).toEqual([
      '/knowledge-bases/b1/sources',
      {
        baseUrl: KNOWLEDGE_PREFIX,
        method: 'POST',
        body: { kind: 'platform', name: '台账', config },
      },
    ])
    expect(made.config.path).toBe(config.path)
  })

  /** 验证来源列表透传取消信号。 */
  it('来源列表透传中止信号', async () => {
    requestData.mockResolvedValue([])
    const signal = new AbortController().signal
    await knowledge.listSources('b1', signal)
    expect(lastCall(requestData)[1].signal).toBe(signal)
  })
})

/** 知识库列表分页测试。 */
describe('首次知识库分页', () => {
  /** 验证总数超过单页时继续读取后续页。 */
  it('首次101库继续读第二页，让最早的库可以浏览选择', async () => {
    requestData
      .mockResolvedValueOnce({
        items: Array.from({ length: 100 }, (_, id) => ({
          ...BASE_WIRE,
          id: `b${id}`,
        })),
        page: 1,
        size: 100,
        total: 101,
      })
      .mockResolvedValueOnce({
        items: [{ ...BASE_WIRE, id: 'oldest' }],
        page: 2,
        size: 100,
        total: 101,
      })
    const rows = await knowledge.listBases()
    expect(rows).toHaveLength(101)
    expect(rows.at(-1)?.id).toBe('oldest')
    expect(callAt(requestData, 1)[1].query).toEqual({ page: 2, size: 100 })
  })

  /** 验证总数恰为单页时不请求第二页。 */
  it('分页边界100库不发多余第二页请求', async () => {
    requestData.mockResolvedValue({
      items: Array.from({ length: 100 }, (_, id) => ({
        ...BASE_WIRE,
        id: `b${id}`,
      })),
      page: 1,
      size: 100,
      total: 100,
    })
    expect(await knowledge.listBases()).toHaveLength(100)
    expect(requestData).toHaveBeenCalledOnce()
  })

  /** 验证取消信号中断后续分页加载。 */
  it('第一页面返回前取消不继续加载后页', async () => {
    const controller = new AbortController()
    requestData.mockImplementation(() => {
      controller.abort()
      return Promise.resolve({
        items: [BASE_WIRE],
        page: 1,
        size: 100,
        total: 101,
      })
    })
    await expect(knowledge.listBases(controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(requestData).toHaveBeenCalledOnce()
  })

  /** 验证跨页重复项会被去重。 */
  it('分页间数据移动去重，不把同一个库渲染两次', async () => {
    requestData
      .mockResolvedValueOnce({
        items: [BASE_WIRE],
        page: 1,
        size: 100,
        total: 201,
      })
      .mockResolvedValueOnce({
        items: [BASE_WIRE, { ...BASE_WIRE, id: 'b2' }],
        page: 2,
        size: 100,
        total: 201,
      })
      .mockResolvedValueOnce({
        items: [BASE_WIRE],
        page: 3,
        size: 100,
        total: 201,
      })
    expect((await knowledge.listBases()).map((row) => row.id)).toEqual([
      'b1',
      'b2',
    ])
  })

  /** 验证后续分页失败时向上抛出错误。 */
  it('第二页失败不返回看似完整的首100库', async () => {
    requestData
      .mockResolvedValueOnce({
        items: [BASE_WIRE],
        page: 1,
        size: 100,
        total: 101,
      })
      .mockRejectedValueOnce(new Error('第二页读取失败'))
    await expect(knowledge.listBases()).rejects.toThrow('第二页读取失败')
  })
})

/** 验证空库立即返回且预取消时不发起请求。 */
it('首次空库立即返回，预取消不发请求', async () => {
  requestData.mockResolvedValue({ items: [], page: 1, size: 100, total: 0 })
  expect(await knowledge.listBases()).toEqual([])
  requestData.mockClear()
  const controller = new AbortController()
  controller.abort()
  await expect(knowledge.listBases(controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect(requestData).not.toHaveBeenCalled()
})

/** 验证分页终点以首次返回的总数为准。 */
it('以首次有限total确定终点，不被后页增长持续追赶', async () => {
  requestData
    .mockResolvedValueOnce({
      items: [BASE_WIRE],
      page: 1,
      size: 100,
      total: 101,
    })
    .mockResolvedValueOnce({
      items: [{ ...BASE_WIRE, id: 'b2' }],
      page: 2,
      size: 100,
      total: 1000000,
    })
  expect((await knowledge.listBases()).map((row) => row.id)).toEqual([
    'b1',
    'b2',
  ])
  expect(requestData).toHaveBeenCalledTimes(2)
})

/** 验证非零总数下中途空页抛出异常。 */
it('非零总数的中途空页拒绝伪完整列表，用户可重试', async () => {
  requestData
    .mockResolvedValueOnce({
      items: [BASE_WIRE],
      page: 1,
      size: 100,
      total: 101,
    })
    .mockResolvedValueOnce({ items: [], page: 2, size: 100, total: 101 })
  await expect(knowledge.listBases()).rejects.toThrow(
    '知识库分页为空，请刷新重试',
  )
  expect(requestData).toHaveBeenCalledTimes(2)
})

/** 文档列表分页查询测试。 */
describe('文档列表分页', () => {
  /** 验证缺省分页参数按首页每页 20 条请求并返回完整分页元数据。 */
  it('缺省按第 1 页每页 20 条请求并返回完整分页字段', async () => {
    requestData.mockResolvedValue({
      items: [DOCUMENT_WIRE],
      page: 1,
      size: 20,
      total: 1,
    })

    const result = await knowledge.listDocuments('b1')

    expect(lastCall(requestData)).toEqual([
      '/documents',
      {
        baseUrl: KNOWLEDGE_PREFIX,
        query: { base_id: 'b1', page: 1, size: 20 },
        signal: undefined,
      },
    ])
    expect(result.page).toBe(1)
    expect(result.size).toBe(20)
    expect(result.total).toBe(1)
    expect(result.items).toHaveLength(1)
    expect(result.items[0]?.id).toBe('d1')
  })

  /** 验证显式页码、页大小与取消信号透传并保留超过 200 的服务端总数。 */
  it('显式页码、页大小与中止信号透传，且保留超过 200 的真实总数', async () => {
    const signal = new AbortController().signal
    requestData.mockResolvedValue({
      items: [DOCUMENT_WIRE],
      page: 3,
      size: 50,
      total: 235,
    })

    const result = await knowledge.listDocuments(
      'b1',
      { page: 3, size: 50 },
      signal,
    )

    expect(lastCall(requestData)).toEqual([
      '/documents',
      {
        baseUrl: KNOWLEDGE_PREFIX,
        query: { base_id: 'b1', page: 3, size: 50 },
        signal,
      },
    ])
    expect(result.page).toBe(3)
    expect(result.size).toBe(50)
    expect(result.total).toBe(235)
    expect(result.items.map((item) => item.id)).toEqual(['d1'])
  })
})
