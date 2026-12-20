/** @fileoverview 左侧导航栏的权限过滤、展开与折叠交互、状态保持及账号操作测试。 */
import { OverlayScrollbars } from 'overlayscrollbars'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { PERMISSION_CODES } from '@dt/contracts'

import * as authApi from '@/api/auth'
import * as hierarchyApi from '@/api/hierarchy'
import AppNavRail from '@/components/layout/AppNavRail.vue'
import { useAuthStore } from '@/stores/auth'
import { deferred } from '@/testing/hierarchyHarness'

const replace = vi.fn()
let currentPath = '/system/users'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  useRoute: () => ({ path: currentPath, query: {} }),
  RouterLink: {
    props: ['to'],
    template: '<a :href="to"><slot /></a>',
  },
}))

const STORAGE_KEY = 'dt.sidebar.collapsed' // 侧栏折叠偏好存储键
// 启用的层级图能力测试数据
const HIERARCHY_ENABLED = {
  is_enabled: true,
  max_nodes: 300,
  max_edges: 2000,
  history_limit: 50,
}

/** 验证菜单形态显示完整导航且不覆盖桌面折叠偏好。 */
it('菜单形态显示完整导航且不改变桌面折叠偏好', () => {
  localStorage.setItem(STORAGE_KEY, '1')
  signIn([PERMISSION_CODES.userView])
  const wrapper = mount(AppNavRail, { props: { menu: true } })
  expect(wrapper.get('aside').text()).toContain('系统管理')
  expect(wrapper.find('[aria-label="展开侧栏"]').exists()).toBe(false)
  expect(localStorage.getItem(STORAGE_KEY)).toBe('1')
  wrapper.unmount()
})

/**
 * 设置当前登录用户及权限列表。
 * @param codes 权限码列表
 * @param fullName 用户显示姓名
 */
function signIn(codes: string[], fullName: string | null = '管理员'): void {
  const auth = useAuthStore()
  auth.user = {
    username: 'admin',
    full_name: fullName,
    role: { name: 'admin' },
    role_permissions: codes,
    direct_permissions: [],
    permissions: codes,
  } as never
  auth.accessToken = 'token'
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  currentPath = '/system/users'
  replace.mockReset()
  vi.spyOn(hierarchyApi, 'capabilities').mockResolvedValue({
    ...HIERARCHY_ENABLED,
    is_enabled: false,
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 预置折叠状态与登录态后挂载导航栏组件。
 * @param codes 权限码列表
 * @param collapsed 是否以折叠态挂载
 */
function render(codes: string[], collapsed = false) {
  localStorage.setItem(STORAGE_KEY, collapsed ? '1' : '0')
  signIn(codes)
  return mount(AppNavRail)
}

/**
 * 查找侧栏折叠切换按钮。
 * @param wrapper 组件包装器
 */
function toggleButton(wrapper: VueWrapper) {
  return wrapper.get('[aria-controls="app-nav"]')
}

/**
 * 查找系统管理分组展开收起按钮。
 * @param wrapper 组件包装器
 */
function toggleGroup(wrapper: VueWrapper) {
  return wrapper.get('[aria-controls="nav-group-system"]')
}

/**
 * 查找导航区内的工作台首页链接。
 * @param wrapper 组件包装器
 */
function homeLink(wrapper: VueWrapper) {
  return wrapper.get('#app-nav a[href="/"]')
}

/** 导航栏按权限收敛菜单入口测试。 */
describe('AppNavRail · 按权限收敛', () => {
  /** 验证无权限时隐藏受控分组并保留工作台入口。 */
  it('无任何权限时只剩工作台，不显示够不着的分组', () => {
    const wrapper = render([])
    expect(wrapper.text()).not.toContain('系统管理')
    expect(wrapper.find('[aria-label="返回工作台"]').exists()).toBe(true)
  })

  /** 验证拥有用户查看权限时显示系统管理分组。 */
  it('持 user:view 时出现系统管理分组', () => {
    expect(render(['user:view']).text()).toContain('系统管理')
  })

  /** 验证分组内仅展示当前账号有权限的子项。 */
  it('分组里只列出持有权限的那几项', () => {
    const wrapper = render(['user:view'])
    expect(wrapper.find('a[href="/system/users"]').exists()).toBe(true)
    expect(wrapper.find('a[href="/system/route-rules"]').exists()).toBe(false)
  })

  /** 验证折叠态与展开态遵循相同的权限过滤规则。 */
  it('折叠态下的收敛口径与展开态一致', () => {
    const wrapper = render(['user:view'], true)
    const links = wrapper.findAll('.nav-flyout a').map((node) => node.text())
    expect(links).toContain('用户管理')
    expect(links).not.toContain('路由规则')
  })
})

/** 导航栏展开态展示、滚动与交互测试。 */
describe('AppNavRail · 展开态', () => {
  /** 验证多个分组展开时导航区可滚动且顶级项不被压缩。 */
  it('多个分组同时展开时，导航区滚动且顶级菜单块保持尺寸', async () => {
    const wrapper = render(Object.values(PERMISSION_CODES))

    for (const trigger of wrapper.findAll('[aria-controls^="nav-group-"]')) {
      if (trigger.attributes('aria-expanded') === 'false') {
        await trigger.trigger('click')
      }
    }

    expect(wrapper.get('#app-nav').classes()).toContain('overflow-y-auto')
    expect(wrapper.findAll('#app-nav > .nav-tree').length).toBeGreaterThan(1)
    expect(wrapper.findAll('#app-nav > a').length).toBeGreaterThan(1)
    expect(
      wrapper
        .findAll('#app-nav > .nav-tree, #app-nav > a')
        .every((item) => item.classes().includes('shrink-0')),
    ).toBe(true)
  })

  /** 验证展开与折叠切换时导航滚动条状态随之更新。 */
  it('展开侧栏使用覆盖式滚动条，折叠时释放，再展开时恢复', async () => {
    const wrapper = render(['user:view'])
    const viewport = wrapper.get<HTMLElement>('#app-nav').element
    /** 获取导航容器对应的滚动条实例。 */
    const scrollbar = () => OverlayScrollbars(viewport)
    expect(scrollbar()?.options().scrollbars.autoHide).toBe('scroll')
    expect(scrollbar()?.elements().viewport).toBe(viewport)
    expect(
      viewport.contains(
        scrollbar()?.elements().scrollbarVertical.scrollbar ?? null,
      ),
    ).toBe(false)
    await toggleButton(wrapper).trigger('click')
    expect(scrollbar()).toBeUndefined()
    await toggleButton(wrapper).trigger('click')
    expect(scrollbar()?.options().scrollbars.autoHide).toBe('scroll')
    wrapper.unmount()
    expect(scrollbar()).toBeUndefined()
  })

  /** 验证展开态下二级菜单项就地渲染为链接。 */
  it('二级项就地展开成真实链接，而不是飞出面板', () => {
    const wrapper = render(['user:view'])
    expect(wrapper.find('.nav-flyout').exists()).toBe(false)
    expect(wrapper.get('a[href="/system/users"]').text()).toContain('用户管理')
  })

  /** 验证一级菜单项同时展示图标与文字。 */
  it('一级项同时给出图标与文字', () => {
    const wrapper = render([])
    expect(homeLink(wrapper).text()).toContain('工作台')
    expect(homeLink(wrapper).find('svg').exists()).toBe(true)
  })

  /** 验证包含当前路由的分组默认处于展开状态。 */
  it('当前路由落在组内时默认摊开——否则进这一页看不到自己在哪', () => {
    const wrapper = render(['user:view'])
    expect(toggleGroup(wrapper).attributes('aria-expanded')).toBe('true')
  })

  /** 验证不包含当前路由的分组默认收起且可点击展开。 */
  it('不含当前路由的分组默认收起，点开合按钮才摊开', async () => {
    currentPath = '/'
    const wrapper = render(['user:view'])
    expect(wrapper.find('a[href="/system/users"]').exists()).toBe(false)
    expect(toggleGroup(wrapper).attributes('aria-expanded')).toBe('false')

    await toggleGroup(wrapper).trigger('click')
    expect(wrapper.find('a[href="/system/users"]').exists()).toBe(true)
    expect(toggleGroup(wrapper).attributes('aria-expanded')).toBe('true')
  })

  /** 验证点击已展开的分组标题可将其收起。 */
  it('摊开后可以再点回去', async () => {
    const wrapper = render(['user:view'])
    await toggleGroup(wrapper).trigger('click')
    expect(wrapper.find('a[href="/system/users"]').exists()).toBe(false)
  })

  /** 验证切页重挂后手动展开的分组保持展开状态。 */
  it('切页重挂侧栏后，手动摊开的分组不合回去', async () => {
    currentPath = '/'
    const first = render(['user:view'])
    await toggleGroup(first).trigger('click')
    first.unmount()

    currentPath = '/assets'
    const second = render(['user:view'])
    expect(toggleGroup(second).attributes('aria-expanded')).toBe('true')
    expect(second.find('a[href="/system/users"]').exists()).toBe(true)
  })

  /** 验证切页保留桌面导航滚动位置并在会话结束后重置。 */
  it('切页保留桌面导航滚动位置，会话结束后重置', async () => {
    const first = render(['user:view'])
    const nav = first.get<HTMLElement>('#app-nav')
    nav.element.scrollTop = 240
    await nav.trigger('scroll')
    first.unmount()

    currentPath = '/system/roles'
    const second = render(['user:view'])
    expect(second.get('#app-nav').element.scrollTop).toBe(240)
    second.unmount()

    useAuthStore().accessToken = null
    const afterLogin = render(['user:view'])
    expect(afterLogin.get('#app-nav').element.scrollTop).toBe(0)
    afterLogin.unmount()
  })

  /** 验证层级图能力重新获取期间沿用上次结果并在不可用时隐藏入口。 */
  it('切页探测层级图时沿用上次结果，新结果不可用时隐藏入口', async () => {
    localStorage.setItem('dt.nav.openGroups', JSON.stringify(['tools']))
    const next = deferred<typeof HIERARCHY_ENABLED>()
    const probe = vi
      .mocked(hierarchyApi.capabilities)
      .mockResolvedValueOnce(HIERARCHY_ENABLED)
      .mockReturnValueOnce(next.promise)
    const codes = [PERMISSION_CODES.userView, PERMISSION_CODES.hierarchyView]
    const first = render(codes)
    await flushPromises()
    expect(first.find('a[href="/tools/hierarchy"]').exists()).toBe(true)
    first.unmount()

    currentPath = '/system/roles'
    const second = render(codes)
    expect(probe).toHaveBeenCalledTimes(2)
    expect(second.find('a[href="/tools/hierarchy"]').exists()).toBe(true)
    next.resolve({ ...HIERARCHY_ENABLED, is_enabled: false })
    await flushPromises()
    expect(second.find('a[href="/tools/hierarchy"]').exists()).toBe(false)
    second.unmount()
  })

  /** 验证当前子项标记当前页无障碍属性。 */
  it('当前子项标成 aria-current="page"', () => {
    const wrapper = render(['user:view'])
    expect(
      wrapper.get('a[href="/system/users"]').attributes('aria-current'),
    ).toBe('page')
  })

  /** 验证仅在折叠态下为叶子导航项提供悬停标题提示。 */
  it('展开态叶子导航不挂冗余 title，折叠态才提供悬停提示', async () => {
    const wrapper = render([])
    expect(homeLink(wrapper).attributes('title')).toBeUndefined()
    await toggleButton(wrapper).trigger('click')
    expect(homeLink(wrapper).attributes('title')).toBe('工作台')
    wrapper.unmount()
  })

  /** 验证激活菜单项在视口外时自动滚入可见区域。 */
  it('激活菜单项落在视口外时自动滚入可见区，已在视口内则保持原滚动位置', async () => {
    const wrapper = render(['user:view'])
    const navEl = wrapper.get<HTMLElement>('#app-nav').element
    Object.defineProperty(navEl, 'clientHeight', {
      configurable: true,
      value: 300,
    })
    const scrollIntoView = vi.fn()
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(
      scrollIntoView,
    )
    let activeTop = 360
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        if (this === navEl) {
          return {
            top: 0,
            bottom: 300,
            left: 0,
            right: 216,
            width: 216,
            height: 300,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          }
        }
        if (this.getAttribute('aria-current') === 'page') {
          return {
            top: activeTop,
            bottom: activeTop + 32,
            left: 0,
            right: 200,
            width: 200,
            height: 32,
            x: 0,
            y: activeTop,
            toJSON: () => ({}),
          }
        }
        return {
          top: 0,
          bottom: 0,
          left: 0,
          right: 0,
          width: 0,
          height: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }
      },
    )

    await toggleButton(wrapper).trigger('click')
    await toggleButton(wrapper).trigger('click')
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })

    scrollIntoView.mockClear()
    activeTop = 120
    await toggleButton(wrapper).trigger('click')
    await toggleButton(wrapper).trigger('click')
    expect(scrollIntoView).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  /** 验证异步插入层级图导致激活项落出视口底部时自动滚回可见区，手动滚动后不强制抢回。 */
  it('异步插入层级图将底部激活项顶出视口时自动滚回可见区，用户手动滚动后不强行拉回', async () => {
    localStorage.setItem('dt.nav.openGroups', JSON.stringify(['tools']))
    const probe = deferred<typeof HIERARCHY_ENABLED>()
    vi.mocked(hierarchyApi.capabilities).mockReturnValueOnce(probe.promise)

    const scrollIntoView = vi.fn()
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(
      scrollIntoView,
    )

    let activeTop = 260
    const wrapper = render([
      PERMISSION_CODES.userView,
      PERMISSION_CODES.hierarchyView,
    ])
    const navEl = wrapper.get<HTMLElement>('#app-nav').element
    Object.defineProperty(navEl, 'clientHeight', {
      configurable: true,
      value: 300,
    })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        if (this === navEl) {
          return {
            top: 0,
            bottom: 300,
            left: 0,
            right: 216,
            width: 216,
            height: 300,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          }
        }
        if (this.getAttribute('aria-current') === 'page') {
          return {
            top: activeTop,
            bottom: activeTop + 32,
            left: 0,
            right: 200,
            width: 200,
            height: 32,
            x: 0,
            y: activeTop,
            toJSON: () => ({}),
          }
        }
        return {
          top: 0,
          bottom: 0,
          left: 0,
          right: 0,
          width: 0,
          height: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }
      },
    )

    scrollIntoView.mockClear()
    activeTop = 308
    probe.resolve(HIERARCHY_ENABLED)
    await flushPromises()
    expect(wrapper.find('a[href="/tools/hierarchy"]').exists()).toBe(true)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })

    scrollIntoView.mockClear()
    navEl.scrollTop = 100
    await wrapper.get('#app-nav').trigger('scroll')
    const transitionEvent = new Event('transitionend', { bubbles: true })
    Object.defineProperty(transitionEvent, 'propertyName', {
      value: 'grid-template-rows',
    })
    navEl.dispatchEvent(transitionEvent)
    expect(scrollIntoView).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

/** 导航栏折叠态图标与飞出面板交互测试。 */
describe('AppNavRail · 折叠态', () => {
  /** 验证折叠态导航区不启用纵向滚动裁剪。 */
  it('导航区不开滚动裁剪，飞出面板可以伸出侧栏', () => {
    expect(render(['user:view'], true).get('#app-nav').classes()).not.toContain(
      'overflow-y-auto',
    )
  })

  /** 验证折叠态仅显示图标并启用飞出面板。 */
  it('只剩图标，一级文字收掉', () => {
    const wrapper = render(['user:view'], true)
    expect(homeLink(wrapper).text()).toBe('')
    expect(wrapper.find('.nav-flyout').exists()).toBe(true)
  })

  /** 验证指针移入分组时展开飞出面板。 */
  it('指针移入时展开飞出面板', async () => {
    const wrapper = render(['user:view'], true)
    await wrapper.find('.nav-group').trigger('mouseenter')
    expect(wrapper.find('.nav-flyout').attributes('aria-hidden')).toBe('false')
    expect(wrapper.get('.nav-trigger button').attributes('aria-expanded')).toBe(
      'true',
    )
  })

  /** 验证指针移出分组时收起飞出面板。 */
  it('移出后收起', async () => {
    const wrapper = render(['user:view'], true)
    await wrapper.find('.nav-group').trigger('mouseenter')
    await wrapper.find('.nav-group').trigger('mouseleave')
    expect(wrapper.find('.nav-flyout').attributes('aria-hidden')).toBe('true')
  })

  /** 验证键盘聚焦进出分组时飞出面板同步展开与收起。 */
  it('键盘聚焦进来同样展开——只认 hover 的话键盘用户进不去', async () => {
    const wrapper = render(['user:view'], true)
    await wrapper.find('.nav-group').trigger('focusin')
    expect(wrapper.find('.nav-flyout').attributes('aria-hidden')).toBe('false')
    await wrapper.find('.nav-group').trigger('focusout')
    expect(wrapper.find('.nav-flyout').attributes('aria-hidden')).toBe('true')
  })

  /** 验证按退出键收起面板并将焦点归还给分组按钮。 */
  it('Esc 收起面板，并把焦点还给分组按钮', async () => {
    localStorage.setItem(STORAGE_KEY, '1')
    signIn(['user:view'])
    const wrapper = mount(AppNavRail, { attachTo: document.body })
    await wrapper.find('.nav-group').trigger('mouseenter')
    await wrapper.find('.nav-group').trigger('keydown.esc')
    expect(wrapper.find('.nav-flyout').attributes('aria-hidden')).toBe('true')
    expect(document.activeElement?.getAttribute('aria-label')).toBe('系统管理')
    wrapper.unmount()
  })

  /** 验证面板未展开时按退出键不触发收起变化。 */
  it('未展开时按 Esc 不做任何事', async () => {
    const wrapper = render(['user:view'], true)
    await wrapper.find('.nav-group').trigger('keydown.esc')
    expect(wrapper.find('.nav-flyout').attributes('aria-hidden')).toBe('true')
  })

  /** 验证点击分组按钮可收起已展开的飞出面板。 */
  it('点分组按钮可以把已展开的面板压下去', async () => {
    const wrapper = render(['user:view'], true)
    await wrapper.find('.nav-group').trigger('mouseenter')
    await wrapper.find('.nav-trigger button').trigger('click')
    expect(wrapper.find('.nav-flyout').attributes('aria-hidden')).toBe('true')
  })

  /** 验证当前路由所在分组保持激活标记。 */
  it('当前路由所在的分组标成活跃', () => {
    const wrapper = render(['user:view'], true)
    expect(wrapper.find('[aria-current="page"]').exists()).toBe(true)
  })
})

/** 导航栏展开与折叠形态切换测试。 */
describe('AppNavRail · 形态切换', () => {
  /** 验证折叠切换按钮使用紧凑尺寸档位。 */
  it('折叠钮用 xs 档，不按正常按钮的分量做', () => {
    expect(toggleButton(render([])).classes()).toContain('dt-btn--xs')
  })

  /** 验证折叠按钮的无障碍名称和展开状态随形态更新。 */
  it('折叠钮的可读名称与 aria-expanded 随形态走', async () => {
    const wrapper = render([])
    expect(toggleButton(wrapper).attributes('aria-label')).toBe('折叠侧栏')
    expect(toggleButton(wrapper).attributes('aria-expanded')).toBe('true')

    await toggleButton(wrapper).trigger('click')
    expect(toggleButton(wrapper).attributes('aria-label')).toBe('展开侧栏')
    expect(toggleButton(wrapper).attributes('aria-expanded')).toBe('false')
  })

  /** 验证点击折叠按钮可切换导航栏形态。 */
  it('点一下就换形态：文字收掉、飞出面板接手', async () => {
    const wrapper = render(['user:view'])
    await toggleButton(wrapper).trigger('click')
    expect(wrapper.find('.nav-flyout').exists()).toBe(true)
    expect(homeLink(wrapper).text()).toBe('')
  })

  /** 验证切换形态后偏好会持久化供后续加载读取。 */
  it('形态写回存储，下次进页面不弹回默认', async () => {
    const wrapper = render(['user:view'])
    await toggleButton(wrapper).trigger('click')
    expect(localStorage.getItem(STORAGE_KEY)).toBe('1')
    expect(mount(AppNavRail).find('.nav-flyout').exists()).toBe(true)
  })

  /** 验证折叠按钮使用的图标名称均已注册。 */
  it('折叠钮用的图标名都已登记——未登记的名字只会静默不渲染', async () => {
    const { isIconName } = await import('@dt/ui')
    expect(
      ['chevron-up', 'chevron-down'].filter((name) => !isIconName(name)),
    ).toEqual([])
  })
})

/** 导航栏品牌区与账号操作测试。 */
describe('AppNavRail · 品牌与账号', () => {
  /** 验证顶部品牌标志可点击返回工作台。 */
  it('顶部是项目标志，点它回工作台', () => {
    const wrapper = render([])
    const brand = wrapper.get('[aria-label="返回工作台"]')
    expect(brand.text()).toBe('数字孪生')
    expect(brand.attributes('href')).toBe('/')
    expect(brand.find('svg.app-logo').exists()).toBe(true)
  })

  /** 验证折叠态品牌标志尺寸小于展开态。 */
  it('折叠态下标志缩一档，给 60px 的条留出余量', () => {
    const collapsed = render([], true).get('svg.app-logo').attributes('width')
    const expanded = render([]).get('svg.app-logo').attributes('width')
    expect(Number(collapsed)).toBeLessThan(Number(expanded))
  })

  /** 验证头像显示姓名首字并在缺失时回退为问号。 */
  it('头像取显示名的首字，缺省是问号', () => {
    expect(render(['user:view']).text()).toContain('管')
    setActivePinia(createPinia())
    const auth = useAuthStore()
    auth.user = null
    expect(mount(AppNavRail).text()).toContain('?')
  })

  /** 验证展开态账号显示名按姓名与用户名顺序回退。 */
  it.each([
    { fullName: '管理员', expected: '管理员' },
    { fullName: '', expected: 'admin' },
    { fullName: null, expected: 'admin' },
  ])(
    '展开态的账号显示名为 $expected（姓名 $fullName）',
    ({ fullName, expected }) => {
      signIn([], fullName)
      const avatar = mount(AppNavRail).get('a[href="/profile"]')
      expect(avatar.attributes('title')).toBe(expected)
      expect(avatar.element.nextElementSibling?.textContent?.trim()).toBe(
        expected,
      )
    },
  )

  /** 验证退出登录后跳转至登录页。 */
  it('登出后跳登录页', async () => {
    vi.spyOn(authApi, 'revokeSession').mockResolvedValue()
    const wrapper = render(['user:view'])
    await wrapper.find('[aria-label="退出登录"]').trigger('click')
    await flushPromises()
    expect(replace).toHaveBeenCalledWith({ name: 'login' })
  })
})
