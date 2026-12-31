/**
 * @fileoverview 引用卡片与时间线引用渲染测试：验证引用分组、原文展开、原件预览、附图展示及资源回收。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KnowledgeCitation } from '@dt/contracts'

import AiCitations from '@/components/ai/AiCitations.vue'
import AiTimeline from '@/components/ai/AiTimeline.vue'

const api = vi.hoisted(() => ({
  readDocumentRaw: vi.fn(),
  readFigureBytes: vi.fn(),
}))

vi.mock('@/api/knowledge', () => api)

let made = 0
const revoked: string[] = []

beforeEach(() => {
  made = 0
  revoked.length = 0
  api.readDocumentRaw.mockReset()
  api.readFigureBytes.mockReset()
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: () => `blob:fake/f${(made += 1)}`,
    revokeObjectURL: (url: string) => revoked.push(url),
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/**
 * 构造测试用知识库引用对象。
 * @param marker 引用角标
 * @param documentId 文档标识
 * @param page 起始页码
 * @param pageEnd 结束页码
 * @param figures 关联图片列表
 */
function cite(
  marker: string,
  documentId: string,
  page: number | null,
  pageEnd: number | null = null,
  figures: KnowledgeCitation['figures'] = [],
): KnowledgeCitation {
  return {
    marker,
    chunk_id: `c-${marker}`,
    document_id: documentId,
    document_title: documentId === 'd1' ? '现场手册' : '维护规程',
    base_name: '手册库',
    heading_path: '二、运行参数',
    where: page === null ? '二、运行参数' : `第 ${page} 页 · 二、运行参数`,
    page,
    page_end: pageEnd,
    text: '出口温度不得高于 65 ℃',
    figures,
  }
}

/** 验证引用卡片的展示、原件预览与附图生命周期行为。 */
describe('引用卡片', () => {
  /** 验证无定位信息的文档引用在折叠态仍展示原文摘要。 */
  it('缺少定位的 DOCX 引用在收起时也能读到原文', () => {
    const item = { ...cite('⑦', 'd1', null), heading_path: '', where: '' }
    const made = mount(AiCitations, { props: { items: [item] } })
    expect(made.get('button').text()).toContain(item.text)
  })

  /** 验证同一文档的多条引用合并为一行并归并页码。 */
  it('一份文档一行，页码合并成区间', () => {
    const made = mount(AiCitations, {
      props: { items: [cite('①', 'd1', 4, 6), cite('②', 'd1', 9)] },
    })
    expect(made.findAll('.cites__doc')).toHaveLength(1)
    expect(made.text()).toContain('现场手册')
    expect(made.text()).toContain('第 4–6、9 页')
  })

  /** 验证引用角标保持原始字符不变。 */
  it('角标与答案正文里那个字符逐字一致', () => {
    const made = mount(AiCitations, { props: { items: [cite('③', 'd1', 4)] } })
    expect(made.find('.cites__mark').text()).toBe('③')
  })

  /** 验证引用卡片默认折叠并在点击后展开完整正文。 */
  it('收起时显示摘录，展开后显示完整的引用文本', () => {
    const made = mount(AiCitations, { props: { items: [cite('①', 'd1', 4)] } })
    expect(made.find('.cites__body').exists()).toBe(false)
    return made
      .find('.cites__row')
      .trigger('click')
      .then(() => {
        expect(made.text()).toContain('出口温度不得高于')
      })
  })

  /** 验证打开 PDF 引用时按需读取原件并传递引用页码。 */
  it('打开 PDF 引用时只读取该原件，并将引用页码交给预览', async () => {
    const pdf = new Blob(['%PDF-1.7'], { type: 'application/pdf' })
    api.readDocumentRaw.mockResolvedValue(pdf)
    const made = mount(AiCitations, {
      props: {
        items: [{ ...cite('①', 'd1', 2), document_title: '规程.pdf' }],
      },
      global: {
        stubs: {
          teleport: true,
          DocumentPreviewPdf: {
            props: ['blob', 'initialPage'],
            template: '<div :data-start-page="initialPage" />',
          },
        },
      },
    })

    expect(api.readDocumentRaw).not.toHaveBeenCalled()
    await made.get('.cites__row').trigger('click')
    await made.get('.cites__open-pdf').trigger('click')
    await flushPromises()

    expect(api.readDocumentRaw).toHaveBeenCalledWith(
      'd1',
      expect.any(AbortSignal),
    )
    expect(made.get('[data-start-page]').attributes('data-start-page')).toBe(
      '2',
    )
    made.unmount()
  })

  /** 验证关闭 PDF 预览时取消进行中的读取请求。 */
  it('关闭 PDF 引用时中止仍在读取的原件', async () => {
    api.readDocumentRaw.mockReturnValue(new Promise(() => undefined))
    const made = mount(AiCitations, {
      props: { items: [{ ...cite('①', 'd1', 2), document_title: '规程.pdf' }] },
      global: { stubs: { teleport: true } },
    })

    await made.get('.cites__row').trigger('click')
    await made.get('.cites__open-pdf').trigger('click')
    const signal = api.readDocumentRaw.mock.calls[0]?.[1]
    await made.get('button[aria-label="关闭"]').trigger('click')

    expect(signal).toMatchObject({ aborted: true })
    expect(made.find('[role="dialog"]').exists()).toBe(false)
    made.unmount()
  })

  /** 验证读取 PDF 原件失败时在弹窗内显示错误文案。 */
  it.each([
    [new Error('原件已被删除'), '原件已被删除'],
    [null, 'PDF 原件加载失败'],
  ])('读取失败时在弹窗中显示错误', async (error, message) => {
    api.readDocumentRaw.mockRejectedValue(error)
    const made = mount(AiCitations, {
      props: { items: [{ ...cite('①', 'd1', 2), document_title: '规程.pdf' }] },
      global: { stubs: { teleport: true } },
    })

    await made.get('.cites__row').trigger('click')
    await made.get('.cites__open-pdf').trigger('click')
    await flushPromises()

    expect(made.get('[role="dialog"]').text()).toContain(message)
    made.unmount()
  })

  /** 验证引用附图通过预览资源地址渲染。 */
  it('图取字节再转 object URL，不把端点地址写进 src', async () => {
    api.readFigureBytes.mockResolvedValue(new Blob(['x']))
    const made = mount(AiCitations, {
      props: {
        items: [
          cite('①', 'd1', 4, null, [
            { id: 'f1', caption: '图 1 冷却水回路', page: 4 },
          ]),
        ],
      },
    })

    await made.find('.cites__row').trigger('click')
    await flushPromises()

    expect(api.readFigureBytes.mock.calls[0]?.slice(0, 2)).toEqual(['d1', 'f1'])
    expect(made.find('img').attributes('src')).toBe('blob:fake/f1')
  })

  /** 验证折叠引用时释放附图临时地址。 */
  it('收起时把 object URL 放掉', async () => {
    api.readFigureBytes.mockResolvedValue(new Blob(['x']))
    const made = mount(AiCitations, {
      props: {
        items: [cite('①', 'd1', 4, null, [{ id: 'f1', caption: '', page: 4 }])],
      },
    })
    await made.find('.cites__row').trigger('click')
    await flushPromises()

    await made.find('.cites__row').trigger('click')

    expect(revoked).toContain('blob:fake/f1')
  })

  /** 验证卸载引用卡片时释放附图临时地址。 */
  it('卸载时把 object URL 放掉', async () => {
    api.readFigureBytes.mockResolvedValue(new Blob(['x']))
    const made = mount(AiCitations, {
      props: {
        items: [cite('①', 'd1', 4, null, [{ id: 'f1', caption: '', page: 4 }])],
      },
    })
    await made.find('.cites__row').trigger('click')
    await flushPromises()

    made.unmount()

    expect(revoked).toContain('blob:fake/f1')
  })

  /** 验证附图加载失败时静默省略图片且不影响引用文本展示。 */
  it('一张图取不回来时不摆出来，也不盖住答案', async () => {
    api.readFigureBytes.mockRejectedValue(new Error('401'))
    const made = mount(AiCitations, {
      props: {
        items: [cite('①', 'd1', 4, null, [{ id: 'f1', caption: '', page: 4 }])],
      },
    })

    await made.find('.cites__row').trigger('click')
    await flushPromises()

    expect(made.find('img').exists()).toBe(false)
    expect(made.text()).toContain('出口温度不得高于 65 ℃')
  })

  /** 验证无页码引用不展示伪造页码。 */
  it('没有页码的格式不硬凑一个页码', () => {
    const made = mount(AiCitations, {
      props: { items: [cite('①', 'd1', null)] },
    })
    expect(made.text()).not.toContain('页')
  })
})

/** 验证时间线组件对引用条目的渲染接入。 */
describe('时间线挂载', () => {
  /** 验证时间线渲染 citations 类型条目时正确展示引用卡片。 */
  it('citations 那一档真的画出来了', () => {
    const made = mount(AiTimeline, {
      props: {
        entries: [
          {
            id: 'e1',
            role: 'citations' as const,
            text: '',
            citations: [cite('①', 'd1', 4)],
          },
        ],
        starters: [],
      },
    })
    expect(made.findComponent(AiCitations).exists()).toBe(true)
    expect(made.text()).toContain('现场手册')
  })
})
