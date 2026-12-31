/** @fileoverview 验证顶栏警告预览浮层在窄视口下的视口夹紧、箭头对齐与窗口缩放响应。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'

import PageWarning from '@/components/layout/PageWarning.vue'
import PageWarningCenter from '@/components/layout/PageWarningCenter.vue'
import { providePageWarnings } from '@/components/layout/pageWarnings'
import { resetEmbedContext } from '@/features/embed/context'

const VIEWPORT_WIDTH = 1280 // 720p 桌面视口宽度
const PREVIEW_WIDTH = 348 // 警告预览卡片实测宽度

/**
 * 构造固定矩形用于模拟元素在视口中的位置。
 * @param left 左边界横坐标
 * @param width 元素宽度
 */
function makeRect(left: number, width: number): DOMRect {
  return {
    left,
    right: left + width,
    top: 16,
    bottom: 48,
    width,
    height: 32,
    x: left,
    y: 16,
    toJSON: () => ({}),
  }
}

/**
 * 在提供警告上下文的宿主内挂载顶栏警告中心与单条页面警告。
 * @param compact 是否使用紧凑模式
 */
function mountCenter(compact = false) {
  const Host = defineComponent({
    /** 注册本页警告上下文。 */
    setup() {
      providePageWarnings()
      return () => [
        h(PageWarningCenter, { compact }),
        h(PageWarning, {
          title: '定时生成已暂停',
          message: '当前页面存在需要关注的运行警告。',
        }),
      ]
    },
  })
  return mount(Host, { attachTo: document.body })
}

afterEach(() => {
  vi.restoreAllMocks()
  resetEmbedContext()
})

/** 顶栏警告预览浮层视口边界定位测试。 */
describe('PageWarningCenter 视口边界夹紧', () => {
  /** 验证 720p 视口下靠右触发器的警告预览向左夹紧不越界，并随窗口缩放重新对齐。 */
  it('触发器靠近视口右缘时将预览浮层夹紧在视口内并同步箭头偏移', async () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: VIEWPORT_WIDTH,
    })
    let triggerLeft = 1102
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        if (this.hasAttribute('data-test')) {
          return makeRect(triggerLeft, 78)
        }
        return makeRect(0, 0)
      },
    )
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(
      function (this: HTMLElement) {
        return this.classList.contains('warning-preview') ? PREVIEW_WIDTH : 78
      },
    )

    const wrapper = mountCenter(false)
    await flushPromises()

    const preview = wrapper.get<HTMLElement>('.warning-preview')
    const leftPx = Number.parseFloat(preview.element.style.left)
    expect(Number.isFinite(leftPx)).toBe(true)
    const viewportRight = triggerLeft + leftPx + PREVIEW_WIDTH
    expect(viewportRight).toBeLessThanOrEqual(VIEWPORT_WIDTH - 12)
    expect(triggerLeft + leftPx).toBeGreaterThanOrEqual(12)
    const arrowLeft = Number.parseFloat(
      preview.element.style.getPropertyValue('--warning-arrow-left'),
    )
    expect(arrowLeft).toBeGreaterThan(174)
    expect(arrowLeft).toBeLessThan(PREVIEW_WIDTH - 12)

    triggerLeft = 1520
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1920,
    })
    window.dispatchEvent(new Event('resize'))
    await flushPromises()

    const wideLeftPx = Number.parseFloat(preview.element.style.left)
    expect(triggerLeft + wideLeftPx).toBe(1385)
    expect(
      Number.parseFloat(
        preview.element.style.getPropertyValue('--warning-arrow-left'),
      ),
    ).toBe(174)

    const removeSpy = vi.spyOn(window, 'removeEventListener')
    wrapper.unmount()
    expect(removeSpy).toHaveBeenCalledWith('resize', expect.any(Function))
  })

  /** 验证紧凑模式右对齐夹紧且布局尺寸未就绪时回退默认样式。 */
  it('紧凑模式下按触发器右缘对齐并防越界，尺寸为零时清空内联定位', async () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: VIEWPORT_WIDTH,
    })
    let width = 44
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        return this.hasAttribute('data-test')
          ? makeRect(1220, width)
          : makeRect(0, 0)
      },
    )
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(
      function (this: HTMLElement) {
        return this.classList.contains('warning-preview') ? PREVIEW_WIDTH : 44
      },
    )

    const wrapper = mountCenter(true)
    await flushPromises()
    const preview = wrapper.get<HTMLElement>('.warning-preview')
    const leftPx = Number.parseFloat(preview.element.style.left)
    expect(1220 + leftPx + PREVIEW_WIDTH).toBeLessThanOrEqual(
      VIEWPORT_WIDTH - 12,
    )

    width = 0
    window.dispatchEvent(new Event('resize'))
    await flushPromises()
    expect(preview.element.style.left).toBe('')
    wrapper.unmount()
  })
})
