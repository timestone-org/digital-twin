// @vitest-environment happy-dom
/** @fileoverview 共享 Word 原件预览组件契约测试，覆盖缩放、适应宽度、水印与失败提示。 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DtButton } from '@dt/ui'
import DocumentPreviewDocx from '@/components/documents/DocumentPreviewDocx.vue'

const renderAsyncMock =
  vi.fn<(blob: Blob, container: HTMLElement) => Promise<void>>()

vi.mock('docx-preview', () => ({
  renderAsync: (blob: Blob, container: HTMLElement) =>
    renderAsyncMock(blob, container),
}))

afterEach(() => {
  vi.restoreAllMocks()
  renderAsyncMock.mockReset()
})

/** Word 原件预览组件渲染与交互契约。 */
describe('DocumentPreviewDocx', () => {
  /** 验证文档成功渲染后支持缩放、适应宽度并展示水印。 */
  it('成功渲染 Word 文档，支持缩放按钮、适应宽度与水印叠层', async () => {
    renderAsyncMock.mockImplementation((_blob, container) => {
      const wrapper = document.createElement('div')
      wrapper.className = 'docx-wrapper'
      const page = document.createElement('section')
      page.className = 'docx'
      page.textContent = '能源运行月报正文'
      Object.defineProperty(page, 'offsetWidth', { value: 800 })
      Object.defineProperty(wrapper, 'scrollHeight', { value: 1120 })
      wrapper.appendChild(page)
      container.appendChild(wrapper)
      return Promise.resolve()
    })

    const wrapper = mount(DocumentPreviewDocx, {
      props: {
        blob: new Blob(['docx']),
        fitWidth: true,
        watermarkText: '内部试阅',
      },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('能源运行月报正文')
    expect(wrapper.text()).toContain('内部试阅')
    expect(wrapper.emitted('rendered')).toHaveLength(1)

    const buttons = wrapper.findAllComponents(DtButton)
    const plusBtn = buttons.find((b) => b.text() === '+')
    const minusBtn = buttons.find((b) => b.text() === '−')
    const fitBtn = buttons.find((b) => b.text() === '适应宽度')
    const pctBtn = buttons.find((b) => b.text().endsWith('%'))

    await plusBtn?.trigger('click')
    expect(wrapper.text()).toContain('110%')
    await minusBtn?.trigger('click')
    expect(wrapper.text()).toContain('100%')
    await pctBtn?.trigger('click')
    expect(wrapper.text()).toContain('100%')
    await fitBtn?.trigger('click')
    wrapper.unmount()
  })

  /** 验证文档解析失败时展示错误提示且不渲染水印。 */
  it('文档解析失败时显示可读错误并不渲染水印', async () => {
    renderAsyncMock.mockRejectedValue(new Error('zip damaged'))
    const wrapper = mount(DocumentPreviewDocx, {
      props: { blob: new Blob(['bad']), watermarkText: '机密' },
    })
    await flushPromises()
    expect(wrapper.find('.doc-docx__failed').text()).toContain(
      'Word 文档预览失败',
    )
    expect(wrapper.find('.doc-docx__watermark').exists()).toBe(false)
    wrapper.unmount()
  })
})
