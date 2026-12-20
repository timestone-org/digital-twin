/** @fileoverview 顶栏返回入口、标题插槽、换肤入口与时钟行为测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

import AppTopbar from '@/components/layout/AppTopbar.vue'
import { activateEmbed, resetEmbedContext } from '@/features/embed/context'

vi.mock('vue-router', () => ({
  useRouter: () => ({}),
  RouterLink: {
    props: ['to'],
    template: '<a :href="to"><slot /></a>',
  },
}))

beforeEach(() => {
  resetEmbedContext()
})

afterEach(() => {
  vi.restoreAllMocks()
  resetEmbedContext()
})

/** 顶栏返回入口显示与链接语义测试。 */
describe('AppTopbar · 返回入口', () => {
  /** 验证未提供返回目标时不渲染返回入口。 */
  it('缺省不显示——大多数页面是从导航直接进来的，没有「上一层」', () => {
    expect(
      mount(AppTopbar, { props: { title: '用户管理' } })
        .find('a')
        .exists(),
    ).toBe(false)
  })

  /** 验证提供返回目标时渲染为超链接而非普通按钮。 */
  it('给了目标就渲染成链接：中键新标签与复制链接都该照常可用', () => {
    const wrapper = mount(AppTopbar, {
      props: { title: '用户详情', backTo: '/system/users' },
    })
    expect(wrapper.get('a').attributes('href')).toBe('/system/users')
    expect(
      wrapper
        .findAll('button')
        .some((node) => node.attributes('aria-label') === '返回'),
    ).toBe(false)
  })

  /** 验证返回入口默认具备可读名称与悬停提示。 */
  it('图标按钮要有可读名称，缺省是「返回」', () => {
    const wrapper = mount(AppTopbar, { props: { backTo: '/system/users' } })
    expect(wrapper.get('a').attributes('aria-label')).toBe('返回')
    expect(wrapper.get('a').attributes('title')).toBe('返回')
  })

  /** 验证可自定义返回入口的无障碍标签。 */
  it('可读名称可以按去处改写', () => {
    const wrapper = mount(AppTopbar, {
      props: { backTo: '/system/users', backLabel: '返回用户列表' },
    })
    expect(wrapper.get('a').attributes('aria-label')).toBe('返回用户列表')
  })

  /** 验证返回入口位于标题左侧。 */
  it('返回入口排在标题左侧', () => {
    const wrapper = mount(AppTopbar, {
      props: { title: '用户详情', backTo: '/system/users' },
    })
    const html = wrapper.html()
    expect(html.indexOf('aria-label="返回"')).toBeLessThan(
      html.indexOf('用户详情'),
    )
  })
})

/** 顶栏标题、副标题、紧凑模式与动作插槽测试。 */
describe('AppTopbar · 标题与插槽', () => {
  /** 验证未提供标题时不渲染标题元素。 */
  it('没给标题时不渲染空标题元素', () => {
    expect(mount(AppTopbar).find('h1').exists()).toBe(false)
  })

  /** 验证标题与副标题文本正确渲染。 */
  it('标题与副标题各就各位', () => {
    const wrapper = mount(AppTopbar, {
      props: { title: '用户管理', subtitle: '账号与角色' },
    })
    expect(wrapper.get('h1').text()).toBe('用户管理')
    expect(wrapper.get('p').text()).toBe('账号与角色')
  })

  /** 验证标题与副标题提供完整内容悬停提示。 */
  it('标题被截断时悬停能看到全名', () => {
    const wrapper = mount(AppTopbar, {
      props: { title: '审计-全量模块大屏', subtitle: '拖动模块调整布局' },
    })
    expect(wrapper.get('h1').attributes('title')).toBe('审计-全量模块大屏')
    expect(wrapper.get('p').attributes('title')).toBe('拖动模块调整布局')
  })

  /** 验证标题区域支持收缩以保证右侧工具条空间。 */
  it('标题区能让到底，宽工具条的保存钮不被挤进滚动区', () => {
    const wrapper = mount(AppTopbar, { props: { title: '审计大屏' } })
    const block = wrapper.get('h1').element.closest('.shrink-\\[1000\\]')
    expect(block?.classList.contains('min-w-0')).toBe(true)
  })

  /** 验证紧凑模式保持单行并隐藏副标题。 */
  it('紧凑顶栏保持单行定高且隐藏副标题，为右侧工具条留出水平空间', () => {
    const wrapper = mount(AppTopbar, {
      props: { title: '大屏编辑器', subtitle: '拖模块、配属性', compact: true },
      slots: { actions: '<span class="probe">保存</span>' },
    })
    const header = wrapper.get('header')
    expect(header.classes()).toContain('flex-nowrap')
    expect(header.classes()).not.toContain('flex-wrap')
    expect(wrapper.find('p').exists()).toBe(false)
    expect(wrapper.find('.probe').exists()).toBe(true)
  })

  /** 验证动作插槽内容正常渲染。 */
  it('actions 槽落在右侧', () => {
    const wrapper = mount(AppTopbar, {
      slots: { actions: '<span class="probe">新建</span>' },
    })
    expect(wrapper.find('.probe').exists()).toBe(true)
  })
})

/** 顶栏主题切换入口显隐测试。 */
describe('AppTopbar · 换肤入口', () => {
  /** 验证常规模式下顶栏常驻主题切换入口。 */
  it('常驻顶栏：换肤是外壳功能，不该占用归页面所有的 actions 槽', () => {
    const wrapper = mount(AppTopbar, { props: { title: '用户管理' } })
    expect(
      wrapper
        .findAll('button')
        .some((node) => node.attributes('aria-label')?.includes('主题外观')),
    ).toBe(true)
  })

  /** 验证页面动作插槽与主题切换入口并存。 */
  it('页面自己的 actions 与换肤入口并存', () => {
    const wrapper = mount(AppTopbar, {
      props: { title: '用户管理' },
      slots: { actions: '<button aria-label="新建">新建</button>' },
    })
    const labels = wrapper
      .findAll('button')
      .map((node) => node.attributes('aria-label') ?? '')
    expect(labels).toContain('新建')
    expect(labels.some((label) => label.includes('主题外观'))).toBe(true)
  })

  /** 验证嵌入模式下隐藏主题切换入口。 */
  it('嵌入态主题由宿主固定，不显示会写用户偏好的换肤入口', () => {
    activateEmbed('emerald')
    const wrapper = mount(AppTopbar, { props: { title: '嵌入页面' } })
    expect(
      wrapper
        .findAll('button')
        .some((node) => node.attributes('aria-label')?.includes('主题外观')),
    ).toBe(false)
  })
})

/** 顶栏时钟展示与定时器清理测试。 */
describe('AppTopbar · 时钟', () => {
  /** 验证顶栏首次渲染即展示当前时间。 */
  it('首帧就有值：只在 onMounted 之后赋值的话时钟位置会空一帧', () => {
    expect(mount(AppTopbar).text()).toMatch(/\d{1,2}:\d{2}:\d{2}/)
  })

  /** 验证时钟数字均置于等宽单元中以防宽度抖动。 */
  it('数字逐个进等宽格子，宽度不随读数变化', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 5, 9, 5, 3))
    const wrapper = mount(AppTopbar)
    expect(wrapper.findAll('.dt-digits__cell--digit').length).toBe(6)
    vi.useRealTimers()
  })

  /** 验证组件卸载时清理时钟定时器。 */
  it('卸载时清掉定时器——顶栏常驻整个会话，漏一个就持续累积', () => {
    vi.useFakeTimers()
    const clearSpy = vi.spyOn(globalThis, 'clearInterval')
    mount(AppTopbar).unmount()
    expect(clearSpy).toHaveBeenCalled()
    vi.useRealTimers()
  })
})
