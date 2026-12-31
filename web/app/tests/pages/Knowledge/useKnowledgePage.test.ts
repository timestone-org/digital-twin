/**
 * @fileoverview 知识库页面状态编排、竞态防护、错误处理与分页加载测试。
 */
import type { Page } from '@dt/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { flushPromises } from '@vue/test-utils'

import * as api from '@/api/knowledge'
import * as client from '@/api/client'
import { TransportError } from '@/api/client'
import type { RequestOptions } from '@/api/client'
import { useKnowledgePage } from '@/pages/Knowledge/scripts/useKnowledgePage'
import type { KnowledgeBase, KnowledgeDocument } from '@/api/knowledge'

/**
 * 构造示例知识库对象。
 * @param id 知识库标识
 * @param name 知识库名称
 */
function baseOf(id: string, name: string): KnowledgeBase {
  return {
    id,
    name,
    description: '',
    strategy: 'hybrid',
    embeddingModel: null,
    dimensions: null,
    documentCount: 0,
    createdAt: '2026-09-01T00:00:00.000Z',
  }
}

/**
 * 构造示例文档对象。
 * @param id 文档标识
 */
function documentOf(id: string): KnowledgeDocument {
  return {
    id,
    title: `${id}.md`,
    status: 'ready',
    failureReason: '',
    chunkCount: 1,
    sizeBytes: 8,
    hasRaw: true,
    createdAt: '2026-09-01T00:00:00.000Z',
    readyAt: '2026-09-01T00:00:01.000Z',
  }
}

/**
 * 构造接口格式的示例知识库对象。
 * @param id 知识库标识
 * @param count 文档数量
 */
function baseWire(id: string, count: number) {
  return {
    id,
    name: id,
    description: '',
    retrieval_strategy: 'hybrid',
    embedding_model: null,
    dimensions: null,
    document_count: count,
    created_at: '2026-09-01T00:00:00.000Z',
  }
}

/** 创建可手动放行的延迟 Promise。 */
function deferred<T>(): { promise: Promise<T>; settle: (value: T) => void } {
  /** 解析延迟结果。 */
  let settle: (value: T) => void = () => undefined
  const promise = new Promise<T>((resolve) => {
    settle = resolve
  })
  return { promise, settle }
}

/**
 * 构造文档分页响应对象。
 * @param items 当前页文档列表
 * @param total 服务端文档总数
 * @param page 当前页码
 * @param size 每页条数
 */
function documentPage(
  items: KnowledgeDocument[],
  total = items.length,
  page = 1,
  size = 20,
): Page<KnowledgeDocument> {
  return { items, page, size, total }
}

beforeEach(() => {
  vi.spyOn(api, 'listDocuments').mockResolvedValue(documentPage([]))
  vi.spyOn(api, 'listBases').mockResolvedValue([])
  vi.spyOn(api, 'readBase').mockImplementation((id) =>
    Promise.resolve(baseOf(id, id)),
  )
  vi.spyOn(api, 'readCapability').mockResolvedValue({
    isEmbeddingEnabled: true,
    isModelEnabled: true,
    isAsrEnabled: false,
    strategies: ['naive', 'hybrid', 'agentic'],
    readyStrategies: ['naive', 'hybrid'],
    sourceKinds: ['upload', 'platform'],
    acceptedSuffixes: ['.md', '.docx'],
    index: { vector: 'pgvector', keyword: 'trgm', reason: '' },
    rerank: {
      isEnabled: false,
      model: '',
      reason: '还没给「知识库重排」分配模型',
    },
  })
})

/** 已选知识库超出列表首页时的统计刷新与竞态相关测试。 */
describe('已显示库落出列表第一页', () => {
  beforeEach(() => {
    vi.mocked(api.readBase).mockRestore()
  })
  const firstPage = Array.from({ length: 100 }, (_, i) =>
    baseOf(`b${i}`, `库${i}`),
  )

  /** 验证上传后单独补读页外知识库文档数且不重拉首页列表。 */
  it('上传后补读第101库真实计数，不重读第一页内的100库', async () => {
    const read = vi
      .spyOn(client, 'requestData')
      .mockResolvedValue(baseWire('old', 7))
    vi.mocked(api.listBases).mockResolvedValue(firstPage)
    vi.spyOn(api, 'uploadDocument').mockResolvedValue(documentOf('d1'))
    const page = useKnowledgePage()
    page.bases.value = [...firstPage, baseOf('old', '原最旧库')]
    page.selectedId.value = 'old'

    expect(await page.addFiles([new File(['a'], 'a.md')])).toBe(1)

    expect(page.selected.value?.documentCount).toBe(7)
    expect(page.bases.value).toHaveLength(101)
    expect(api.listBases).not.toHaveBeenCalled()
    expect(read).toHaveBeenCalledOnce()
    expect(read.mock.calls[0]?.[0]).toBe('/knowledge-bases/old')
  })

  /** 验证轮询仅更新当前选中知识库且重载时保留选择而不带回其他旧库。 */
  it('轮询只刷新当前库，重载保留选择但不重新引入其它旧库', async () => {
    const read = vi
      .spyOn(client, 'requestData')
      .mockResolvedValueOnce(baseWire('old', 7))
      .mockResolvedValueOnce(baseWire('old', 9))
    vi.mocked(api.listBases).mockResolvedValue(firstPage)
    const page = useKnowledgePage()
    page.bases.value = [
      ...firstPage,
      baseOf('old', '甲'),
      baseOf('older', '乙'),
    ]
    page.selectedId.value = 'old'

    await page.refreshDocuments()
    expect(page.bases.value.slice(-2).map((one) => one.documentCount)).toEqual([
      7, 0,
    ])
    await page.reload()

    expect(page.selectedId.value).toBe('old')
    expect(page.selected.value?.documentCount).toBe(9)
    expect(page.bases.value).toHaveLength(101)
    expect(read.mock.calls.map((call) => call[0])).toEqual([
      '/knowledge-bases/old',
      '/knowledge-bases/old',
    ])
  })

  /** 验证补读失败时保留既有计数并提示错误，重试成功后恢复。 */
  it('缺失库补读失败保持已有统计并明确报告，用户重试能恢复', async () => {
    vi.spyOn(client, 'requestData')
      .mockRejectedValueOnce(new Error('单库读取被拒绝'))
      .mockResolvedValueOnce(baseWire('old', 4))
    vi.mocked(api.listBases).mockResolvedValue(firstPage)
    const page = useKnowledgePage()
    page.bases.value = [{ ...baseOf('old', '甲'), documentCount: 2 }]
    page.selectedId.value = 'old'

    await page.refreshDocuments()
    expect(page.selected.value?.documentCount).toBe(2)
    expect(page.error.value).toContain('文档数未刷新：单库读取被拒绝')
    await page.refreshDocuments()
    expect(page.selected.value?.documentCount).toBe(4)
    expect(page.error.value).toBe('')
  })

  /** 验证重载途中切换到其他页外库时保留选择并提示统计待重试。 */
  it('重载途中切到另一页外库，不丢选择并明确提示该库统计待重试', async () => {
    const slow = deferred<unknown>()
    const read = vi
      .spyOn(client, 'requestData')
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce(baseWire('older', 8))
    vi.mocked(api.listBases).mockResolvedValue(firstPage)
    const page = useKnowledgePage()
    page.bases.value = [baseOf('old', '甲'), baseOf('older', '乙')]
    page.selectedId.value = 'old'
    const pending = page.reload()
    await flushPromises()
    await page.select('older')
    slow.settle(baseWire('old', 7))
    await pending

    expect(page.selectedId.value).toBe('older')
    expect(page.selected.value?.name).toBe('乙')
    expect(page.error.value).toContain('选中库文档数未刷新')
    await page.reload()
    expect(page.selected.value?.documentCount).toBe(8)
    expect(page.error.value).toBe('')
    expect(read).toHaveBeenCalledTimes(2)
  })

  /** 验证迟到的单库补读不会覆盖新统计且后次请求会中止前次请求。 */
  it('旧单库补读迟到不能覆盖新统计，后次读取中止前次信号', async () => {
    const slow = deferred<unknown>()
    const read = vi
      .spyOn(client, 'requestData')
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce(baseWire('old', 3))
    vi.mocked(api.listBases).mockResolvedValue(firstPage)
    const page = useKnowledgePage()
    page.bases.value = [baseOf('old', '甲')]
    page.selectedId.value = 'old'
    const pending = page.refreshDocuments()
    await flushPromises()
    await page.refreshDocuments()
    slow.settle(baseWire('old', 1))
    await pending

    expect(page.selected.value?.documentCount).toBe(3)
    expect(read.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  })

  /** 验证卸载后中止补读且不会写回迟到计数。 */
  it('离页后不发后续补读或把迟到计数写回', async () => {
    const slow = deferred<unknown>()
    const read = vi.spyOn(client, 'requestData').mockReturnValue(slow.promise)
    vi.mocked(api.listBases).mockResolvedValue(firstPage)
    const scope = effectScope()
    const page = scope.run(useKnowledgePage)
    if (page === undefined) throw new Error('页面状态未创建')
    page.bases.value = [baseOf('old', '甲'), baseOf('older', '乙')]
    page.selectedId.value = 'old'
    const pending = page.refreshDocuments()
    await flushPromises()
    scope.stop()
    slow.settle(baseWire('old', 7))
    await pending

    expect(read).toHaveBeenCalledOnce()
    expect(read.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    expect(page.selected.value?.documentCount).toBe(0)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 切换知识库相关测试。 */
describe('切库', () => {
  /** 验证迟到的旧库文档响应不会覆盖后选中的知识库。 */
  it('慢回来的那一次不许覆盖后选的库', async () => {
    const slow = deferred<Page<KnowledgeDocument>>()
    vi.mocked(api.listDocuments)
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce(documentPage([documentOf('d2')]))
    const page = useKnowledgePage()

    const first = page.select('b1')
    await page.select('b2')
    slow.settle(documentPage([documentOf('d1')]))
    await first

    expect(page.documents.value.map((one) => one.id)).toEqual(['d2'])
  })

  /** 验证切换知识库时清除上一次的检索结果与关键词。 */
  it('切库顺手清掉上一次的检索结果', async () => {
    vi.spyOn(api, 'searchBase').mockResolvedValue({
      hits: [],
      strategy: 'hybrid',
      note: '本次只走了关键词那一路',
    })
    const page = useKnowledgePage()
    page.selectedId.value = 'b1'
    page.query.value = '锅炉'
    await page.search()
    expect(page.result.value).not.toBeNull()

    await page.select('b2')

    expect(page.result.value).toBeNull()
    expect(page.searched.value).toBe('')
  })

  /** 验证未选择知识库时清空文档列表且不发起请求。 */
  it('没选库时文档清空且不发请求', async () => {
    const page = useKnowledgePage()

    await page.refreshDocuments()

    expect(api.listDocuments).not.toHaveBeenCalled()
    expect(page.documents.value).toEqual([])
  })
})

/** 错误信息展示与清理相关测试。 */
describe('报错', () => {
  /** 验证优先展示服务端返回的原始错误文案。 */
  it('把后端那句原话显示出来', async () => {
    vi.mocked(api.listDocuments).mockRejectedValue(
      new TransportError(409, '这份内容已经在这个库里了'),
    )
    const page = useKnowledgePage()

    await page.select('b1')

    expect(page.error.value).toBe('这份内容已经在这个库里了')
  })

  /** 验证错误消息为空时回退至默认通用提示。 */
  it('连一句话都没有时才回落到通用提示', async () => {
    vi.mocked(api.listDocuments).mockRejectedValue(new Error(''))
    const page = useKnowledgePage()

    await page.select('b1')

    expect(page.error.value).toBe('操作失败，请重试')
  })

  /** 验证后续操作会清空上一次的错误状态。 */
  it('下一次动作把上一次的错清掉', async () => {
    vi.mocked(api.listDocuments)
      .mockRejectedValueOnce(new Error('断了'))
      .mockResolvedValueOnce(documentPage([]))
    const page = useKnowledgePage()
    await page.select('b1')
    expect(page.error.value).toBe('断了')

    await page.select('b2')

    expect(page.error.value).toBe('')
  })
})

/** 知识库创建与删除相关测试。 */
describe('建库删库', () => {
  /** 验证新建知识库后置顶显示并自动选中。 */
  it('建完立刻切过去，并排在最前', async () => {
    vi.spyOn(api, 'createBase').mockResolvedValue(baseOf('b9', '新库'))
    const page = useKnowledgePage()
    page.bases.value = [baseOf('b1', '旧库')]

    const made = await page.create('新库', '')

    expect(made).toBe(true)
    expect(api.createBase).toHaveBeenCalledWith('新库', '', 'hybrid')
    expect(page.bases.value.map((one) => one.id)).toEqual(['b9', 'b1'])
    expect(page.selectedId.value).toBe('b9')
  })

  /** 验证创建知识库时原样传递描述且默认使用混合检索策略。 */
  it('描述原样带上，策略固定混合', async () => {
    vi.spyOn(api, 'createBase').mockResolvedValue(baseOf('b9', '新库'))
    const page = useKnowledgePage()

    await page.create('新库', '锅炉相关的规程')

    expect(api.createBase).toHaveBeenCalledWith(
      '新库',
      '锅炉相关的规程',
      'hybrid',
    )
  })

  /** 验证创建失败时返回 false、保持列表不变并保留错误信息。 */
  it('建库炸了回 false，清单不动，那句话留在 error 上', async () => {
    vi.spyOn(api, 'createBase').mockRejectedValue(new Error('同名的库已经有了'))
    const page = useKnowledgePage()
    page.bases.value = [baseOf('b1', '旧库')]

    const made = await page.create('新库', '')

    expect(made).toBe(false)
    expect(page.bases.value.map((one) => one.id)).toEqual(['b1'])
    expect(page.error.value).toBe('同名的库已经有了')
  })

  /** 验证删除当前选中知识库时同步清空选中项与文档列表。 */
  it('删掉当前库时把右边一起清空', async () => {
    vi.spyOn(api, 'deleteBase').mockResolvedValue(undefined)
    const page = useKnowledgePage()
    page.bases.value = [baseOf('b1', '甲'), baseOf('b2', '乙')]
    page.selectedId.value = 'b1'
    page.documents.value = [documentOf('d1')]

    const dropped = await page.drop('b1')

    expect(dropped).toBe(true)
    expect(page.bases.value.map((one) => one.id)).toEqual(['b2'])
    expect(page.selectedId.value).toBe('')
    expect(page.documents.value).toEqual([])
  })

  /** 验证删除非当前知识库时保持现有选中状态不变。 */
  it('删的不是当前库时不动当前选中', async () => {
    vi.spyOn(api, 'deleteBase').mockResolvedValue(undefined)
    const page = useKnowledgePage()
    page.bases.value = [baseOf('b1', '甲'), baseOf('b2', '乙')]
    page.selectedId.value = 'b1'

    await page.drop('b2')

    expect(page.selectedId.value).toBe('b1')
  })
})

/** 文件上传流程与进度相关测试。 */
describe('上传', () => {
  /** 验证部分文件上传失败时仍更新成功文档计数并汇总失败原因。 */
  it('部分上传失败仍刷新已成功文档的真实计数并保留失败原因', async () => {
    vi.spyOn(api, 'uploadDocument')
      .mockResolvedValueOnce(documentOf('d1'))
      .mockRejectedValueOnce(new Error('第二份上传失败'))
    vi.mocked(api.readBase).mockResolvedValue({
      ...baseOf('b1', '甲'),
      documentCount: 1,
    })
    vi.mocked(api.listDocuments).mockResolvedValue(
      documentPage([documentOf('d1')]),
    )
    const page = useKnowledgePage()
    page.bases.value = [baseOf('b1', '甲')]
    page.selectedId.value = 'b1'

    const uploaded = await page.addFiles([
      new File(['a'], 'a.md'),
      new File(['b'], 'b.md'),
    ])

    expect(uploaded).toBe(1)
    expect(page.selected.value?.documentCount).toBe(1)
    expect(page.documents.value.map((one) => one.id)).toEqual(['d1'])
    expect(page.error.value).toBe(
      '已传 1 份；失败 1 份：b.md（第二份上传失败）',
    )
  })

  /** 验证上传途中切库仅更新原库计数而不干扰当前库视图。 */
  it('上传期间切库，刷新原库计数但不切回或覆盖当前库文档', async () => {
    const pending = deferred<KnowledgeDocument>()
    vi.spyOn(api, 'uploadDocument').mockReturnValue(pending.promise)
    vi.mocked(api.readBase).mockImplementation((id) =>
      Promise.resolve({
        ...baseOf(id, id),
        documentCount: id === 'b1' ? 1 : 2,
      }),
    )
    vi.mocked(api.listDocuments).mockImplementation((baseId) =>
      Promise.resolve(
        documentPage(baseId === 'b2' ? [documentOf('d2')] : [documentOf('d1')]),
      ),
    )
    const page = useKnowledgePage()
    page.bases.value = [baseOf('b1', '甲'), baseOf('b2', '乙')]
    page.selectedId.value = 'b1'
    const uploading = page.addFiles([new File(['a'], 'a.md')])
    await page.select('b2')
    pending.settle(documentOf('d1'))
    await uploading

    expect(page.selectedId.value).toBe('b2')
    expect(page.documents.value.map((one) => one.id)).toEqual(['d2'])
    expect(page.bases.value.find((one) => one.id === 'b1')?.documentCount).toBe(
      1,
    )
  })

  /** 验证多文件按顺序逐个上传并在完成后统一刷新一次文档列表。 */
  it('逐个传，且传完统一重取一次文档', async () => {
    const order: string[] = []
    vi.spyOn(api, 'uploadDocument').mockImplementation(async (_id, file) => {
      order.push(file.name)
      await Promise.resolve()
      return documentOf(file.name)
    })
    const page = useKnowledgePage()
    page.selectedId.value = 'b1'

    const uploaded = await page.addFiles([
      new File(['a'], 'a.md', { type: 'text/markdown' }),
      new File(['b'], 'b.md', { type: 'text/markdown' }),
    ])

    expect(uploaded).toBe(2)
    expect(order).toEqual(['a.md', 'b.md'])
    expect(api.listDocuments).toHaveBeenCalledTimes(1)
    expect(page.upload.value).toBeNull()
  })

  /** 验证文件总字节数为零时进度比例归零而非 NaN。 */
  it('总字节为 0 时进度按 0 算而不是除出 NaN', async () => {
    vi.spyOn(api, 'uploadDocument').mockImplementation((_id, file, options) => {
      options?.onProgress?.({ loaded: 0, total: 0 })
      return Promise.resolve(documentOf(file.name))
    })
    const page = useKnowledgePage()
    page.selectedId.value = 'b1'
    const seen: number[] = []
    vi.spyOn(api, 'listDocuments').mockImplementation(() => {
      seen.push(page.upload.value?.ratio ?? -1)
      return Promise.resolve(documentPage([]))
    })

    await page.addFiles([new File([], 'a.md', { type: 'text/markdown' })])

    expect(seen).toEqual([0])
  })

  /** 验证上传异常时清理进度状态并记录错误文案。 */
  it('传到一半炸了也要把进度条收掉', async () => {
    vi.spyOn(api, 'uploadDocument').mockRejectedValue(new Error('存储满了'))
    const page = useKnowledgePage()
    page.selectedId.value = 'b1'

    const uploaded = await page.addFiles([
      new File(['a'], 'a.md', { type: 'text/markdown' }),
    ])

    expect(uploaded).toBe(0)
    expect(page.upload.value).toBeNull()
    expect(page.error.value).toBe('存储满了')
  })

  /** 验证未选中知识库时不发起文件上传请求。 */
  it('没选库时一个字节都不传', async () => {
    vi.spyOn(api, 'uploadDocument').mockResolvedValue(documentOf('d1'))
    const page = useKnowledgePage()

    await page.addFiles([new File(['a'], 'a.md', { type: 'text/markdown' })])

    expect(api.uploadDocument).not.toHaveBeenCalled()
  })
})

/** 文档操作与检索交互相关测试。 */
describe('文档动作与检索', () => {
  /** 验证刷新文档时同步更新文档计数且忽略迟到的旧统计。 */
  it('刷新文档同时更新异步来源新增计数，旧统计不能覆盖新统计', async () => {
    const oldCounts = deferred<KnowledgeBase>()
    vi.mocked(api.readBase)
      .mockReturnValueOnce(oldCounts.promise)
      .mockResolvedValueOnce({ ...baseOf('b1', '甲'), documentCount: 2 })
    const page = useKnowledgePage()
    page.bases.value = [baseOf('b1', '甲')]
    page.selectedId.value = 'b1'
    const first = page.refreshDocuments()
    await page.refreshDocuments()
    oldCounts.settle({ ...baseOf('b1', '甲'), documentCount: 1 })
    await first

    expect(page.selected.value?.documentCount).toBe(2)
  })

  /** 验证统计读取失败时保留旧计数并报错，重试成功后更新。 */
  it('统计读取失败保留已有数并明确报告，重试成功后恢复真实数', async () => {
    vi.mocked(api.readBase)
      .mockRejectedValueOnce(new Error('统计读取失败'))
      .mockResolvedValueOnce({ ...baseOf('b1', '甲'), documentCount: 3 })
    const page = useKnowledgePage()
    page.bases.value = [{ ...baseOf('b1', '甲'), documentCount: 2 }]
    page.selectedId.value = 'b1'

    await page.refreshDocuments()
    expect(page.selected.value?.documentCount).toBe(2)
    expect(page.error.value).toContain('统计读取失败')
    await page.refreshDocuments()
    expect(page.selected.value?.documentCount).toBe(3)
    expect(page.error.value).toBe('')
  })

  /** 验证重新解析与删除文档后都会重新拉取文档列表。 */
  it('重解析与删文档都跟一次重取', async () => {
    vi.spyOn(api, 'reparseDocument').mockResolvedValue(documentOf('d1'))
    vi.spyOn(api, 'deleteDocument').mockResolvedValue(undefined)
    const page = useKnowledgePage()
    page.selectedId.value = 'b1'

    const reparsed = await page.reparse('d1')
    const removed = await page.removeDocument('d1')

    expect(reparsed).toBe(true)
    expect(removed).toBe(true)
    expect(api.listDocuments).toHaveBeenCalledTimes(2)
  })

  /** 验证文档刷新期间正确维护刷新中状态标记。 */
  it('重取文档时忙碌标记跟着请求走', async () => {
    const slow = deferred<Page<KnowledgeDocument>>()
    vi.mocked(api.listDocuments).mockReturnValue(slow.promise)
    const page = useKnowledgePage()
    page.selectedId.value = 'b1'

    const pending = page.refreshDocuments()
    expect(page.isRefreshing.value).toBe(true)
    slow.settle(documentPage([]))
    await pending

    expect(page.isRefreshing.value).toBe(false)
  })

  /** 验证空白查询词不会发起检索请求。 */
  it('空问句不发请求', async () => {
    vi.spyOn(api, 'searchBase').mockResolvedValue({
      hits: [],
      strategy: 'naive',
      note: '',
    })
    const page = useKnowledgePage()
    page.selectedId.value = 'b1'
    page.query.value = '   '

    await page.search()

    expect(api.searchBase).not.toHaveBeenCalled()
  })

  /** 验证检索失败时仍重置检索中状态并记录错误文案。 */
  it('检索跑完把忙碌标记收掉，即使炸了', async () => {
    vi.spyOn(api, 'searchBase').mockRejectedValue(
      new TransportError(409, '这个库还检索不了'),
    )
    const page = useKnowledgePage()
    page.selectedId.value = 'b1'
    page.query.value = '锅炉'

    await page.search()

    expect(page.isSearching.value).toBe(false)
    expect(page.error.value).toBe('这个库还检索不了')
  })

  /** 验证记录的已检索关键词会去除首尾空白。 */
  it('发出去的那句记在 searched 上，去掉首尾空白', async () => {
    vi.spyOn(api, 'searchBase').mockResolvedValue({
      hits: [],
      strategy: 'hybrid',
      note: '',
    })
    const page = useKnowledgePage()
    page.selectedId.value = 'b1'
    page.query.value = '  锅炉 '

    await page.search()

    expect(page.searched.value).toBe('锅炉')
  })
})

/** 首屏初始化与能力加载相关测试。 */
describe('首屏', () => {
  /** 验证首屏加载能力信息与知识库列表并默认选中首项。 */
  it('取能力与库清单，并选中第一个', async () => {
    vi.mocked(api.listBases).mockResolvedValue([
      baseOf('b1', '甲'),
      baseOf('b2', '乙'),
    ])
    const page = useKnowledgePage()

    await page.reload()

    expect(page.selectedId.value).toBe('b1')
    expect(page.accept.value).toBe('.md,.docx')
    expect(page.isLoading.value).toBe(false)
  })

  /** 验证无知识库时保持未选中且不报错。 */
  it('一个库都没有时不选也不炸', async () => {
    const page = useKnowledgePage()

    await page.reload()

    expect(page.selectedId.value).toBe('')
    expect(page.error.value).toBe('')
  })

  /** 验证能力读取失败时重置加载标记并展示错误。 */
  it('取能力就炸了也要把忙碌标记收掉', async () => {
    vi.mocked(api.readCapability).mockRejectedValue(new Error('后端没起'))
    const page = useKnowledgePage()

    await page.reload()

    expect(page.isLoading.value).toBe(false)
    expect(page.error.value).toBe('后端没起')
  })

  /** 验证索引处于降级模式时展示对应原因提示。 */
  it('走在回退档上时把原因摆出来', async () => {
    vi.mocked(api.readCapability).mockResolvedValue({
      isEmbeddingEnabled: false,
      isModelEnabled: false,
      isAsrEnabled: false,
      strategies: ['naive'],
      readyStrategies: [],
      sourceKinds: ['upload', 'platform'],
      acceptedSuffixes: [],
      index: {
        vector: 'pgvector',
        keyword: 'trgm',
        reason: '这套部署的向量列是 1536 维，模型算出来的是 1024 维',
      },
      rerank: {
        isEnabled: false,
        model: '',
        reason: '还没给「知识库重排」分配模型',
      },
    })
    const page = useKnowledgePage()

    await page.reload()

    expect(page.indexHint.value).toBe(
      '这套部署的向量列是 1536 维，模型算出来的是 1024 维',
    )
  })
})

/** 跨页浏览与知识库列表竞态相关测试。 */
describe('首次跨页浏览与清单竞态', () => {
  /** 验证完整拉取跨页知识库列表并在选择、刷新与重载时保留计数。 */
  it('首次101库完整可发现，选择最旧库、刷新及重载均保留真实计数', async () => {
    vi.mocked(api.listBases).mockRestore()
    vi.mocked(api.readBase).mockRestore()
    const read = vi
      .fn()
      .mockImplementation((_path: string, options?: RequestOptions) => {
        if (_path === '/knowledge-bases/oldest')
          return Promise.resolve(baseWire('oldest', 3))
        const page = options?.query?.page
        return Promise.resolve(
          page === 1
            ? {
                items: Array.from({ length: 100 }, (_, id) =>
                  baseWire(`b${id}`, 0),
                ),
                page: 1,
                size: 100,
                total: 101,
              }
            : {
                items: [baseWire('oldest', 3)],
                page: 2,
                size: 100,
                total: 101,
              },
        )
      })
    vi.spyOn(client, 'requestData').mockImplementation(read)
    const page = useKnowledgePage()
    await page.reload()
    expect(page.bases.value).toHaveLength(101)
    expect(page.bases.value.at(-1)?.id).toBe('oldest')
    expect(page.selectedId.value).toBe('b0')
    await page.select('oldest')
    await page.refreshDocuments()
    await page.reload()
    expect(page.selectedId.value).toBe('oldest')
    expect(page.selected.value?.documentCount).toBe(3)
    expect(read).toHaveBeenCalledTimes(5)
  })

  /** 验证新一次列表加载会中止旧分页请求并忽略旧结果。 */
  it('后次清单先完成时中止前次分页且旧结果不回填', async () => {
    const old = deferred<KnowledgeBase[]>()
    vi.mocked(api.listBases)
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce([baseOf('latest', '最新库')])
    const page = useKnowledgePage()
    const first = page.reload()
    await vi.waitFor(() => expect(api.listBases).toHaveBeenCalledOnce())
    await page.reload()
    old.settle([baseOf('stale', '旧库')])
    await first
    expect(page.bases.value.map((base) => base.id)).toEqual(['latest'])
    expect(page.selectedId.value).toBe('latest')
    expect(vi.mocked(api.listBases).mock.calls[0]?.[0]?.aborted).toBe(true)
  })

  /** 验证卸载后迟到的列表响应不会回填状态或触发文档加载。 */
  it('卸载后首个清单迟到不回填也不再加载文档', async () => {
    const old = deferred<KnowledgeBase[]>()
    vi.mocked(api.listBases).mockReturnValue(old.promise)
    const scope = effectScope()
    const page = scope.run(useKnowledgePage)
    if (page === undefined) throw new Error('未创建页面')
    const loading = page.reload()
    await vi.waitFor(() => expect(api.listBases).toHaveBeenCalledOnce())
    scope.stop()
    old.settle([baseOf('stale', '迟到库')])
    await loading
    expect(page.bases.value).toEqual([])
    expect(api.listDocuments).not.toHaveBeenCalled()
  })
})

/** 验证能力加载期间卸载后不回填能力信息也不继续请求列表。 */
it('能力加载时卸载，不回填能力或再发清单请求', async () => {
  const pending = deferred<Awaited<ReturnType<typeof api.readCapability>>>()
  vi.mocked(api.readCapability).mockReturnValue(pending.promise)
  const scope = effectScope()
  const page = scope.run(useKnowledgePage)
  if (page === undefined) throw new Error('未创建页面')
  const loading = page.reload()
  const capability = {
    isEmbeddingEnabled: true,
    isModelEnabled: true,
    isAsrEnabled: false,
    sourceKinds: [],
    strategies: [],
    readyStrategies: [],
    acceptedSuffixes: [],
    index: { vector: 'pgvector', keyword: 'trgm', reason: '' },
    rerank: { isEnabled: false, model: '', reason: '' },
  }
  scope.stop()
  pending.settle(capability)
  await loading
  expect(page.capability.value).toBeNull()
  expect(api.listBases).not.toHaveBeenCalled()
})

/** 验证列表加载途中新建知识库不会被迟到的旧列表覆盖。 */
it('清单加载期间创建库，迟到旧列表不能擦掉新库', async () => {
  const old = deferred<KnowledgeBase[]>()
  vi.mocked(api.listBases).mockReturnValue(old.promise)
  vi.spyOn(api, 'createBase').mockResolvedValue(baseOf('new', '新库'))
  const page = useKnowledgePage()
  const loading = page.reload()
  await vi.waitFor(() => expect(api.listBases).toHaveBeenCalledOnce())
  await page.create('新库', '')
  old.settle([baseOf('old', '旧库')])
  await loading
  expect(page.bases.value.map((base) => base.id)).toEqual(['new'])
  expect(page.selectedId.value).toBe('new')
})

/** 验证文档轮询只更新当前库计数而不重新拉取全部知识库。 */
it('文档轮询只刷新当前库计数，不重新读取全库列表', async () => {
  const read = vi
    .spyOn(api, 'readBase')
    .mockResolvedValue({ ...baseOf('b100', '最早库'), documentCount: 2 })
  const page = useKnowledgePage()
  page.bases.value = Array.from({ length: 101 }, (_, id) =>
    baseOf(`b${id}`, `库${id}`),
  )
  page.selectedId.value = 'b100'
  await page.refreshDocuments()
  expect(api.listBases).not.toHaveBeenCalled()
  expect(read).toHaveBeenCalledExactlyOnceWith('b100', expect.any(AbortSignal))
  expect(page.selected.value?.documentCount).toBe(2)
})

/** 验证全列表重载期间触发的文档轮询不会中断分页或覆盖新清单。 */
it('全清单重载期间的文档轮询不能中止分页或擦掉新清单', async () => {
  const pending = deferred<KnowledgeBase[]>()
  vi.mocked(api.listBases).mockReturnValue(pending.promise)
  const page = useKnowledgePage()
  page.bases.value = [baseOf('selected', '当前库')]
  page.selectedId.value = 'selected'
  const loading = page.reload()
  await vi.waitFor(() => expect(api.listBases).toHaveBeenCalledOnce())
  await page.refreshDocuments()
  pending.settle([baseOf('selected', '当前库'), baseOf('oldest', '最早库')])
  await loading
  expect(vi.mocked(api.listBases).mock.calls[0]?.[0]?.aborted).toBe(false)
  expect(api.readBase).not.toHaveBeenCalled()
  expect(page.bases.value.map((base) => base.id)).toEqual([
    'selected',
    'oldest',
  ])
})

/** 切库失败时的文档隔离相关测试。 */
describe('切库失败的文档隔离', () => {
  /** 验证切换至新库失败时清空上一库的文档列表。 */
  it('新库请求失败后不把上一库文档留在新库名下', async () => {
    vi.mocked(api.listDocuments)
      .mockResolvedValueOnce(documentPage([documentOf('a-only')]))
      .mockRejectedValueOnce(new Error('新库读取失败'))
    const page = useKnowledgePage()
    page.bases.value = [baseOf('a', '甲'), baseOf('b', '乙')]
    await page.select('a')
    await page.select('b')
    expect(page.selected.value?.id).toBe('b')
    expect(page.error.value).toBe('新库读取失败')
    expect(page.documents.value).toEqual([])
  })

  /** 验证刷新同一知识库失败时保留既有文档并提示错误。 */
  it('同一库刷新失败保留已读取文档并提示失败', async () => {
    vi.mocked(api.listDocuments)
      .mockResolvedValueOnce(documentPage([documentOf('a-only')]))
      .mockRejectedValueOnce(new Error('刷新失败'))
    const page = useKnowledgePage()
    await page.select('a')
    await page.select('a')
    expect(page.documents.value.map((one) => one.id)).toEqual(['a-only'])
    expect(page.error.value).toBe('刷新失败')
  })

  /** 验证切换知识库期间立即清空旧文档且不受迟到响应影响。 */
  it('切库后等待请求期间立即清除旧文档，旧库迟到不回填', async () => {
    const slow = deferred<Page<KnowledgeDocument>>()
    vi.mocked(api.listDocuments)
      .mockResolvedValueOnce(documentPage([documentOf('a-only')]))
      .mockReturnValueOnce(slow.promise)
    const page = useKnowledgePage()
    await page.select('a')
    const switching = page.select('b')
    expect(page.documents.value).toEqual([])
    slow.settle(documentPage([documentOf('b-only')]))
    await switching
    expect(page.documents.value.map((one) => one.id)).toEqual(['b-only'])
  })
})

/** 文档分页浏览与边界处理相关测试。 */
describe('文档列表分页', () => {
  /** 验证翻页与调整每页条数透传分页参数并保留超过 200 的服务端总数。 */
  it('翻页与修改每页条数透传参数并保留真实总数', async () => {
    vi.mocked(api.listDocuments)
      .mockResolvedValueOnce(documentPage([documentOf('d1')], 235, 1, 20))
      .mockResolvedValueOnce(documentPage([documentOf('d21')], 235, 2, 20))
      .mockResolvedValueOnce(documentPage([documentOf('d1')], 235, 1, 50))
    const page = useKnowledgePage()
    await page.select('b1')

    expect(page.documentTotal.value).toBe(235)
    expect(page.documentPagination.value).toEqual({
      page: 1,
      size: 20,
      total: 235,
    })

    await page.setDocumentPage(2)
    expect(api.listDocuments).toHaveBeenLastCalledWith(
      'b1',
      { page: 2, size: 20 },
      expect.any(AbortSignal),
    )
    expect(page.documents.value.map((one) => one.id)).toEqual(['d21'])

    await page.setDocumentSize(50)
    expect(page.documentPage.value).toBe(1)
    expect(page.documentSize.value).toBe(50)
    expect(api.listDocuments).toHaveBeenLastCalledWith(
      'b1',
      { page: 1, size: 50 },
      expect.any(AbortSignal),
    )
  })

  /** 验证快速连续翻页乱序返回时丢弃旧页响应并保留最新页数据。 */
  it('快速翻页乱序返回时丢弃旧页响应，保留最新页文档', async () => {
    const slowPage2 = deferred<Page<KnowledgeDocument>>()
    vi.mocked(api.listDocuments)
      .mockResolvedValueOnce(documentPage([documentOf('d1')], 60, 1, 20))
      .mockReturnValueOnce(slowPage2.promise)
      .mockResolvedValueOnce(documentPage([documentOf('d41')], 60, 3, 20))
    const page = useKnowledgePage()
    await page.select('b1')

    const second = page.setDocumentPage(2)
    await page.setDocumentPage(3)
    slowPage2.settle(documentPage([documentOf('d21')], 60, 2, 20))
    await second

    expect(page.documentPage.value).toBe(3)
    expect(page.documents.value.map((one) => one.id)).toEqual(['d41'])
  })

  /** 验证切换知识库时重置文档页码回第一页并清空旧库总数。 */
  it('切换知识库重置文档页码回第 1 页并清空旧库总数', async () => {
    vi.mocked(api.listDocuments)
      .mockResolvedValueOnce(documentPage([documentOf('d1')], 45, 1, 20))
      .mockResolvedValueOnce(documentPage([documentOf('d21')], 45, 2, 20))
      .mockResolvedValueOnce(documentPage([documentOf('b2-1')], 3, 1, 20))
    const page = useKnowledgePage()
    await page.select('b1')
    await page.setDocumentPage(2)
    expect(page.documentPage.value).toBe(2)

    await page.select('b2')

    expect(page.documentPage.value).toBe(1)
    expect(page.documentTotal.value).toBe(3)
    expect(api.listDocuments).toHaveBeenLastCalledWith(
      'b2',
      { page: 1, size: 20 },
      expect.any(AbortSignal),
    )
  })

  /** 验证删除末页最后一条文档时自动回退至有效末页并重新拉取。 */
  it('删完末页最后一条文档自动回退至有效末页并重拉', async () => {
    vi.spyOn(api, 'deleteDocument').mockResolvedValue(undefined)
    vi.mocked(api.listDocuments)
      .mockResolvedValueOnce(documentPage([documentOf('d1')], 21, 1, 20))
      .mockResolvedValueOnce(documentPage([documentOf('d21')], 21, 2, 20))
      .mockResolvedValueOnce(documentPage([], 20, 2, 20))
      .mockResolvedValueOnce(documentPage([documentOf('d20')], 20, 1, 20))
    const page = useKnowledgePage()
    await page.select('b1')
    await page.setDocumentPage(2)

    expect(await page.removeDocument('d21')).toBe(true)

    expect(page.documentPage.value).toBe(1)
    expect(page.documentTotal.value).toBe(20)
    expect(page.documents.value.map((one) => one.id)).toEqual(['d20'])
    expect(api.listDocuments).toHaveBeenLastCalledWith(
      'b1',
      { page: 1, size: 20 },
      expect.any(AbortSignal),
    )
  })
})
