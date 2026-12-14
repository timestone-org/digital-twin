/**
 * @fileoverview 知识库页的行为契约。
 *
 * ⚠ 最要紧的三条：走回退档时必须**如实说出来**（悄悄退化的表现只是「检索有点
 * 慢、有点不准」，而没有人会去查一件没人说过的事，ADR-0034 决策五）；摄取是
 * 异步的，界面上必须给得出刷新入口且有处理中的行就自己轮询（不然用户只会一直
 * 盯着一个不动的「待处理」）；写权限的入口按权限码收起来——收不住的话，用户
 * 点了才在后端撞 403。
 */
import { reactive } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { DtFilePicker, DtPagination, DtResizableLayout } from '@dt/ui'

import type {
  KnowledgeBase,
  KnowledgeCapability,
  KnowledgeDocument,
} from '@/api/knowledge'
import * as reembedding from '@/api/knowledgeReembedding'
import KnowledgePage from '@/pages/Knowledge/index.vue'
import { useRoute, RouterLink } from 'vue-router'
import { useAuthStore } from '@/stores/auth'

const api = vi.hoisted(() => ({
  readCapability: vi.fn(),
  readDocumentRaw: vi.fn(),
  listBases: vi.fn(),
  readBase: vi.fn(),
  listDocuments: vi.fn(),
  listSources: vi.fn(),
  createSource: vi.fn(),
  updateSourceMetadata: vi.fn(),
  detachSource: vi.fn(),
  syncSource: vi.fn(),
  createBase: vi.fn(),
  updateBaseMetadata: vi.fn(),
  deleteBase: vi.fn(),
  uploadDocument: vi.fn(),
  reparseDocument: vi.fn(),
  deleteDocument: vi.fn(),
  searchBase: vi.fn(),
}))

vi.mock('@/api/knowledge', () => api)

vi.mock('vue-router', () => {
  const route = reactive({
    path: '/knowledge',
    query: { baseId: undefined as string | undefined },
  })
  return {
    useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
    useRoute: () => route,
    RouterLink: { props: ['to'], template: '<a><slot /></a>' },
  }
})

const confirmSpy = vi.fn<() => Promise<boolean>>()
const toastSuccess = vi.fn()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useConfirm: () => ({ ask: confirmSpy }),
    useToast: () => ({
      success: toastSuccess,
      error: vi.fn(),
      info: vi.fn(),
      warning: vi.fn(),
    }),
  }
})

const READY: KnowledgeCapability = {
  isEmbeddingEnabled: true,
  isModelEnabled: true,
  isAsrEnabled: false,
  sourceKinds: [],
  strategies: ['naive', 'hybrid', 'agentic'],
  readyStrategies: ['naive', 'hybrid', 'agentic'],
  acceptedSuffixes: ['.md', '.txt', '.docx', '.xlsx', '.pptx'],
  index: { vector: 'pgvector', keyword: 'trgm', reason: '' },
  rerank: {
    isEnabled: false,
    model: '',
    reason: '还没给「知识库重排」分配模型',
  },
}

const BASE: KnowledgeBase = {
  id: 'b1',
  name: '运维手册',
  description: '',
  strategy: 'hybrid',
  embeddingModel: 'text-embedding-3-small',
  dimensions: 1536,
  documentCount: 2,
  createdAt: '2026-09-01T00:00:00.000Z',
}

function documentOf(patch: Partial<KnowledgeDocument>): KnowledgeDocument {
  return {
    id: 'd1',
    title: '一号机组.docx',
    status: 'ready',
    failureReason: '',
    chunkCount: 12,
    sizeBytes: 2048,
    hasRaw: true,
    createdAt: '2026-09-01T00:00:00.000Z',
    readyAt: '2026-09-01T00:01:00.000Z',
    ...patch,
  }
}

/** 一个能按名字放行的迟到者。 */
function deferred<T>(): { promise: Promise<T>; settle: (value: T) => void } {
  let settle: (value: T) => void = () => undefined
  const promise = new Promise<T>((resolve) => {
    settle = resolve
  })
  return { promise, settle }
}

function signIn(codes: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    id: 'u1',
    username: 'demo-user',
    permissions: codes,
    role_permissions: codes,
  } as never
  auth.accessToken = 'token'
}

beforeEach(() => {
  setActivePinia(createPinia())
  Object.assign(useRoute().query, { baseId: undefined })
  vi.resetAllMocks()
  api.readCapability.mockResolvedValue({
    ...READY,
    sourceKinds: ['upload', 'platform'],
    supportsBaseMetadata: true,
  })
  api.listSources.mockResolvedValue([])
  api.listBases.mockResolvedValue([BASE])
  api.readBase.mockResolvedValue(BASE)
  api.listDocuments.mockResolvedValue([documentOf({})])
})

enableAutoUnmount(afterEach)

afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const ALL_CODES = ['knowledge:use', 'knowledge:write', 'knowledge:manage']

async function render(codes: string[] = ALL_CODES) {
  signIn(codes)
  const wrapper = mount(KnowledgePage, { attachTo: document.body })
  await flushPromises()
  return wrapper
}

it.each([
  { codes: ['knowledge:use'] },
  { codes: ['knowledge:use', 'knowledge:write'] },
])(
  '非管理账号 $codes 可见向量状态并阅读文档，没有重嵌管理入口',
  async ({ codes }) => {
    const tasks = vi
      .spyOn(reembedding, 'latestReembedding')
      .mockResolvedValue(null)
    const changed = { ...BASE, vectorStatus: 'space_mismatch' }
    api.listBases.mockResolvedValue([changed])
    api.readBase.mockResolvedValue(changed)
    const wrapper = await render(codes)
    expect(wrapper.text()).toContain('向量空间已变更')
    expect(wrapper.text()).toContain('当前使用关键词检索')
    expect(wrapper.text()).toContain(documentOf({}).title)
    expect(buttonOf(wrapper, '整库重嵌')).toBeUndefined()
    expect(tasks).not.toHaveBeenCalled()
  },
)

it('刷新状态后按已发布的索引更新模型和维数', async () => {
  api.listBases.mockResolvedValue([{ ...BASE, vectorStatus: 'space_mismatch' }])
  api.readBase.mockResolvedValue({
    ...BASE,
    embeddingModel: '新档案模型',
    dimensions: 8,
    vectorStatus: 'ready',
  })
  const wrapper = await render(['knowledge:use'])
  await wrapper.get('button[aria-label="刷新状态"]').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('新档案模型')
  expect(wrapper.text()).toContain('向量索引可用')
  expect(wrapper.text()).not.toContain('向量空间已变更')
})

it('具有管理权限的账号可从已选知识库预检整库重嵌', async () => {
  const tasks = vi
    .spyOn(reembedding, 'latestReembedding')
    .mockResolvedValue(null)
  const base = { ...BASE, vectorStatus: 'space_mismatch' }
  api.listBases.mockResolvedValue([base])
  api.readBase.mockResolvedValue(base)
  const wrapper = await render(ALL_CODES)
  expect(buttonOf(wrapper, '整库重嵌')).toBeDefined()
  expect(tasks).toHaveBeenCalledExactlyOnceWith(
    BASE.id,
    expect.any(AbortSignal),
  )
})

it('旧服务没有向量状态时保留原模型且不请求管理接口', async () => {
  const tasks = vi
    .spyOn(reembedding, 'latestReembedding')
    .mockResolvedValue(null)
  const wrapper = await render(ALL_CODES)
  expect(wrapper.text()).toContain(BASE.embeddingModel)
  expect(buttonOf(wrapper, '整库重嵌')).toBeUndefined()
  expect(tasks).not.toHaveBeenCalled()
})

it('预检期间失去管理权限会关闭操作而保留文档', async () => {
  const base = { ...BASE, vectorStatus: 'space_mismatch' }
  api.listBases.mockResolvedValue([base])
  api.readBase.mockResolvedValue(base)
  vi.spyOn(reembedding, 'latestReembedding').mockResolvedValue(null)
  const pending = vi
    .spyOn(reembedding, 'previewReembedding')
    .mockImplementation(
      (_id, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new Error('已关闭'))),
        ),
    )
  const start = vi.spyOn(reembedding, 'startReembedding')
  const wrapper = await render(ALL_CODES)
  await buttonOf(wrapper, '整库重嵌')?.trigger('click')
  await flushPromises()
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    '整库重嵌预检',
  )
  signIn(['knowledge:use'])
  await flushPromises()
  expect(pending.mock.calls[0]?.[1].aborted).toBe(true)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(wrapper.text()).toContain(documentOf({}).title)
  expect(start).not.toHaveBeenCalled()
})

function buttonOf(wrapper: VueWrapper, label: string) {
  return wrapper.findAll('button').find((one) => one.text() === label)
}

/** 弹窗 Teleport 到 body，wrapper 里找不到，只能从 body 找。 */
function modalButton(label: string): HTMLButtonElement {
  const found = [...document.body.querySelectorAll('.dt-modal button')].find(
    (one) => one.textContent?.trim() === label,
  )
  if (!(found instanceof HTMLButtonElement)) {
    throw new Error(`弹窗里没有「${label}」按钮`)
  }
  return found
}

function modalField(selector: string): HTMLInputElement | HTMLTextAreaElement {
  const found = document.body.querySelector(`.dt-modal ${selector}`)
  if (
    !(found instanceof HTMLInputElement) &&
    !(found instanceof HTMLTextAreaElement)
  ) {
    throw new Error(`弹窗里没有 ${selector}`)
  }
  return found
}

function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  field.value = value
  field.dispatchEvent(new Event('input'))
}

async function search(wrapper: VueWrapper, query: string): Promise<void> {
  await wrapper.find('input[type="search"]').setValue(query)
  await buttonOf(wrapper, '检索')?.trigger('click')
  await flushPromises()
}

describe('首屏', () => {
  it('知识库、文档和检索区块使用嵌套的可调整布局', async () => {
    const wrapper = await render()
    const layouts = wrapper.findAllComponents(DtResizableLayout)
    expect(layouts).toHaveLength(2)
    expect(layouts[0]?.props('storageKey')).toBe('dt.knowledge.layout')
    expect(layouts[0]?.props('panes')).toMatchObject([
      { id: 'bases' },
      { id: 'detail' },
    ])
    expect(layouts[1]?.props('storageKey')).toBe(
      'dt.knowledge.documents-layout',
    )
    expect(layouts[1]?.props('panes')).toMatchObject([
      { id: 'documents' },
      { id: 'search' },
    ])
    expect(layouts[1]?.attributes('style')).toContain('min-height: 32rem')
    expect(wrapper.get('main aside').text()).toContain('运维手册')
    expect(layouts[1]?.text()).toContain('一号机组.docx')
    expect(wrapper.find('input[type="search"]').exists()).toBe(true)
  })

  it('取能力与库清单，选中第一个并列出它的文档', async () => {
    const wrapper = await render()

    expect(api.readCapability).toHaveBeenCalledTimes(1)
    expect(api.listDocuments.mock.calls[0]?.[0]).toBe('b1')
    expect(wrapper.text()).toContain('运维手册')
    expect(wrapper.text()).toContain('一号机组.docx')
    expect(wrapper.text()).toContain('已就绪')
    expect(wrapper.text()).toContain('共 1 份 · 1 份已就绪')
  })

  it('一个库都没有时左右都是空态，不是一张空表', async () => {
    api.listBases.mockResolvedValue([])

    const wrapper = await render()

    expect(wrapper.text()).toContain('暂无知识库')
    expect(wrapper.text()).toContain('选择一个知识库')
  })

  it('左栏的未建索引与嵌入档分开说', async () => {
    // ⚠ 不说的话，用户会对着一个永远搜不到东西的库反复上传
    api.listBases.mockResolvedValue([
      BASE,
      { ...BASE, id: 'b2', name: '新库', embeddingModel: null },
    ])

    const wrapper = await render()

    expect(wrapper.text()).toContain('text-embedding-3-small')
    expect(wrapper.text()).toContain('未建索引')
  })

  it('选中的那一行标 aria-current，读屏才知道当前在哪个库', async () => {
    api.listBases.mockResolvedValue([BASE, { ...BASE, id: 'b2', name: '乙' }])

    const wrapper = await render()

    const current = wrapper.findAll('button[aria-current="true"]')
    expect(current).toHaveLength(1)
    expect(current[0]?.text()).toContain('运维手册')
  })

  it('详情头摆出策略、嵌入档与向量维数', async () => {
    const wrapper = await render()

    expect(wrapper.text()).toContain('混合')
    expect(wrapper.text()).toContain('向量维数')
    expect(wrapper.text()).toContain('1536')
  })
})

describe('如实报索引的毛病', () => {
  it('维数对不上时把原因摆在页面上', async () => {
    api.readCapability.mockResolvedValue({
      ...READY,
      index: {
        vector: 'pgvector',
        keyword: 'trgm',
        reason:
          '这套部署的向量列是 1536 维，而分配的嵌入模型算出来的是 1024 维',
      },
      rerank: {
        isEnabled: false,
        model: '',
        reason: '还没给「知识库重排」分配模型',
      },
    })

    const wrapper = await render()

    expect(wrapper.text()).toContain('1024 维')
  })

  it('一切正常时不摆这条提示', async () => {
    // ⚠ 断言挑的是提示里独有的那半句：页面别处本来就写着「向量维数 1536」，
    // 拿「维数」去断言的话，这条用例永远红着而提示其实没出现
    const wrapper = await render()

    expect(wrapper.text()).not.toContain('1024 维')
  })
})

describe('没接嵌入模型', () => {
  it('先说清楚并指去模型管理，传文档不可点', async () => {
    api.readCapability.mockResolvedValue({
      ...READY,
      isEmbeddingEnabled: false,
    })

    const wrapper = await render()

    expect(wrapper.text()).toContain('尚未为「知识库嵌入」分配模型')
    const picker = wrapper
      .findAll('button')
      .find((one) => one.text().includes('传文档'))
    expect(picker?.attributes('disabled')).toBeDefined()
  })

  it('管理员可从阻塞提示直达嵌入用途，重读服务能力后才恢复上传', async () => {
    const returnBase = { ...BASE, id: 'b2', name: '巡检记录' }
    Object.assign(useRoute().query, { baseId: returnBase.id })
    api.listBases.mockResolvedValue([BASE, returnBase])
    api.readCapability
      .mockResolvedValueOnce({ ...READY, isEmbeddingEnabled: false })
      .mockResolvedValue(READY)
    const wrapper = await render([...ALL_CODES, 'llm:view', 'llm:manage'])
    const link = wrapper
      .findAllComponents(RouterLink)
      .find((item) => item.text().includes('配置知识库嵌入'))
    expect(link?.props('to')).toEqual({
      path: '/system/models',
      query: { purpose: 'knowledge.embedding', baseId: 'b2' },
    })
    expect(wrapper.get('button[aria-current="true"]').text()).toContain(
      '巡检记录',
    )
    expect(wrapper.getComponent(DtFilePicker).props('disabled')).toBe(true)
    await wrapper
      .findAll('button')
      .find((item) => item.text() === '重新检查')
      ?.trigger('click')
    await flushPromises()
    expect(wrapper.getComponent(DtFilePicker).props('disabled')).toBe(false)
  })

  it('缺少分配权限时显示需要告知管理员的用途', async () => {
    api.readCapability.mockResolvedValue({
      ...READY,
      isEmbeddingEnabled: false,
    })
    const wrapper = await render([...ALL_CODES, 'llm:view'])
    expect(wrapper.text()).toContain('请联系管理员分配「知识库嵌入」模型')
    expect(
      wrapper
        .findAllComponents(RouterLink)
        .some((item) => item.text().includes('配置知识库嵌入')),
    ).toBe(false)
  })

  it('接好了就不摆这条', async () => {
    const wrapper = await render()

    expect(wrapper.text()).not.toContain('尚未为「知识库嵌入」分配模型')
  })
})

describe('文档表', () => {
  it('已选库落出第一页后上传，左栏仍显示真实计数', async () => {
    const firstPage = Array.from({ length: 100 }, (_, i) => ({
      ...BASE,
      id: `b${i + 1}`,
      name: `库${i + 1}`,
      documentCount: 0,
    }))
    firstPage[0] = { ...BASE, documentCount: 0 }
    api.listBases
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValue(firstPage.slice(1))
    api.readBase.mockResolvedValue({ ...BASE, documentCount: 5 })
    api.uploadDocument.mockResolvedValue(documentOf({}))
    const wrapper = await render()

    wrapper
      .findComponent(DtFilePicker)
      .vm.$emit('select', [new File(['a'], 'a.md')])
    await flushPromises()

    expect(wrapper.find('button[aria-current="true"]').text()).toContain(
      '5 份文档',
    )
    expect(api.readBase).toHaveBeenCalledWith(BASE.id, expect.any(AbortSignal))
  })

  it('上传成功后左栏立即显示服务端文档数', async () => {
    api.readBase.mockResolvedValue({ ...BASE, documentCount: 1 })
    api.listBases
      .mockResolvedValueOnce([{ ...BASE, documentCount: 0 }])
      .mockResolvedValue([{ ...BASE, documentCount: 1 }])
    api.uploadDocument.mockResolvedValue(documentOf({}))
    const wrapper = await render()
    expect(wrapper.find('button[aria-current="true"]').text()).toContain(
      '0 份文档',
    )

    wrapper
      .findComponent(DtFilePicker)
      .vm.$emit('select', [new File(['测试'], '测试.md')])
    await flushPromises()

    expect(wrapper.find('button[aria-current="true"]').text()).toContain(
      '1 份文档',
    )
  })

  it('删除成功后左栏显示减少的文档数', async () => {
    api.readBase.mockResolvedValue({ ...BASE, documentCount: 1 })
    confirmSpy.mockResolvedValue(true)
    api.deleteDocument.mockResolvedValue(undefined)
    api.listBases
      .mockResolvedValueOnce([BASE])
      .mockResolvedValue([{ ...BASE, documentCount: 1 }])
    const wrapper = await render()

    await wrapper.find('button[aria-label="删除文档"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('button[aria-current="true"]').text()).toContain(
      '1 份文档',
    )
  })

  it('失败原因直接显示在行里', async () => {
    // ⚠ 藏进详情的话，用户只看得到一个红色的「失败」
    api.listDocuments.mockResolvedValue([
      documentOf({
        status: 'failed',
        failureReason: '认不出 .pdf 是什么格式',
        chunkCount: 0,
      }),
    ])

    const wrapper = await render()

    expect(wrapper.text()).toContain('失败')
    expect(wrapper.text()).toContain('认不出 .pdf 是什么格式')
  })

  it('中间状态各有各的说法，不都叫处理中', async () => {
    api.listDocuments.mockResolvedValue([
      documentOf({ id: 'd1', status: 'parsing' }),
      documentOf({ id: 'd2', status: 'embedding' }),
      documentOf({ id: 'd3', status: 'indexing' }),
    ])

    const wrapper = await render()

    expect(wrapper.text()).toContain('解析中')
    expect(wrapper.text()).toContain('嵌入中')
    expect(wrapper.text()).toContain('建索引中')
  })

  it('摄取是异步的，所以给得出刷新入口', async () => {
    const wrapper = await render()
    const refresh = wrapper.find('button[aria-label="刷新状态"]')
    expect(refresh.exists()).toBe(true)

    await refresh.trigger('click')
    await flushPromises()

    expect(api.listDocuments).toHaveBeenCalledTimes(2)
  })

  it('重新解析打对端点并提示已排队', async () => {
    api.reparseDocument.mockResolvedValue(documentOf({}))
    const wrapper = await render()

    await buttonOf(wrapper, '重新解析')?.trigger('click')
    await flushPromises()

    expect(api.reparseDocument).toHaveBeenCalledWith('d1')
    expect(toastSuccess).toHaveBeenCalledWith('已重新排队解析')
  })

  it('处理中不能开启另一个摄取期次', async () => {
    api.listDocuments.mockResolvedValue([
      documentOf({ id: 'd1', status: 'parsing' }),
    ])
    const wrapper = await render()
    const reparse = buttonOf(wrapper, '重新解析')

    expect(reparse?.attributes('disabled')).toBeDefined()
    await reparse?.trigger('click')

    expect(api.reparseDocument).not.toHaveBeenCalled()
  })

  it('删除先问一句，取消就一个接口都不打', async () => {
    confirmSpy.mockResolvedValue(false)
    const wrapper = await render()

    await wrapper.find('button[aria-label="删除文档"]').trigger('click')
    await flushPromises()

    expect(confirmSpy).toHaveBeenCalledWith(
      expect.objectContaining({ danger: true, confirmText: '删除' }),
    )
    expect(api.deleteDocument).not.toHaveBeenCalled()
  })

  it('确认后才删，删完重取一次', async () => {
    confirmSpy.mockResolvedValue(true)
    api.deleteDocument.mockResolvedValue(undefined)
    const wrapper = await render()

    await wrapper.find('button[aria-label="删除文档"]').trigger('click')
    await flushPromises()

    expect(api.deleteDocument).toHaveBeenCalledWith('d1')
    expect(api.listDocuments).toHaveBeenCalledTimes(2)
    expect(toastSuccess).toHaveBeenCalledWith('已删除文档')
  })
})

describe('摄取轮询', () => {
  it('有处理中的行就每 5 秒重取，全部到终态即停', async () => {
    vi.useFakeTimers()
    api.listDocuments
      .mockResolvedValueOnce([documentOf({ status: 'parsing' })])
      .mockResolvedValue([documentOf({})])
    signIn(ALL_CODES)
    mount(KnowledgePage, { attachTo: document.body })
    await vi.advanceTimersByTimeAsync(0)
    expect(api.listDocuments).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(5000)
    expect(api.listDocuments).toHaveBeenCalledTimes(2)

    // 已到终态：再走几个周期也不该有新请求
    await vi.advanceTimersByTimeAsync(15000)
    expect(api.listDocuments).toHaveBeenCalledTimes(2)
  })

  it('全是终态就一次都不轮', async () => {
    vi.useFakeTimers()
    signIn(ALL_CODES)
    mount(KnowledgePage, { attachTo: document.body })
    await vi.advanceTimersByTimeAsync(0)

    await vi.advanceTimersByTimeAsync(15000)

    expect(api.listDocuments).toHaveBeenCalledTimes(1)
  })

  it('离开页面就停，不对着一个没人看的状态打接口', async () => {
    vi.useFakeTimers()
    api.listDocuments.mockResolvedValue([documentOf({ status: 'parsing' })])
    signIn(ALL_CODES)
    const wrapper = mount(KnowledgePage, { attachTo: document.body })
    await vi.advanceTimersByTimeAsync(5000)
    expect(api.listDocuments).toHaveBeenCalledTimes(2)

    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(10000)

    expect(api.listDocuments).toHaveBeenCalledTimes(2)
  })
})

describe('上传', () => {
  it('进度条上写着正在传哪一份，传完提示份数', async () => {
    const slow = deferred<KnowledgeDocument>()
    api.uploadDocument.mockReturnValue(slow.promise)
    const wrapper = await render()

    wrapper
      .findComponent(DtFilePicker)
      .vm.$emit('select', [new File(['a'], 'a.md', { type: 'text/markdown' })])
    await flushPromises()
    expect(wrapper.text()).toContain('正在上传 a.md')

    slow.settle(documentOf({ id: 'd2', title: 'a.md', status: 'pending' }))
    await flushPromises()

    expect(wrapper.text()).not.toContain('正在上传')
    expect(toastSuccess).toHaveBeenCalledWith('已传 1 份文档，后台正在处理')
  })

  it('传炸了不弹成功提示，错误留在页面上', async () => {
    api.uploadDocument.mockRejectedValue(new Error('存储满了'))
    const wrapper = await render()

    wrapper
      .findComponent(DtFilePicker)
      .vm.$emit('select', [new File(['a'], 'a.md', { type: 'text/markdown' })])
    await flushPromises()

    expect(toastSuccess).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('存储满了')
  })
})

describe('检索试验台', () => {
  it('召回带出处，序号、命中词与正文对得上', async () => {
    // ⚠ 指不出出处的召回，用户没法核对，也就判断不了这个库配得对不对
    api.searchBase.mockResolvedValue({
      hits: [
        {
          chunkId: 'c1',
          documentTitle: '一号机组.xlsx',
          where: '1月 · 第 3 行',
          headingPath: '运行 > 参数',
          text: '主蒸汽压力上限 9.8 MPa',
          score: 0.91,
          why: '向量 + 关键词双路命中',
        },
      ],
      strategy: 'hybrid',
      note: '',
    })
    const wrapper = await render()

    await search(wrapper, '主蒸汽压力')

    expect(api.searchBase).toHaveBeenCalledWith(
      'b1',
      '主蒸汽压力',
      '',
      expect.any(AbortSignal),
    )
    expect(wrapper.text()).toContain('[1]')
    expect(wrapper.text()).toContain('一号机组.xlsx')
    expect(wrapper.text()).toContain('1月 · 第 3 行')
    expect(wrapper.text()).toContain('运行 > 参数')
    expect(wrapper.text()).toContain('向量 + 关键词双路命中')
    expect(wrapper.text()).toContain('主蒸汽压力上限 9.8 MPa')
    expect(wrapper.find('mark').text()).toBe('主蒸汽压力')
  })

  it('高亮按发出去的那句算，输入框里再改也不跟着跑', async () => {
    api.searchBase.mockResolvedValue({
      hits: [
        {
          chunkId: 'c1',
          documentTitle: '一号机组.xlsx',
          where: '',
          headingPath: '',
          text: '锅炉给水温度',
          score: 0.5,
          why: '',
        },
      ],
      strategy: 'hybrid',
      note: '',
    })
    const wrapper = await render()
    await search(wrapper, '给水')

    await wrapper.find('input[type="search"]').setValue('温度')

    expect(wrapper.find('mark').text()).toBe('给水')
  })

  it('退化的那一路要说出来，不能让人当成库里就这些', async () => {
    api.searchBase.mockResolvedValue({
      hits: [],
      strategy: 'naive',
      note: '这套部署没接嵌入档，本次只走了关键词那一路',
    })
    const wrapper = await render()

    await search(wrapper, '主蒸汽压力')

    expect(wrapper.text()).toContain('只走了关键词那一路')
    expect(wrapper.text()).toContain('当前知识库未找到匹配内容')
    expect(wrapper.find('mark').exists()).toBe(false)
  })

  it('后端说检索不了时，把那句话原样摆出来', async () => {
    // ⚠ 换成一句「操作失败」的话，用户查不到该去配什么
    api.searchBase.mockRejectedValue(
      new Error('这个库还没建过索引，先传几份文档等它就绪'),
    )
    const wrapper = await render()

    await search(wrapper, '锅炉')

    expect(wrapper.text()).toContain('先传几份文档等它就绪')
  })
})

describe('建库', () => {
  it('顶栏的新建走弹窗，建成后排到最前并切过去', async () => {
    api.createBase.mockResolvedValue({ ...BASE, id: 'b9', name: '新规程' })
    const wrapper = await render()

    await buttonOf(wrapper, '新建知识库')?.trigger('click')
    await flushPromises()
    type(modalField('input[type="text"]'), '新规程')
    type(modalField('textarea'), '锅炉启停规程')
    await flushPromises()
    modalButton('创建').click()
    await flushPromises()

    expect(api.createBase).toHaveBeenCalledWith(
      '新规程',
      '锅炉启停规程',
      'hybrid',
    )
    expect(document.body.querySelector('.dt-modal')).toBeNull()
    expect(wrapper.text()).toContain('新规程')
    expect(api.listDocuments).toHaveBeenLastCalledWith('b9', expect.anything())
  })

  it('名字空着时创建键按不下去', async () => {
    const wrapper = await render()

    await buttonOf(wrapper, '新建知识库')?.trigger('click')
    await flushPromises()

    expect(modalButton('创建').disabled).toBe(true)
    expect(api.createBase).not.toHaveBeenCalled()
  })

  it('建库炸了那句话显示在弹窗里，弹窗不关', async () => {
    api.createBase.mockRejectedValue(new Error('同名的库已经有了'))
    const wrapper = await render()

    await buttonOf(wrapper, '新建知识库')?.trigger('click')
    await flushPromises()
    type(modalField('input[type="text"]'), '运维手册')
    await flushPromises()
    modalButton('创建').click()
    await flushPromises()

    const modal = document.body.querySelector('.dt-modal')
    expect(modal).not.toBeNull()
    expect(modal?.textContent).toContain('同名的库已经有了')
    // 只在弹窗里说一遍：页面顶上那条错误不该同时冒出来、关窗后还挂着
    const outside = wrapper.text().replace(modal?.textContent ?? '', '')
    expect(outside).not.toContain('同名的库已经有了')
  })

  it('左栏空态里也有新建入口', async () => {
    api.listBases.mockResolvedValue([])
    const wrapper = await render()

    const entries = wrapper
      .findAll('button')
      .filter((one) => one.text() === '新建知识库')

    expect(entries).toHaveLength(2)
  })
})

describe('编辑知识库', () => {
  it('旧服务缺编辑能力标志时仍能读取和刷新', async () => {
    api.readCapability.mockResolvedValue({ ...READY })
    const wrapper = await render()
    expect(wrapper.find('button[aria-label="编辑知识库"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="刷新状态"]').exists()).toBe(true)
    expect(wrapper.text()).toContain(BASE.name)
  })

  it('填入现有元数据，只保存改过的描述并保留选库', async () => {
    const wrapper = await render()
    api.updateBaseMetadata.mockResolvedValue({ ...BASE, description: '新描述' })
    await wrapper.get('button[aria-label="编辑知识库"]').trigger('click')
    await flushPromises()
    expect(modalField('input[type="text"]').value).toBe(BASE.name)
    expect(modalField('textarea').value).toBe(BASE.description)
    type(modalField('textarea'), '新描述')
    await flushPromises()
    modalButton('保存').click()
    await flushPromises()
    expect(api.updateBaseMetadata).toHaveBeenCalledWith(BASE.id, {
      description: '新描述',
    })
    expect(wrapper.text()).toContain('新描述')
    expect(document.body.querySelector('.dt-modal')).toBeNull()
  })

  it('保存失败保留原输入并显示原因', async () => {
    const wrapper = await render()
    api.updateBaseMetadata.mockRejectedValue(new Error('库暂时无法保存'))
    await wrapper.get('button[aria-label="编辑知识库"]').trigger('click')
    await flushPromises()
    type(modalField('input[type="text"]'), '新库名')
    await flushPromises()
    modalButton('保存').click()
    await flushPromises()
    expect(modalField('input[type="text"]').value).toBe('新库名')
    expect(document.body.querySelector('.dt-modal')?.textContent).toContain(
      '库暂时无法保存',
    )
    expect(wrapper.get('h2[title]').text()).toBe(BASE.name)
  })
  it('先前库的迟到回执不能改动新库的编辑弹窗', async () => {
    const other = { ...BASE, id: 'b2', name: '乙库' }
    api.listBases.mockResolvedValue([BASE, other])
    const pending = deferred<KnowledgeBase>()
    api.updateBaseMetadata.mockReturnValue(pending.promise)
    const wrapper = await render()
    await wrapper.get('button[aria-label="编辑知识库"]').trigger('click')
    await flushPromises()
    type(modalField('input[type="text"]'), '甲的新名字')
    await flushPromises()
    modalButton('保存').click()
    await flushPromises()
    modalButton('取消').click()
    await flushPromises()
    await wrapper.get('span[title="乙库"]').trigger('click')
    await flushPromises()
    await wrapper.get('button[aria-label="编辑知识库"]').trigger('click')
    await flushPromises()
    pending.settle({ ...BASE, name: '甲的新名字' })
    await flushPromises()
    expect(modalField('input[type="text"]').value).toBe('乙库')
    expect(wrapper.get('h2[title]').text()).toBe('乙库')
    expect(wrapper.text()).toContain('甲的新名字')
  })
})

describe('删除知识库', () => {
  it('先问一句，取消就不打接口', async () => {
    confirmSpy.mockResolvedValue(false)
    const wrapper = await render()

    await wrapper.find('button[aria-label="删除知识库"]').trigger('click')
    await flushPromises()

    expect(confirmSpy).toHaveBeenCalledWith(
      expect.objectContaining({ title: '删除知识库', danger: true }),
    )
    expect(api.deleteBase).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('运维手册')
  })

  it('确认后删掉，左右一起回到空态', async () => {
    confirmSpy.mockResolvedValue(true)
    api.deleteBase.mockResolvedValue(undefined)
    const wrapper = await render()

    await wrapper.find('button[aria-label="删除知识库"]').trigger('click')
    await flushPromises()

    expect(api.deleteBase).toHaveBeenCalledWith('b1')
    expect(toastSuccess).toHaveBeenCalledWith('已删除知识库')
    expect(wrapper.text()).toContain('暂无知识库')
    expect(wrapper.text()).toContain('选择一个知识库')
  })
})

describe('原件预览', () => {
  it('点文档名就打开预览，并去取那一份的字节', async () => {
    api.readDocumentRaw.mockResolvedValue(new Blob(['# 标题']))
    const wrapper = await render()

    await buttonOf(wrapper, '一号机组.docx')?.trigger('click')
    await flushPromises()

    expect(api.readDocumentRaw.mock.calls[0]?.[0]).toBe('d1')
    expect(document.body.textContent).toContain('下载原件')
  })

  it('右边那个眼睛图标是同一个入口', async () => {
    api.readDocumentRaw.mockResolvedValue(new Blob(['# 标题']))
    const wrapper = await render()

    const eye = wrapper
      .findAll('button')
      .find((one) => one.attributes('aria-label') === '预览原件')
    await eye?.trigger('click')
    await flushPromises()

    expect(api.readDocumentRaw).toHaveBeenCalledTimes(1)
  })

  it('⚠ 关掉之后再点同一份还能打开：关的时候要把选中的那份也放掉', async () => {
    api.readDocumentRaw.mockResolvedValue(new Blob(['# 标题']))
    const wrapper = await render()

    await buttonOf(wrapper, '一号机组.docx')?.trigger('click')
    await flushPromises()
    modalButton('关闭').click()
    await flushPromises()
    expect(document.body.querySelector('.dt-modal')).toBeNull()

    await buttonOf(wrapper, '一号机组.docx')?.trigger('click')
    await flushPromises()

    expect(api.readDocumentRaw).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain('下载原件')
  })

  it('没有原件的那一行不摆预览入口', async () => {
    api.listDocuments.mockResolvedValue([
      documentOf({ id: 'd9', title: '外部系统的一条记录', hasRaw: false }),
    ])
    const wrapper = await render()

    expect(buttonOf(wrapper, '外部系统的一条记录')).toBeUndefined()
    expect(
      wrapper
        .findAll('button')
        .some((one) => one.attributes('aria-label') === '预览原件'),
    ).toBe(false)
  })

  it('只读账号照样看得了原件——看原件不是写操作', async () => {
    api.readDocumentRaw.mockResolvedValue(new Blob(['# 标题']))
    const wrapper = await render(['knowledge:use'])

    expect(buttonOf(wrapper, '重新解析')).toBeUndefined()
    const eye = wrapper
      .findAll('button')
      .find((one) => one.attributes('aria-label') === '预览原件')
    await eye?.trigger('click')
    await flushPromises()

    expect(api.readDocumentRaw).toHaveBeenCalledTimes(1)
  })
})

describe('权限', () => {
  it('只有 use 时看不到建库、传文档与改文档的入口', async () => {
    // ⚠ 收不住的话，用户点了才在后端撞 403，而那时他已经选完文件了
    const wrapper = await render(['knowledge:use'])

    const labels = wrapper.findAll('button').map((one) => one.text())
    expect(labels).not.toContain('新建知识库')
    expect(wrapper.find('button[aria-label="编辑知识库"]').exists()).toBe(false)
    expect(labels).not.toContain('重新解析')
    expect(wrapper.find('button[aria-label="删除文档"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="删除知识库"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('传文档')
  })

  it('有 write 但没有 manage 时，能改文档不能建库删库', async () => {
    const wrapper = await render(['knowledge:use', 'knowledge:write'])

    const labels = wrapper.findAll('button').map((one) => one.text())
    expect(labels).toContain('重新解析')
    expect(labels).not.toContain('新建知识库')
    expect(wrapper.find('button[aria-label="编辑知识库"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="删除知识库"]').exists()).toBe(false)
  })

  it('试验台上把重排接没接如实说出来', async () => {
    // ⚠ 没接时召回按融合名次给出：谁都没说过这一路在哪一档上的话，
    // 「质量跟别处不一样」是查不动的
    const wrapper = await render()
    expect(wrapper.text()).toContain('未启用重排')
    expect(wrapper.text()).toContain('还没给「知识库重排」分配模型')
  })
})

describe('知识来源入口', () => {
  it('提供来源配置入口并解释同步后的资料可见范围', async () => {
    const wrapper = await render()
    const entry = buttonOf(wrapper, '来源配置')
    expect(entry?.exists()).toBe(true)
    await entry?.trigger('click')
    await flushPromises()
    expect(api.listSources).toHaveBeenCalledWith('b1', expect.any(AbortSignal))
    expect(document.body.textContent).toContain('knowledge:use')
    expect(document.body.textContent).toContain('不保存凭据')
  })

  it('管理员只提交来源的实际更改，已有导入的路径与记录字段只读', async () => {
    const src = {
      id: 's1',
      baseId: 'b1',
      kind: 'platform',
      name: '台账来源',
      canChangeIdentity: false,
      config: {
        path: '/api/v1/platform/items',
        id_field: 'row_id',
        title_field: 'label',
      },
      lastSyncedAt: null,
      lastError: '',
    }
    api.listSources.mockResolvedValue([src])
    api.updateSourceMetadata.mockResolvedValue({ ...src, name: '导入资料' })
    const wrapper = await render()
    await buttonOf(wrapper, '来源配置')?.trigger('click')
    await flushPromises()
    modalButton('编辑').click()
    await flushPromises()
    const inputs = Array.from(
      document.body.querySelectorAll<HTMLInputElement>('.dt-modal input'),
    )
    expect(
      inputs.find((field) => field.value === '/api/v1/platform/items')
        ?.disabled,
    ).toBe(true)
    expect(inputs.find((field) => field.value === 'row_id')?.disabled).toBe(
      true,
    )
    const title = inputs.find((field) => field.value === '台账来源')
    if (title === undefined) throw new Error('没有现有来源名称')
    type(title, '导入资料')
    await flushPromises()
    modalButton('保存来源').click()
    await flushPromises()
    expect(api.updateSourceMetadata).toHaveBeenCalledWith('s1', {
      name: '导入资料',
    })
    expect(document.body.textContent).toContain('导入资料')
  })

  it('确认解绑之前保留来源，确认后只移除来源', async () => {
    api.listSources.mockResolvedValue([
      {
        id: 's1',
        baseId: 'b1',
        kind: 'platform',
        name: '台账来源',
        canChangeIdentity: true,
        config: { path: '/api/v1/platform/items' },
        lastSyncedAt: null,
        lastError: '',
      },
    ])
    api.detachSource.mockResolvedValue(undefined)
    const wrapper = await render()
    await buttonOf(wrapper, '来源配置')?.trigger('click')
    await flushPromises()
    confirmSpy.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    modalButton('解绑').click()
    await flushPromises()
    expect(api.detachSource).not.toHaveBeenCalled()
    modalButton('解绑').click()
    await flushPromises()
    expect(api.detachSource).toHaveBeenCalledWith('s1')
    expect(confirmSpy).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('保留') }),
    )
    expect(api.deleteDocument).not.toHaveBeenCalled()
  })

  it('只读账号可查看来源但没有添加和同步入口', async () => {
    api.listSources.mockResolvedValue([
      {
        id: 's1',
        baseId: 'b1',
        kind: 'platform',
        name: '台账来源',
        config: {},
        lastSyncedAt: null,
        lastError: '',
      },
    ])
    const wrapper = await render(['knowledge:use'])
    await buttonOf(wrapper, '来源配置')?.trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('台账来源')
    expect(document.body.textContent).not.toContain('添加来源')
    expect(
      document.body.querySelector('button[aria-label="同步台账来源"]'),
    ).toBeNull()
  })

  it('未选库不能配置来源，避免把来源挂错库', async () => {
    api.listBases.mockResolvedValue([])
    const wrapper = await render()
    expect(buttonOf(wrapper, '来源配置')?.attributes('disabled')).toBeDefined()
  })
})

it('101库清单提供最早库的选择按钮，刷新后仍选中', async () => {
  api.listBases.mockResolvedValue([
    ...Array.from({ length: 100 }, (_, id) => ({
      ...BASE,
      id: `b${id}`,
      name: `库${id}`,
    })),
    { ...BASE, id: 'oldest', name: '最早库' },
  ])
  const wrapper = await render(['knowledge:use'])
  await flushPromises()
  const pagination = wrapper.getComponent(DtPagination)
  const lastPage = pagination
    .findAll('button')
    .find((button) => button.text() === '6')
  if (lastPage === undefined) throw new Error('第6页入口缺失')
  await lastPage.trigger('click')
  await flushPromises()
  const oldest = wrapper
    .findAll('button')
    .find((button) => button.text().includes('最早库'))
  if (oldest === undefined) throw new Error('最早库选择入口缺失')
  await oldest.trigger('click')
  await flushPromises()
  expect(api.listDocuments).toHaveBeenLastCalledWith(
    'oldest',
    expect.any(AbortSignal),
  )
  await wrapper.get('button[aria-label="刷新知识库列表"]').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('最早库')
})
describe('切库失败的整页业务隔离', () => {
  async function failedSwitch() {
    api.listBases.mockResolvedValue([BASE, { ...BASE, id: 'b2', name: 'B库' }])
    api.listDocuments
      .mockResolvedValueOnce([
        documentOf({ id: 'doc-A', title: 'A库独有文档.md' }),
      ])
      .mockRejectedValue(new Error('B库服务不可用'))
    const wrapper = await render()
    const b = wrapper
      .findAll('button')
      .find((item) => item.text().includes('B库'))
    if (!b) throw new Error('B库选择按钮缺失')
    await b.trigger('click')
    await flushPromises()
    return wrapper
  }
  it('B库读取失败后表格不再显示A库文档与其操作', async () => {
    const wrapper = await failedSwitch()
    expect(wrapper.find('[aria-current="true"]').text()).toContain('B库')
    expect(wrapper.text()).toContain('B库服务不可用')
    expect(wrapper.text()).not.toContain('A库独有文档.md')
    expect(wrapper.find('button[aria-label="删除文档"]').exists()).toBe(false)
  })
  it('B库加载失败时旧A库文档不允许误触重新解析', async () => {
    const wrapper = await failedSwitch()
    api.reparseDocument.mockResolvedValue(undefined)
    const reparse = wrapper
      .findAll('button')
      .find((item) => item.text() === '重新解析')
    if (reparse) await reparse.trigger('click')
    await flushPromises()
    expect(api.reparseDocument).not.toHaveBeenCalled()
  })
})
