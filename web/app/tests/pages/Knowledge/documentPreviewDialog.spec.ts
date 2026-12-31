/**
 * @fileoverview 知识库原件预览弹窗的内容展示、下载复用与请求取消测试。
 */
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import type { KnowledgeDocument } from '@/api/knowledge'

import KnowledgeDocumentPreview from '@/pages/Knowledge/components/KnowledgeDocumentPreview.vue'

const api = vi.hoisted(() => ({
  readDocumentPreview: vi.fn(),
  readDocumentRaw: vi.fn(),
}))
vi.mock('@/api/knowledge', () => api)

const StageStub = defineComponent({
  name: 'DocumentPreviewStage',
  props: {
    blob: { type: Blob, required: true },
    kind: { type: String, required: true },
    name: { type: String, required: true },
    text: { type: String, required: true },
  },
  template: '<div data-test="preview-stage" />',
})

const clicked: { href: string; download: string }[] = []
const objectUrlInputs: Blob[] = []

beforeEach(() => {
  api.readDocumentRaw.mockReset()
  api.readDocumentRaw.mockResolvedValue(new Blob(['# 标题\n正文']))
  api.readDocumentPreview.mockReset()
  api.readDocumentPreview.mockResolvedValue(
    new Blob(['%PDF-1.7'], { type: 'application/pdf' }),
  )
  clicked.length = 0
  objectUrlInputs.length = 0
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: (blob: Blob) => {
      objectUrlInputs.push(blob)
      return 'blob:fake/raw'
    },
    revokeObjectURL: () => undefined,
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clicked.push({ href: this.href, download: this.download })
  })
})

/**
 * 构造测试用知识库文档对象。
 * @param patch 需要覆盖的文档字段
 */
function documentOf(patch: Partial<KnowledgeDocument> = {}): KnowledgeDocument {
  return {
    id: 'd1',
    title: '冷却水系统手册.md',
    status: 'ready',
    failureReason: '',
    chunkCount: 3,
    sizeBytes: 2048,
    hasRaw: true,
    createdAt: '2026-09-01T00:00:00.000Z',
    readyAt: '2026-09-01T00:01:00.000Z',
    ...patch,
  }
}

/**
 * 挂载原件预览弹窗并等待异步状态更新。
 * @param props 弹窗显示与文档属性
 * @param stubStage 是否替换为预览画布占位组件
 */
async function render(
  props: { modelValue: boolean; document: KnowledgeDocument | null } = {
    modelValue: true,
    document: documentOf(),
  },
  stubStage = false,
): Promise<VueWrapper> {
  const wrapper = mount(KnowledgeDocumentPreview, {
    props,
    attachTo: document.body,
    global: {
      stubs: {
        Teleport: true,
        ...(stubStage ? { DocumentPreviewStage: StageStub } : {}),
      },
    },
  })
  await flushPromises()
  return wrapper
}

/**
 * 读取预览画布接收到的文件内容文本。
 * @param wrapper 已挂载的组件包装器
 */
async function stagedText(wrapper: VueWrapper): Promise<string> {
  const blob: unknown = wrapper.getComponent(StageStub).props('blob')
  if (!(blob instanceof Blob)) throw new Error('预览画布没有收到 Blob')
  return await blob.text()
}

/** 原件预览弹窗相关测试。 */
describe('原件预览弹窗', () => {
  /** 验证打开弹窗时获取文档内容并显示正文。 */
  it('打开时取一次字节并把正文画出来', async () => {
    const wrapper = await render()

    expect(api.readDocumentRaw.mock.calls[0]?.[0]).toBe('d1')
    expect(wrapper.text()).toContain('正文')
  })

  /** 验证 Word 文档优先使用派生 PDF 预览且不重复获取原件。 */
  it('Word 优先画服务端的 PDF 派生预览，让文档图形不被浏览器渲染器跳过', async () => {
    const derived = new Blob(['%PDF-1.7\nderived'], {
      type: 'application/pdf',
    })
    api.readDocumentPreview.mockResolvedValue(derived)
    const wrapper = await render(
      {
        modelValue: true,
        document: documentOf({ title: '冷却水系统图.docx' }),
      },
      true,
    )

    expect(api.readDocumentPreview).toHaveBeenCalledWith(
      'd1',
      expect.any(AbortSignal),
    )
    const stage = wrapper.getComponent(StageStub)
    expect(stage.props('kind')).toBe('pdf')
    expect(await stagedText(wrapper)).toBe('%PDF-1.7\nderived')
    expect(api.readDocumentRaw).not.toHaveBeenCalled()
  })

  /** 验证派生预览返回兼容 Word 文件时直接展示且不再下载原件。 */
  it('服务端回兼容 DOCX 时直接显示且不重复下载原件', async () => {
    const fallback = new Blob(['fallback-docx'], {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    })
    api.readDocumentPreview.mockResolvedValue(fallback)

    const wrapper = await render(
      {
        modelValue: true,
        document: documentOf({ title: '冷却水系统图.docx' }),
      },
      true,
    )

    const stage = wrapper.getComponent(StageStub)
    expect(stage.props('kind')).toBe('docx')
    expect(await stagedText(wrapper)).toBe('fallback-docx')
    expect(api.readDocumentRaw).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('复杂图形可能显示不完整')
  })

  /** 验证派生预览不可用时回退加载原始 Word 文档。 */
  it('旧后端没有派生端点时退回原 DOCX', async () => {
    api.readDocumentRaw.mockResolvedValue(
      new Blob(['docx'], {
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }),
    )
    api.readDocumentPreview.mockRejectedValue(new Error('旧后端没有这个端点'))

    const wrapper = await render(
      {
        modelValue: true,
        document: documentOf({ title: '冷却水系统图.docx' }),
      },
      true,
    )

    expect(wrapper.getComponent(StageStub).props('kind')).toBe('docx')
    expect(api.readDocumentRaw).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('复杂图形可能显示不完整')
  })

  /** 验证 Word 预览为 PDF 时下载仍返回原件并复用已获取内容。 */
  it('Word 即使画的是 PDF，下载拿到的仍是原 DOCX', async () => {
    api.readDocumentRaw.mockResolvedValue(
      new Blob(['docx'], {
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }),
    )
    const wrapper = await render(
      {
        modelValue: true,
        document: documentOf({ title: '冷却水系统图.docx' }),
      },
      true,
    )

    const download = wrapper
      .findAll('button')
      .find((one) => one.text().includes('下载原件'))
    await download?.trigger('click')
    await flushPromises()

    expect(objectUrlInputs[0]?.type).toContain('wordprocessingml.document')
    expect(clicked[0]?.download).toBe('冷却水系统图.docx')
    expect(api.readDocumentRaw).toHaveBeenCalledTimes(1)

    await download?.trigger('click')
    expect(api.readDocumentRaw).toHaveBeenCalledTimes(1)
  })

  /** 验证不支持预览的格式仅在触发下载时获取原件。 */
  it('画不出的格式打开时不取原件，点下载才取', async () => {
    const wrapper = await render({
      modelValue: true,
      document: documentOf({ title: '汇报.pptx' }),
    })
    expect(api.readDocumentRaw).not.toHaveBeenCalled()

    const download = wrapper
      .findAll('button')
      .find((one) => one.text().includes('下载原件'))
    await download?.trigger('click')
    await flushPromises()

    expect(api.readDocumentRaw).toHaveBeenCalledTimes(1)
    expect(clicked[0]?.download).toBe('汇报.pptx')
  })

  /** 验证 PDF 预览期间下载原件失败时保留预览并展示错误信息。 */
  it('PDF 预览下载原件失败时保留预览并给出原因', async () => {
    api.readDocumentRaw.mockRejectedValue(new Error('原件下载失败'))
    const wrapper = await render(
      {
        modelValue: true,
        document: documentOf({ title: '冷却水系统图.docx' }),
      },
      true,
    )
    const download = wrapper
      .findAll('button')
      .find((one) => one.text().includes('下载原件'))

    await download?.trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-test="preview-stage"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('原件下载失败')
    expect(download?.attributes('aria-busy')).toBeUndefined()
  })

  /** 验证可单独取消进行中的原件下载而不影响当前预览。 */
  it('保留已显示的 PDF，并能单独取消正在取回的原件', async () => {
    /** 结束挂起的原件下载请求。 */
    let finish: (value: Blob) => void = () => undefined
    api.readDocumentRaw.mockImplementation(
      () =>
        new Promise<Blob>((done) => {
          finish = done
        }),
    )
    const wrapper = await render(
      {
        modelValue: true,
        document: documentOf({ title: '冷却水系统图.docx' }),
      },
      true,
    )
    /**
     * 点击包含指定文本的按钮。
     * @param label 目标按钮文本
     */
    const click = async (label: string) => {
      const button = wrapper
        .findAll('button')
        .find((item) => item.text().includes(label))
      if (!button) throw new Error('缺少按钮 ' + label)
      await button.trigger('click')
    }
    await click('下载原件')
    await click('取消下载')
    const signal: unknown = api.readDocumentRaw.mock.calls[0]?.[1]
    expect(signal instanceof AbortSignal && signal.aborted).toBe(true)
    finish(new Blob(['late']))
    await flushPromises()
    expect(wrapper.find('[data-test="preview-stage"]').exists()).toBe(true)
    expect(clicked).toHaveLength(0)
  })

  /** 验证弹窗关闭时不发起原件读取请求。 */
  it('关着的时候一个字节都不取', async () => {
    await render({ modelValue: false, document: documentOf() })

    expect(api.readDocumentRaw).not.toHaveBeenCalled()
  })

  /** 验证加载失败时原样展示服务端返回的错误提示。 */
  it('⚠ 后端那句话原样摆出来，不换成一句通用话', async () => {
    api.readDocumentRaw.mockRejectedValue(
      new Error('这份文档来自外部系统，没有可看的原件'),
    )

    const wrapper = await render()

    expect(wrapper.text()).toContain('这份文档来自外部系统，没有可看的原件')
  })

  /** 验证下载时复用已预览的文档内容而不重复请求。 */
  it('⚠ 下载用手上那份字节，不再打一次接口', async () => {
    const wrapper = await render()

    const download = wrapper
      .findAll('button')
      .find((one) => one.text().includes('下载原件'))
    await download?.trigger('click')

    expect(api.readDocumentRaw).toHaveBeenCalledTimes(1)
    expect(clicked[0]?.download).toBe('冷却水系统手册.md')
  })

  /** 验证切换文档时重新获取并展示新文档内容。 */
  it('⚠ 换一份文档要重新取，不许接着摆上一份的内容', async () => {
    const wrapper = await render()
    api.readDocumentRaw.mockResolvedValue(new Blob(['另一份的正文']))

    await wrapper.setProps({ document: documentOf({ id: 'd2' }) })
    await flushPromises()

    expect(api.readDocumentRaw.mock.calls[1]?.[0]).toBe('d2')
    expect(wrapper.text()).toContain('另一份的正文')
  })

  /** 验证关闭弹窗时取消尚未完成的预览请求。 */
  it('⚠ 关掉时把在飞的那次中止掉，它之后返回也不许再写状态', async () => {
    const wrapper = await render()
    const signal = api.readDocumentRaw.mock.calls[0]?.[1] as AbortSignal

    await wrapper.setProps({ modelValue: false })

    expect(signal.aborted).toBe(true)
  })

  /** 验证关闭 PDF 预览弹窗时同时取消进行中的原件下载。 */
  it('关掉 PDF 预览时也中止正在下载的原件', async () => {
    api.readDocumentRaw.mockReturnValue(new Promise<Blob>(() => undefined))
    const wrapper = await render(
      {
        modelValue: true,
        document: documentOf({ title: '系统图.docx' }),
      },
      true,
    )
    const download = wrapper
      .findAll('button')
      .find((one) => one.text().includes('下载原件'))
    await download?.trigger('click')
    const signal = api.readDocumentRaw.mock.calls[0]?.[1] as AbortSignal

    await wrapper.setProps({ modelValue: false })

    expect(signal.aborted).toBe(true)
  })

  /** 验证不支持在线预览的格式给出提示并提供下载入口。 */
  it('画不出来的格式如实说一句，并且照样能下载', async () => {
    const wrapper = await render({
      modelValue: true,
      document: documentOf({ title: '汇报.pptx' }),
    })

    expect(wrapper.text()).toContain('当前格式不支持在线预览')
    expect(wrapper.text()).toContain('下载原件')
  })
})
