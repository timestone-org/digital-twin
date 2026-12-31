/**
 * @fileoverview Word 原件在线预览的加载状态、文档切换与安全隔离测试。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import DocumentPreviewDocx from '@/components/documents/DocumentPreviewDocx.vue'

const docx = vi.hoisted(() => ({ renderAsync: vi.fn() }))
vi.mock('docx-preview', () => docx)

beforeEach(() => {
  docx.renderAsync.mockReset()
  docx.renderAsync.mockImplementation((_blob: Blob, box: HTMLElement) => {
    box.append(document.createElement('section'))
    return Promise.resolve()
  })
})

/** 挂载 Word 预览组件并等待异步渲染完成。 */
async function render() {
  const wrapper = mount(DocumentPreviewDocx, {
    props: { blob: new Blob(['docx']) },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}

/** Word 原件预览相关测试。 */
describe('Word 原件的画法', () => {
  /** 验证渲染完成后清除加载状态。 */
  it('⚠ 画完之后加载态要消失，不许一直转圈', async () => {
    const wrapper = await render()

    expect(docx.renderAsync).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.dt-spinner').exists()).toBe(false)
    wrapper.unmount()
  })

  /** 验证初始渲染等待容器挂载完成后再执行绘制。 */
  it('⚠ 第一次侦听时容器还没挂上，仍要等到它挂上再画', async () => {
    const wrapper = await render()

    const box: unknown = docx.renderAsync.mock.calls[0]?.[1]
    expect(box).toBeInstanceOf(HTMLElement)
    if (!(box instanceof HTMLElement)) throw new Error('缺少渲染容器')
    const paper = wrapper.find('.doc-docx__paper').element
    expect(paper.isConnected).toBe(true)
    expect(paper.querySelector('section')).not.toBeNull()
    wrapper.unmount()
  })

  /** 验证切换 Word 文档时清空旧内容后再绘制新内容。 */
  it('⚠ 换一份文档先清空容器，否则第二份直接接在第一份后面', async () => {
    const wrapper = await render()
    await wrapper.setProps({ blob: new Blob(['docx2']) })
    await flushPromises()

    expect(docx.renderAsync).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.doc-docx__paper').element.children).toHaveLength(1)
    wrapper.unmount()
  })

  /** 验证预览禁用嵌入 HTML 内容渲染以隔离安全风险。 */
  it('⚠ altChunk 一律不画：那是 .docx 往本站源里塞 HTML 的口子', async () => {
    const wrapper = await render()
    expect(docx.renderAsync.mock.calls[0]?.[3]).toMatchObject({
      renderAltChunks: false,
    })
    wrapper.unmount()
  })

  /** 验证文档解析失败时展示错误提示并结束加载状态。 */
  it('画不出来时说一句人话，而不是停在加载态', async () => {
    docx.renderAsync.mockRejectedValue(new Error('Invalid docx'))

    const wrapper = await render()

    expect(wrapper.text()).toContain('Word 文档预览失败')
    expect(wrapper.find('.dt-spinner').exists()).toBe(false)
    wrapper.unmount()
  })
})
