/**
 * @fileoverview 工作台首页各操作入口与对应弹窗打开指令的映射契约测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { PERMISSION_CODES } from '@dt/contracts'

import * as dashboardApi from '@/api/dashboard'
import type { DashboardSummary, ProjectSummary } from '@/api/dashboardWire'
import HomePage from '@/pages/Home/index.vue'
import { useAuthStore } from '@/stores/auth'

const open = vi.fn()
vi.mock('@/pages/Home/scripts/useWorkbenchDialogs', () => ({
  useWorkbenchDialogs: () => ({
    openName: { value: null },
    target: { value: null },
    isOpen: () => false,
    open,
    close: vi.fn(),
  }),
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useRoute: () => ({ path: '/', query: {} }),
  RouterLink: { props: ['to'], template: '<a><slot /></a>' },
}))

vi.mock(import('@/api/dashboardThumbnail'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDashboardThumbnail: vi.fn().mockResolvedValue(null),
}))

// 测试用项目摘要数据
const PROJECT: ProjectSummary = {
  id: 'p-1',
  name: '一号厂区',
  description: null,
  themeJson: {},
  brandJson: {},
  dashboardCount: 1,
  createdAt: '2026-08-01T00:00:00Z',
  updatedAt: '2026-08-01T00:00:00Z',
}

// 测试用大屏摘要数据
const DASHBOARD: DashboardSummary = {
  id: 'd-1',
  projectId: 'p-1',
  name: '产线总览',
  description: null,
  designWidth: 1920,
  designHeight: 1080,
  rowVersion: 1,
  schemaVersion: 1,
  isPublic: false,
  nodeCount: 4,
  createdAt: '2026-08-01T00:00:00Z',
  updatedAt: '2026-08-01T00:00:00Z',
}

/** 注入测试用户的登录状态与管理权限。 */
function signIn(): void {
  const auth = useAuthStore()
  const permissions = [
    PERMISSION_CODES.dashboardView,
    PERMISSION_CODES.dashboardEdit,
    PERMISSION_CODES.dashboardManage,
  ]
  auth.user = {
    username: 'u',
    role: { name: 'r' },
    role_permissions: permissions,
    direct_permissions: [],
    permissions,
  } as never
  auth.accessToken = 'token'
}

/**
 * 挂载工作台首页并等待初始数据加载完成。
 * @param projects 模拟返回的项目列表
 */
async function render(projects: ProjectSummary[] = [PROJECT]) {
  vi.spyOn(dashboardApi, 'listProjects').mockResolvedValue({
    items: projects,
    page: 1,
    size: 60,
    total: projects.length,
  })
  vi.spyOn(dashboardApi, 'listDashboards').mockResolvedValue({
    items: projects.length === 0 ? [] : [DASHBOARD],
    page: 1,
    size: 60,
    total: projects.length === 0 ? 0 : 1,
  })
  const wrapper = mount(HomePage, { attachTo: document.body })
  await flushPromises()
  return wrapper
}

/**
 * 打开大屏卡片菜单并点击指定菜单项。
 * @param wrapper 页面挂载包装器
 * @param label 目标菜单项文本
 */
async function pickCardMenu(wrapper: VueWrapper, label: string): Promise<void> {
  const trigger = wrapper
    .get('[data-test="dashboard-card"]')
    .findAll('button')
    .find((button) => button.attributes('aria-haspopup') === 'menu')
  await trigger?.trigger('click')
  await flushPromises()
  ;[...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find((item) => item.textContent?.includes(label) === true)
    ?.click()
  await flushPromises()
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  open.mockReset()
  signIn()
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/** 验证顶栏与工具条入口对应的目标弹窗。 */
describe('顶栏与工具条入口', () => {
  const CASES = [
    ['open-template-library', 'template-library'],
    ['open-project-settings', 'project-settings'],
    ['open-import', 'import'],
    ['open-new-dashboard', 'new-dashboard'],
  ] as const

  for (const [hook, dialog] of CASES) {
    /** 验证入口触发对应的目标弹窗。 */
    it(`${hook} 开的是 ${dialog}`, async () => {
      const wrapper = await render()
      await wrapper.get(`[data-test="${hook}"]`).trigger('click')
      expect(open).toHaveBeenCalledWith(dialog)
      wrapper.unmount()
    })
  }
})

/** 验证项目侧栏与空态中的新建项目入口。 */
describe('项目栏与空态入口', () => {
  /** 验证有项目时头部新建入口打开新建项目弹窗。 */
  it('有项目时项目栏头部新建入口开 new-project', async () => {
    const wrapper = await render()
    await wrapper.get('[data-test="sidebar-create-project"]').trigger('click')
    expect(
      wrapper.find('[data-test="sidebar-create-project-wide"]').exists(),
    ).toBe(false)
    expect(open).toHaveBeenCalledWith('new-project')
    wrapper.unmount()
  })

  /** 验证无项目时侧栏引导与空态按钮均打开新建项目弹窗。 */
  it('没有项目时侧栏引导与空态里的按钮同样开 new-project', async () => {
    const wrapper = await render([])
    await wrapper
      .get('[data-test="sidebar-create-project-wide"]')
      .trigger('click')
    await wrapper.get('[data-test="empty-create-project"]').trigger('click')
    expect(open).toHaveBeenNthCalledWith(1, 'new-project')
    expect(open).toHaveBeenNthCalledWith(2, 'new-project')
    wrapper.unmount()
  })
})

/** 验证大屏卡片菜单动作对应的目标弹窗与目标数据。 */
describe('卡片上要弹窗的三个动作', () => {
  const CASES = [
    ['发布与分享', 'share'],
    ['另存为模板', 'save-as-template'],
    ['绑定自检', 'validate'],
  ] as const

  for (const [label, dialog] of CASES) {
    /** 验证卡片菜单动作携带当前大屏并打开目标弹窗。 */
    it(`「${label}」开 ${dialog}，并带上这张屏`, async () => {
      const wrapper = await render()
      await pickCardMenu(wrapper, label)
      expect(open).toHaveBeenCalledWith(dialog, DASHBOARD)
      wrapper.unmount()
    })
  }
})
