/** @fileoverview PDF 文档预览组件的按需渲染、滚动定位、文档切换与错误处理测试。 */
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import DocumentPreviewPdf from '@/components/documents/DocumentPreviewPdf.vue'

const pdfjs = vi.hoisted(() => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: vi.fn(),
}))
vi.mock('pdfjs-dist', () => pdfjs)
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({
  default: 'blob:fake/worker',
}))

/** 可手动触发交叉回调的观察器替身。 */
interface FakeObserver {
  observe: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
  fire: (targets: readonly Element[], isIntersecting?: boolean) => void
}

const observers: FakeObserver[] = []
const originalObserver = globalThis.IntersectionObserver

const destroy = vi.fn()
const renderCalls: { canvas: HTMLCanvasElement }[] = []

/** 构造模拟的 PDF 单页对象。 */
function fakePage() {
  return {
    getViewport: ({ scale }: { scale: number }) => ({
      width: 600 * scale,
      height: 850 * scale,
    }),
    render: (params: { canvas: HTMLCanvasElement }) => {
      renderCalls.push(params)
      return { promise: Promise.resolve(), cancel: vi.fn() }
    },
  }
}

/** 安装可手动触发的交叉观察器替身。 */
function installObserver(): void {
  /** 模拟的交叉观察器类。 */
  class Fake {
    observe = vi.fn()
    disconnect = vi.fn()
    /**
     * 创建观察器实例并记录触发句柄。
     * @param callback 交叉状态变更回调
     */
    constructor(private readonly callback: IntersectionObserverCallback) {
      observers.push({
        observe: this.observe,
        disconnect: this.disconnect,
        fire: (targets, isIntersecting = true) => {
          this.callback(
            targets.map(
              (target) =>
                ({ isIntersecting, target }) as IntersectionObserverEntry,
            ),
            this as unknown as IntersectionObserver,
          )
        },
      })
    }
  }
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    value: Fake,
    configurable: true,
    writable: true,
  })
}

/** 获取最近创建的观察器替身。 */
function latest(): FakeObserver {
  const found = observers.at(-1)
  if (found === undefined) throw new Error('没有创建 observer')
  return found
}

beforeEach(() => {
  observers.length = 0
  renderCalls.length = 0
  destroy.mockReset().mockResolvedValue(undefined)
  installObserver()
  pdfjs.getDocument.mockReset()
  pdfjs.getDocument.mockReturnValue({
    promise: Promise.resolve({
      numPages: 3,
      getPage: () => Promise.resolve(fakePage()),
    }),
    destroy,
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    value: originalObserver,
    configurable: true,
    writable: true,
  })
})

/** 挂载 PDF 预览组件并等待异步任务完成。 */
async function render(): Promise<VueWrapper> {
  const wrapper = mount(DocumentPreviewPdf, {
    props: { blob: new Blob(['%PDF-1.4']) },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}

/**
 * 读取各页画布的像素尺寸文本列表。
 * @param wrapper 组件包装器
 */
function canvasSizes(wrapper: VueWrapper): string[] {
  return wrapper
    .findAll('canvas')
    .map((one) => `${one.element.width}x${one.element.height}`)
}

/** PDF 文档按需渲染与生命周期测试。 */
describe('PDF 原件的画法', () => {
  /** 验证按页数渲染占位元素并配置解析资源地址。 */
  it('按页数摆出占位盒，并把 worker 地址指死', async () => {
    const wrapper = await render()

    expect(wrapper.findAll('[data-page]')).toHaveLength(3)
    expect(pdfjs.GlobalWorkerOptions.workerSrc).toBe('blob:fake/worker')
  })

  /** 验证打开文档时滚动定位到指定引用页顶部。 */
  it('原件打开时滚到引用页的顶部', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(
      function (this: HTMLElement) {
        return this.dataset.page === '2' ? 860 : 0
      },
    )
    const wrapper = mount(DocumentPreviewPdf, {
      props: { blob: new Blob(['%PDF-1.4']), initialPage: 2 },
    })

    await flushPromises()

    expect(wrapper.get<HTMLElement>('.doc-pdf').element.scrollTop).toBe(860)
    wrapper.unmount()
  })

  /** 验证旧文档数据迟到时仅打开当前文档。 */
  it('旧 Blob 迟到时只打开当前文档', async () => {
    const slow = new Blob(['old'])
    /** 结束旧文档数据读取的回调。 */
    let finish: (data: ArrayBuffer) => void = () => undefined
    vi.spyOn(slow, 'arrayBuffer').mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const wrapper = mount(DocumentPreviewPdf, { props: { blob: slow } })
    await wrapper.setProps({ blob: new Blob(['new']) })
    await flushPromises()

    finish(new ArrayBuffer(3))
    await flushPromises()

    expect(pdfjs.getDocument).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  /** 验证页面仅在进入视口后才执行渲染。 */
  it('⚠ 一上来一页都不画，滚到跟前那一页才画', async () => {
    const wrapper = await render()
    expect(renderCalls).toHaveLength(0)

    const boxes = wrapper.findAll('[data-page]').map((one) => one.element)
    latest().fire([boxes[1] as Element])
    await flushPromises()

    expect(canvasSizes(wrapper)).toEqual(['300x150', '900x1275', '300x150'])
  })

  /** 验证同一页面重复进入视口时仅渲染一次。 */
  it('⚠ 同一页被报两次也只画一次，否则画出来的是叠影', async () => {
    const wrapper = await render()
    const box = wrapper.find('[data-page]').element

    latest().fire([box])
    latest().fire([box])
    await flushPromises()

    expect(renderCalls).toHaveLength(1)
  })

  /** 验证读取失败的页面再次进入视口后可重试渲染。 */
  it('读取失败的页滚回后仍可渲染', async () => {
    const getPage = vi.fn(() => Promise.resolve(fakePage()))
    pdfjs.getDocument.mockReturnValue({
      promise: Promise.resolve({ numPages: 3, getPage }),
      destroy,
    })
    const wrapper = await render()
    const box = wrapper.get('[data-page="2"]').element
    getPage.mockRejectedValueOnce(new Error('page could not be read'))

    latest().fire([box])
    await flushPromises()
    expect(renderCalls).toHaveLength(0)

    latest().fire([box])
    await flushPromises()
    expect(renderCalls).toHaveLength(1)
    wrapper.unmount()
  })

  /** 验证离开保留区的页面释放画布并在返回时重新渲染。 */
  it('⚠ 滚出保留区的页放掉位图，滚回来再画一遍', async () => {
    const wrapper = await render()
    const box = wrapper.find('[data-page]').element
    const evictor = observers.at(-2)
    if (evictor === undefined) throw new Error('没有回收用的 observer')

    latest().fire([box])
    await flushPromises()
    evictor.fire([box], false)
    await flushPromises()
    expect(canvasSizes(wrapper)[0]).toBe('0x0')

    latest().fire([box])
    await flushPromises()
    expect(renderCalls).toHaveLength(2)
    expect(canvasSizes(wrapper)[0]).toBe('900x1275')
  })

  /** 验证组件卸载时销毁文档加载任务并断开观察。 */
  it('⚠ 卸载时把加载任务 destroy 掉，别让后台那个 worker 一直挂着', async () => {
    const wrapper = await render()

    wrapper.unmount()
    await flushPromises()

    expect(destroy).toHaveBeenCalled()
    expect(latest().disconnect).toHaveBeenCalled()
  })

  /** 验证文档加载失败时显示错误提示并结束加载态。 */
  it('打不开时说一句人话，而不是停在加载态', async () => {
    pdfjs.getDocument.mockReturnValue({
      promise: Promise.reject(new Error('Invalid PDF structure')),
      destroy,
    })

    const wrapper = await render()

    expect(wrapper.text()).toContain('PDF 预览失败')
    expect(wrapper.find('.dt-spinner').exists()).toBe(false)
  })
})
