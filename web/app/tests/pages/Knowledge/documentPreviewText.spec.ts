/**
 * @fileoverview 文本、Markdown、JSON、HTML 与图片原件预览及安全隔离测试。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import DocumentPreviewHtml from '@/pages/Knowledge/components/DocumentPreviewHtml.vue'
import DocumentPreviewImage from '@/pages/Knowledge/components/DocumentPreviewImage.vue'
import DocumentPreviewText from '@/pages/Knowledge/components/DocumentPreviewText.vue'
import KnowledgeDocumentPreview from '@/pages/Knowledge/components/KnowledgeDocumentPreview.vue'

const api = vi.hoisted(() => ({ readDocumentRaw: vi.fn() }))
vi.mock('@/api/knowledge', () => api)

/** 文本原件完整预览链路相关测试。 */
describe('文本原件的完整预览', () => {
  /** 验证不同文本后缀经预览弹窗展示时保持各自格式语义。 */
  it.each([
    ['json', '{\n  "a": 1\n}'],
    ['txt', '{"a":1}'],
    ['log', '{"a":1}'],
  ])('%s 从原件读取到画布保留对应格式', async (suffix, expected) => {
    api.readDocumentRaw.mockResolvedValue(new Blob(['{"a":1}']))
    const wrapper = mount(KnowledgeDocumentPreview, {
      props: {
        modelValue: true,
        document: {
          id: 'd1',
          title: `配置.${suffix}`,
          status: 'ready',
          failureReason: '',
          chunkCount: 1,
          sizeBytes: 7,
          hasRaw: true,
          createdAt: '2026-09-01T00:00:00.000Z',
          readyAt: '2026-09-01T00:01:00.000Z',
        },
      },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()

    expect(wrapper.get('pre').text()).toBe(expected)
    wrapper.unmount()
  })
})

/** 文本原件预览组件相关测试。 */
describe('文本原件的画法', () => {
  /** 验证 Markdown 内容渲染为对应的标题与表格结构。 */
  it('markdown 走真实节点，标题与表格都摆出来', () => {
    const wrapper = mount(DocumentPreviewText, {
      props: {
        kind: 'markdown',
        text: '# 运行说明\n\n| 参数 | 上限 |\n| --- | --- |\n| 温度 | 65 ℃ |\n',
      },
    })

    expect(wrapper.text()).toContain('运行说明')
    expect(wrapper.findAll('th').map((one) => one.text())).toEqual([
      '参数',
      '上限',
    ])
    expect(wrapper.find('pre').exists()).toBe(false)
  })

  /** 验证合法 JSON 内容按缩进格式美化展示。 */
  it('⚠ .json 排一次版：一行几万字摊在 pre 里，横滚条拖不动', () => {
    const wrapper = mount(DocumentPreviewText, {
      props: { kind: 'json', text: '{"a":1,"b":[2,3]}' },
    })

    expect(wrapper.find('pre').text()).toBe(
      '{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}',
    )
  })

  /** 验证纯文本与日志原样展示且不改写内容。 */
  it('⚠ .txt / .log 一个字都不许改，哪怕整段恰好是合法 JSON', () => {
    const line = '{"ts":"2026-09-04T10:00:00Z","msg":"泵 A 启动"}'

    const wrapper = mount(DocumentPreviewText, {
      props: { kind: 'text', text: line },
    })

    expect(wrapper.find('pre').text()).toBe(line)
  })

  /** 验证非合法 JSON 内容回退为原文展示且不报错。 */
  it('排不出版就原样摆，不报错——那只是这份 .json 本身是坏的', () => {
    const wrapper = mount(DocumentPreviewText, {
      props: { kind: 'json', text: '2026-09-04 10:00 泵 A 启动\n{ 不是 JSON' },
    })

    expect(wrapper.find('pre').text()).toContain('泵 A 启动')
  })

  /** 验证纯文本中的标签按字面文本展示而不作为脚本执行。 */
  it('⚠ 正文里的标签只当字看，一处 v-html 都不许有', () => {
    const wrapper = mount(DocumentPreviewText, {
      props: { kind: 'text', text: '<script>alert(1)</script>' },
    })

    expect(wrapper.find('pre').text()).toBe('<script>alert(1)</script>')
    expect(wrapper.find('script').exists()).toBe(false)
  })
})

/** HTML 原件预览安全隔离相关测试。 */
describe('HTML 原件的画法', () => {
  /** 验证 HTML 原件在最严格沙箱隔离环境中渲染。 */
  it('⚠ 关进沙箱：srcdoc + 空 sandbox，一个 allow- 都不给', () => {
    const wrapper = mount(DocumentPreviewHtml, {
      props: {
        text: '<h1>接口说明</h1><script>alert(1)</script>',
        name: 'a.html',
      },
    })

    const frame = wrapper.find('iframe')
    expect(frame.attributes('sandbox')).toBe('')
    expect(frame.attributes('srcdoc')).toContain('<h1>接口说明</h1>')
    expect(frame.attributes('src')).toBeUndefined()
  })
})

/** 图片原件预览组件相关测试。 */
describe('图片原件的画法', () => {
  const revoked: string[] = []
  let made = 0

  beforeEach(() => {
    revoked.length = 0
    made = 0
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: () => `blob:fake/i${(made += 1)}`,
      revokeObjectURL: (url: string) => revoked.push(url),
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /** 验证图片字节生成可展示地址并使用文件名作为替代文本。 */
  it('字节转成 object URL 摆出来，文件名当 alt', () => {
    const wrapper = mount(DocumentPreviewImage, {
      props: { blob: new Blob(['png']), name: '管路示意图.png' },
    })

    expect(wrapper.find('img').attributes('src')).toBe('blob:fake/i1')
    expect(wrapper.find('img').attributes('alt')).toBe('管路示意图.png')
  })

  /** 验证切换图片和组件卸载时均释放旧预览地址。 */
  it('⚠ 换一张与卸载都要 revoke，否则翻几份就攒下几份整包', async () => {
    const wrapper = mount(DocumentPreviewImage, {
      props: { blob: new Blob(['png']), name: 'a.png' },
    })

    await wrapper.setProps({ blob: new Blob(['png2']) })
    expect(revoked).toEqual(['blob:fake/i1'])

    wrapper.unmount()
    expect(revoked).toEqual(['blob:fake/i1', 'blob:fake/i2'])
  })
})
