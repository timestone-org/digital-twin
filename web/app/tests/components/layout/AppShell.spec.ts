/** @fileoverview 应用外壳布局、顶栏警告、导航适配、插槽透传与命令面板唤起测试。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { h, KeepAlive, ref } from 'vue'

import AppShell from '@/components/layout/AppShell.vue'
import PageWarning from '@/components/layout/PageWarning.vue'
import { activateEmbed, resetEmbedContext } from '@/features/embed/context'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/', query: {} }),
  RouterLink: {
    props: ['to'],
    template: '<a :href="to"><slot /></a>',
  },
}))

beforeEach(() => {
  resetEmbedContext()
  setActivePinia(createPinia())
  localStorage.clear()
  const auth = useAuthStore()
  auth.user = {
    username: 'admin',
    full_name: '管理员',
    role: { name: 'admin' },
    role_permissions: [],
    direct_permissions: [],
    permissions: [],
  } as never
  auth.accessToken = 'token'
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  resetEmbedContext()
})

/** 顶栏警告预览、列表与生命周期测试。 */
describe('顶栏警告', () => {
  const trigger = 'header [aria-label^="查看本页警告"]'
  const panel = '[role="dialog"][aria-label="本页警告"]'

  /** 验证最新警告定时预览不抢焦点且支持查看全部和自动解除。 */
  it('最新警告预览 5 秒且不抢焦点，收起后可查看全部，解除后自动撤下', async () => {
    vi.useFakeTimers()
    const dirty = ref(false)
    const truncated = ref(false)
    const wrapper = mount(AppShell, {
      attachTo: document.body,
      slots: {
        default: () => [
          h('input'),
          truncated.value &&
            h(PageWarning, { title: '数据截断', message: '只显示前 500 条' }),
          dirty.value &&
            h(PageWarning, { title: '条件变化', message: '请刷新曲线' }),
        ],
      },
    })
    try {
      expect(wrapper.find(trigger).exists()).toBe(false)
      const input = wrapper.get<HTMLInputElement>('main input').element
      input.focus()
      truncated.value = true
      await wrapper.vm.$nextTick()
      await vi.advanceTimersByTimeAsync(3000)
      dirty.value = true
      await wrapper.vm.$nextTick()
      expect(wrapper.get('header [role="status"]').text()).toContain(
        '请刷新曲线',
      )
      expect(document.activeElement).toBe(input)
      await vi.advanceTimersByTimeAsync(4999)
      expect(wrapper.get('header').text()).toContain('请刷新曲线')
      await vi.advanceTimersByTimeAsync(1)
      expect(wrapper.get('header').text()).not.toContain('请刷新曲线')
      expect(wrapper.get(trigger).text()).toBe('2')
      await wrapper.get(trigger).trigger('click')
      expect(document.querySelector(panel)?.textContent).toContain(
        '只显示前 500 条',
      )
      expect(document.querySelector(panel)?.textContent).toContain('请刷新曲线')
      await vi.advanceTimersByTimeAsync(5000)
      expect(wrapper.get(trigger).attributes('aria-expanded')).toBe('true')
      dirty.value = false
      await wrapper.vm.$nextTick()
      expect(wrapper.get(trigger).text()).toBe('1')
      expect(document.querySelector(panel)?.textContent).not.toContain(
        '请刷新曲线',
      )
      truncated.value = false
      await wrapper.vm.$nextTick()
      expect(document.querySelector(panel)).toBeNull()
      expect(wrapper.find(trigger).exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  /** 验证手动收起保留计数并在内容更新时重新预览。 */
  it('手动收起保留计数，内容更新后重新预览，取消时不重播旧警告', async () => {
    const message = ref('缺少 2 条记录')
    const other = ref(false)
    const wrapper = mount(AppShell, {
      slots: {
        default: () => [
          h(PageWarning, { title: '部分加载', message: message.value }),
          other.value &&
            h(PageWarning, { title: '结果过期', message: '请重新查询' }),
        ],
      },
    })
    await wrapper.vm.$nextTick()
    await wrapper.get('[aria-label="收起警告预览"]').trigger('click')
    expect(wrapper.get(trigger).text()).toBe('1')
    expect(wrapper.text()).not.toContain('缺少 2 条记录')
    message.value = '缺少 1 条记录'
    await wrapper.vm.$nextTick()
    expect(wrapper.get(trigger).text()).toBe('1')
    expect(wrapper.text()).toContain('缺少 1 条记录')
    other.value = true
    await wrapper.vm.$nextTick()
    expect(wrapper.get(trigger).text()).toBe('2')
    expect(wrapper.text()).toContain('请重新查询')
    other.value = false
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).not.toContain('缺少 1 条记录')
    expect(wrapper.text()).not.toContain('请重新查询')
    wrapper.unmount()
  })

  /** 验证离开缓存页关闭浮层且切回仅保留未解除警告。 */
  it('离开缓存页关闭浮层，切回只保留当前页未解除的警告', async () => {
    const current = ref('趋势')
    const wrapper = mount(
      {
        render: () =>
          h(KeepAlive, null, {
            default: () =>
              h(
                AppShell,
                { key: current.value, title: current.value },
                {
                  default: () =>
                    current.value === '趋势'
                      ? h(PageWarning, {
                          title: '数据截断',
                          message: '未显示更晚的数据',
                        })
                      : null,
                },
              ),
          }),
      },
      { attachTo: document.body },
    )
    await wrapper.vm.$nextTick()
    await wrapper.get(trigger).trigger('click')
    expect(document.querySelector(panel)?.textContent).toContain(
      '未显示更晚的数据',
    )
    current.value = '台账'
    await wrapper.vm.$nextTick()
    expect(document.querySelector(panel)).toBeNull()
    expect(wrapper.find(trigger).exists()).toBe(false)
    current.value = '趋势'
    await wrapper.vm.$nextTick()
    expect(wrapper.get(trigger).text()).toBe('1')
    expect(wrapper.text()).not.toContain('未显示更晚的数据')
    await wrapper.get(trigger).trigger('click')
    await wrapper.vm.$nextTick()
    document.querySelector<HTMLElement>('[aria-label="收起本页警告"]')?.click()
    await wrapper.vm.$nextTick()
    expect(document.querySelector(panel)).toBeNull()
    wrapper.unmount()
  })

  /** 验证紧凑顶栏通过角标打开警告列表并支持键盘关闭。 */
  it('紧凑顶栏通过角标查看本页警告，键盘可关闭', async () => {
    const query = window.matchMedia('(max-width: 1440px)')
    vi.spyOn(query, 'matches', 'get').mockReturnValue(true)
    vi.spyOn(window, 'matchMedia').mockReturnValue(query)
    const wrapper = mount(AppShell, {
      slots: {
        default: () =>
          h(PageWarning, { title: '配置未保存', message: '请保存修改' }),
      },
      global: { stubs: { teleport: true } },
    })
    await wrapper.vm.$nextTick()
    const badge = wrapper.get('header [role="status"][aria-label="1"]')
    expect(badge.text()).toBe('1')
    await badge.trigger('click')
    expect(wrapper.get(panel).text()).toContain('请保存修改')
    await wrapper.get(panel).trigger('keydown', { key: 'Escape' })
    expect(wrapper.find(panel).exists()).toBe(false)
    await wrapper.get(trigger).trigger('click')
    expect(wrapper.get(panel).text()).toContain('请保存修改')
    wrapper.unmount()
  })
})

/** 应用外壳布局、导航与插槽契约测试。 */
describe('AppShell', () => {
  /** 验证小视口切换为可展开导航且恢复桌面视口后沿用折叠偏好。 */
  it('小视口使用可展开导航，扩大窗口后恢复桌面折叠偏好', async () => {
    const query = window.matchMedia('(max-width: 1023px)')
    const matches = vi.spyOn(query, 'matches', 'get').mockReturnValue(true)
    vi.spyOn(window, 'matchMedia').mockReturnValue(query)
    localStorage.setItem('dt.sidebar.collapsed', '1')
    const wrapper = mount(AppShell, { global: { stubs: { teleport: true } } })
    expect(wrapper.find('aside').exists()).toBe(false)
    await wrapper.get('[aria-label="打开主导航"]').trigger('click')
    expect(wrapper.get('[role="dialog"]').text()).toContain('工作台')
    expect(wrapper.find('.nav-toggle').exists()).toBe(false)
    await wrapper.get('[aria-label="关闭"]').trigger('click')
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)

    matches.mockReturnValue(false)
    query.dispatchEvent(new Event('change'))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[aria-label="打开主导航"]').exists()).toBe(false)
    expect(wrapper.get('aside').classes()).toContain('w-[60px]')
    expect(localStorage.getItem('dt.sidebar.collapsed')).toBe('1')
    wrapper.unmount()
  })

  /** 验证小视口下嵌入与专注模式隐藏主导航入口。 */
  it('小视口的嵌入和专注模式不显示主导航入口', () => {
    const query = window.matchMedia('(max-width: 1023px)')
    vi.spyOn(query, 'matches', 'get').mockReturnValue(true)
    vi.spyOn(window, 'matchMedia').mockReturnValue(query)
    const focused = mount(AppShell, { props: { focusMode: true } })
    expect(focused.find('[aria-label="打开主导航"]').exists()).toBe(false)
    focused.unmount()
    activateEmbed('emerald')
    const embedded = mount(AppShell)
    expect(embedded.find('[aria-label="打开主导航"]').exists()).toBe(false)
    embedded.unmount()
  })

  /** 验证主内容区容器自身不产生滚动。 */
  it('main 是 flex 列且自己不滚——滚动归页面里的数据视图', () => {
    const classes = mount(AppShell).get('main').classes()
    expect(classes).toContain('flex')
    expect(classes).toContain('flex-col')
    expect(classes).toContain('min-h-0')
    expect(classes).toContain('overflow-hidden')
    expect(classes).not.toContain('overflow-y-auto')
  })

  /** 验证默认插槽内容渲染在主内容区。 */
  it('默认插槽渲染在 main 里', () => {
    const wrapper = mount(AppShell, {
      slots: { default: '<p class="probe">页面内容</p>' },
    })
    expect(wrapper.get('main').find('.probe').exists()).toBe(true)
  })

  /** 验证动作插槽内容渲染在顶栏。 */
  it('actions 槽穿到顶栏', () => {
    const wrapper = mount(AppShell, {
      slots: { actions: '<span class="probe">新建</span>' },
    })
    expect(wrapper.get('header').find('.probe').exists()).toBe(true)
  })

  /** 验证标题与副标题正确透传至顶栏。 */
  it('标题与副标题穿到顶栏', () => {
    const wrapper = mount(AppShell, {
      props: { title: '用户管理', subtitle: '账号与角色' },
    })
    expect(wrapper.get('header').text()).toContain('用户管理')
    expect(wrapper.get('header').text()).toContain('账号与角色')
  })

  /** 验证未指定返回目标时顶栏不显示返回入口。 */
  it('返回入口缺省不出现', () => {
    expect(mount(AppShell).get('header').find('a').exists()).toBe(false)
  })

  /** 验证指定返回目标与标签时顶栏显示对应返回入口。 */
  it('给了 backTo 才在顶栏出现返回入口，backLabel 一并透传', () => {
    const wrapper = mount(AppShell, {
      props: { backTo: '/system/users', backLabel: '返回用户列表' },
    })
    const back = wrapper.get('header').get('a')
    expect(back.attributes('href')).toBe('/system/users')
    expect(back.attributes('aria-label')).toBe('返回用户列表')
  })

  /** 验证常规模式下左侧导航栏常驻。 */
  it('左侧导航常驻', () => {
    expect(mount(AppShell).find('aside').exists()).toBe(true)
  })

  /** 验证嵌入模式隐藏全局导航同时保留业务侧栏插槽。 */
  it('嵌入态隐藏全局导航，但保留页面自己的 sidebar 插槽', () => {
    activateEmbed('emerald')
    const wrapper = mount(AppShell, {
      slots: { sidebar: '<nav class="business-sidebar">项目栏</nav>' },
    })

    expect(wrapper.find('aside').exists()).toBe(false)
    expect(wrapper.find('.business-sidebar').exists()).toBe(true)
  })

  /** 验证未提供侧栏插槽时不渲染侧栏容器和分隔条。 */
  it('不填 sidebar 槽时只保留内容区且没有分隔条', () => {
    const wrapper = mount(AppShell, { attachTo: document.body })
    const root = document.querySelector('.dt-grid-bg')
    expect(root?.children).toHaveLength(2)
    expect(wrapper.find('[data-pane="sidebar"]').exists()).toBe(false)
    expect(wrapper.find('[role="separator"]').exists()).toBe(false)
    wrapper.unmount()
  })

  /** 验证提供侧栏插槽时渲染业务侧栏与可调整分隔条。 */
  it('sidebar 槽与内容由同一布局分隔，页面动作留在内容区', () => {
    const wrapper = mount(AppShell, {
      attachTo: document.body,
      slots: { sidebar: '<nav class="probe">项目栏</nav>' },
    })
    expect(wrapper.get('[data-pane="sidebar"] .probe').text()).toBe('项目栏')
    expect(wrapper.find('[data-pane="content"] main').exists()).toBe(true)
    expect(
      wrapper.get('[role="separator"]').attributes('aria-label'),
    ).toContain('业务导航')
    wrapper.unmount()
  })

  /** 验证关闭侧栏显示开关时隐藏侧栏及分隔条。 */
  it('sidebarVisible 关闭时不占导航宽度，也不保留分隔条', async () => {
    const wrapper = mount(AppShell, {
      props: { sidebarVisible: false },
      slots: { sidebar: '<nav class="probe">项目栏</nav>' },
    })
    expect(wrapper.find('.probe').exists()).toBe(false)
    expect(wrapper.find('[role="separator"]').exists()).toBe(false)
    await wrapper.setProps({ sidebarVisible: true })
    expect(wrapper.find('.probe').exists()).toBe(true)
    expect(wrapper.find('[role="separator"]').exists()).toBe(true)
    wrapper.unmount()
  })
})
/** 验证专注模式仅隐藏当前页导航且退出后恢复。 */
it('专注配置只隐藏当前页面导航，退出后恢复', async () => {
  const wrapper = mount(AppShell, { props: { focusMode: true } })
  expect(wrapper.find('aside').exists()).toBe(false)
  expect(wrapper.get('main').classes()).toContain('p-2')
  await wrapper.setProps({ focusMode: false })
  expect(wrapper.find('aside').exists()).toBe(true)
  wrapper.unmount()
})

/** 验证顶栏入口与快捷键可切换命令面板并在卸载时清理监听。 */
it('支持 ⌘K / Ctrl+K 快捷键与顶栏入口唤起命令面板，卸载后移除监听', async () => {
  const wrapper = mount(AppShell, { global: { stubs: { teleport: true } } })
  expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(false)

  await wrapper.get('[data-test="command-palette-trigger"]').trigger('click')
  expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(true)

  window.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, cancelable: true }),
  )
  await wrapper.vm.$nextTick()
  expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(false)

  window.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'k', metaKey: true, cancelable: true }),
  )
  await wrapper.vm.$nextTick()
  expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(true)

  const removeSpy = vi.spyOn(window, 'removeEventListener')
  wrapper.unmount()
  expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function))
})
