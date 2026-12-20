/**
 * @fileoverview 仪表盘缩略图组件的懒加载与占位展示契约测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

import * as thumbnailApi from '@/api/dashboardThumbnail'
import DashboardThumbnail from '@/pages/Home/components/DashboardThumbnail.vue'

/** 模拟可视区域观察器实例接口。 */
interface FakeObserver {
  observe: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
  fire: () => void
}

const observers: FakeObserver[] = []
const originalObserver = globalThis.IntersectionObserver

/** 注册可手动触发相交事件的模拟观察器。 */
function installObserver(): void {
  /** 模拟可视区域观察器。 */
  class Fake {
    observe = vi.fn()
    disconnect = vi.fn()
    /**
     * 记录相交回调并登记观察器实例。
     * @param callback 相交状态变化回调
     */
    constructor(private readonly callback: IntersectionObserverCallback) {
      observers.push({
        observe: this.observe,
        disconnect: this.disconnect,
        fire: () => {
          this.callback(
            [{ isIntersecting: true } as IntersectionObserverEntry],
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

/** 返回最近创建的模拟观察器实例。 */
function latest(): FakeObserver {
  const found = observers.at(-1)
  if (found === undefined) throw new Error('没有创建 observer')
  return found
}

beforeEach(() => {
  observers.length = 0
  installObserver()
})

afterEach(() => {
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    value: originalObserver,
    configurable: true,
    writable: true,
  })
  vi.restoreAllMocks()
})

/** 验证缩略图按视口可见性懒加载。 */
describe('懒加载', () => {
  /** 验证未进入视口时不请求缩略图。 */
  it('还没进视口时不取图', () => {
    const fetch = vi
      .spyOn(thumbnailApi, 'getDashboardThumbnail')
      .mockResolvedValue(null)
    const wrapper = mount(DashboardThumbnail, {
      props: { dashboardId: 'd-1' },
    })
    expect(latest().observe).toHaveBeenCalledTimes(1)
    expect(fetch).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  /** 验证进入视口后仅请求一次并展示缩略图。 */
  it('进视口才取图，且只取一次', async () => {
    const fetch = vi
      .spyOn(thumbnailApi, 'getDashboardThumbnail')
      .mockResolvedValue({
        dashboardId: 'd-1',
        data: 'data:image/png;base64,AAA',
        updatedAt: '2026-08-01T00:00:00Z',
      })
    const wrapper = mount(DashboardThumbnail, {
      props: { dashboardId: 'd-1' },
    })
    latest().fire()
    latest().fire()
    await flushPromises()

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith('d-1')
    expect(wrapper.get('img').classes()).toContain('object-contain')
    expect(wrapper.get('img').attributes('src')).toBe(
      'data:image/png;base64,AAA',
    )
    wrapper.unmount()
  })

  /** 验证触发加载后断开观察监听。 */
  it('命中之后立刻断开 observer', async () => {
    vi.spyOn(thumbnailApi, 'getDashboardThumbnail').mockResolvedValue(null)
    const wrapper = mount(DashboardThumbnail, {
      props: { dashboardId: 'd-1' },
    })
    latest().fire()
    await flushPromises()
    expect(latest().disconnect).toHaveBeenCalled()
    wrapper.unmount()
  })

  /** 验证组件卸载时断开观察监听。 */
  it('卸载时断开 observer', () => {
    vi.spyOn(thumbnailApi, 'getDashboardThumbnail').mockResolvedValue(null)
    mount(DashboardThumbnail, { props: { dashboardId: 'd-1' } }).unmount()
    expect(latest().disconnect).toHaveBeenCalled()
  })
})

/** 验证列表已知无图时的缩略图处理。 */
describe('列表已知没有图', () => {
  /** 验证已知无图时直接显示占位且不发起请求。 */
  it('不挂 observer、不取图，直接画占位——没有图的屏不发必然 404 的请求', async () => {
    const fetch = vi
      .spyOn(thumbnailApi, 'getDashboardThumbnail')
      .mockResolvedValue(null)
    const wrapper = mount(DashboardThumbnail, {
      props: { dashboardId: 'd-9', hasThumbnail: false },
    })
    await flushPromises()

    expect(observers).toHaveLength(0)
    expect(fetch).not.toHaveBeenCalled()
    expect(wrapper.find('[data-test="thumb-placeholder"]').exists()).toBe(true)
    wrapper.unmount()
  })

  /** 验证已知有图时按懒加载方式请求缩略图。 */
  it('列表说有图时照常懒加载', async () => {
    const fetch = vi
      .spyOn(thumbnailApi, 'getDashboardThumbnail')
      .mockResolvedValue(null)
    const wrapper = mount(DashboardThumbnail, {
      props: { dashboardId: 'd-1', hasThumbnail: true },
    })
    latest().fire()
    await flushPromises()

    expect(fetch).toHaveBeenCalledWith('d-1')
    wrapper.unmount()
  })
})

/** 验证缩略图占位展示行为。 */
describe('占位图', () => {
  /** 验证无缩略图数据时渲染占位元素。 */
  it('没存过缩略图时画确定性占位，而不是空白', async () => {
    vi.spyOn(thumbnailApi, 'getDashboardThumbnail').mockResolvedValue(null)
    const wrapper = mount(DashboardThumbnail, {
      props: { dashboardId: 'd-9' },
    })
    latest().fire()
    await flushPromises()

    expect(wrapper.find('[data-test="thumb-placeholder"]').exists()).toBe(true)
    expect(wrapper.find('img').exists()).toBe(false)
  })

  /** 验证缩略图请求失败时回退为占位展示。 */
  it('取图失败也退到占位，不把错误抛给页面', async () => {
    vi.spyOn(thumbnailApi, 'getDashboardThumbnail').mockRejectedValue(
      new Error('500'),
    )
    const wrapper = mount(DashboardThumbnail, {
      props: { dashboardId: 'd-9' },
    })
    latest().fire()
    await flushPromises()

    expect(wrapper.find('[data-test="thumb-placeholder"]').exists()).toBe(true)
  })

  /** 验证相同标识重复挂载时占位结果一致。 */
  it('同一张屏两次挂载的占位排布完全一样', async () => {
    vi.spyOn(thumbnailApi, 'getDashboardThumbnail').mockResolvedValue(null)
    /** 挂载组件并返回占位区域 HTML。 */
    const render = async (): Promise<string> => {
      const wrapper = mount(DashboardThumbnail, {
        props: { dashboardId: 'd-same' },
      })
      latest().fire()
      await flushPromises()
      const html = wrapper.get('[data-test="thumb-placeholder"]').html()
      wrapper.unmount()
      return html
    }
    expect(await render()).toBe(await render())
  })
})
