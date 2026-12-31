/**
 * @fileoverview 验证工作台首页的权限门禁、数据加载与竞态保护、缩略图更新、搜索筛选及弹窗和卡片动作联动。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { PERMISSION_CODES } from '@dt/contracts'
import type { Page } from '@dt/contracts'

import * as dashboardApi from '@/api/dashboard'
import * as client from '@/api/client'
import {
  getDashboardThumbnail,
  saveDashboardThumbnail,
} from '@/api/dashboardThumbnail'
import { listDashboardTemplates } from '@/api/dashboardTemplates'
import * as transferApi from '@/api/dashboardTransfer'
import type { DashboardSummary, ProjectSummary } from '@/api/dashboardWire'
import { STORAGE_KEYS } from '@/config/storage'
import HomePage from '@/pages/Home/index.vue'
import PointBindingChoiceDialog from '@/features/dashboard/PointBindingChoiceDialog.vue'
import NewProjectDialog from '@/pages/Home/components/NewProjectDialog.vue'
import TemplateLibraryDialog from '@/pages/Home/components/TemplateLibraryDialog.vue'
import WorkbenchDialogs from '@/pages/Home/components/WorkbenchDialogs.vue'
import { useAuthStore } from '@/stores/auth'

vi.mock('@/api/dashboardTemplates', () => ({
  listDashboardTemplates: vi.fn(),
  createDashboardTemplate: vi.fn(),
  deleteDashboardTemplate: vi.fn(),
  instantiateDashboardTemplate: vi.fn(),
}))

const downloadJson = vi.fn()
vi.mock('@/utils/downloadJson', () => ({
  downloadJson: (data: unknown, name: string): void => {
    downloadJson(data, name)
  },
  toFileName: (name: string): string => name,
}))

const push = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
  useRoute: () => ({ path: '/', query: {} }),
  RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
}))

vi.mock(import('@/api/dashboardThumbnail'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDashboardThumbnail: vi.fn().mockResolvedValue(null),
}))

const confirmSpy = vi.fn<() => Promise<boolean>>()
const toastSuccess = vi.fn()
const toastError = vi.fn()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useConfirm: () => ({ ask: confirmSpy }),
    useToast: () => ({
      success: toastSuccess,
      error: toastError,
      info: vi.fn(),
      warning: vi.fn(),
    }),
  }
})

// 完整大屏权限码集合
const ALL_CODES = [
  PERMISSION_CODES.dashboardView,
  PERMISSION_CODES.dashboardEdit,
  PERMISSION_CODES.dashboardManage,
]

/**
 * 构造项目摘要数据。
 * @param over 需要覆盖的字段
 */
function project(over: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    id: 'p-1',
    name: '一号厂区',
    description: null,
    themeJson: {},
    brandJson: {},
    dashboardCount: 2,
    createdAt: '2026-08-01T00:00:00Z',
    updatedAt: '2026-08-01T00:00:00Z',
    ...over,
  }
}

/**
 * 构造大屏摘要数据。
 * @param over 需要覆盖的字段
 */
function dashboard(over: Partial<DashboardSummary> = {}): DashboardSummary {
  return {
    id: 'd-1',
    projectId: 'p-1',
    name: '产线总览',
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    rowVersion: 3,
    schemaVersion: 1,
    isPublic: false,
    nodeCount: 12,
    createdAt: '2026-08-01T00:00:00Z',
    updatedAt: '2026-08-01T00:00:00Z',
    ...over,
  }
}

/**
 * 构造分页响应对象。
 * @param items 当前页数据项
 * @param total 总条数
 */
function pageOf<T>(items: T[], total = items.length): Page<T> {
  return { items, page: 1, size: 60, total }
}

/** 重置弹窗模板列表接口的默认空响应。 */
function stubDialogApis(): void {
  vi.mocked(listDashboardTemplates).mockResolvedValue({
    items: [],
    page: 1,
    size: 20,
    total: 0,
  })
}

/**
 * 设置当前登录用户与权限码。
 * @param permissions 授权权限码列表
 */
function signIn(permissions: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    username: 'u',
    role: { name: 'r' },
    role_permissions: permissions,
    direct_permissions: [],
    permissions,
  } as never
  auth.accessToken = 'token'
}

// 示例项目列表
const PROJECTS = [
  project(),
  project({ id: 'p-2', name: '二号厂区', dashboardCount: 1 }),
]

/**
 * 设置项目与大屏列表接口的默认返回值。
 * @param projects 项目列表
 * @param dashboards 大屏列表
 */
function stubList(
  projects: ProjectSummary[] = PROJECTS,
  dashboards: DashboardSummary[] = [dashboard()],
): void {
  vi.spyOn(dashboardApi, 'listProjects').mockResolvedValue(pageOf(projects))
  vi.spyOn(dashboardApi, 'listDashboards').mockResolvedValue(pageOf(dashboards))
}

/** 挂载工作台首页并等待异步渲染完成。 */
async function render(): Promise<VueWrapper> {
  const wrapper = mount(HomePage, { attachTo: document.body })
  await flushPromises()
  return wrapper
}

/**
 * 获取侧栏中的所有项目行节点。
 * @param wrapper 组件挂载封装
 */
function projectRows(wrapper: VueWrapper) {
  return wrapper.findAll('[data-test="project-row"]')
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  push.mockReset()
  toastSuccess.mockReset()
  toastError.mockReset()
  downloadJson.mockReset()
  confirmSpy.mockReset().mockResolvedValue(true)
  stubDialogApis()
  signIn(ALL_CODES)
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/** 工作台首屏取数与状态渲染契约。 */
describe('取数与渲染', () => {
  /** 验证同时展示项目列表与当前项目的大屏列表。 */
  it('左边列项目、右边列当前项目的大屏', async () => {
    stubList()
    const wrapper = await render()
    expect(wrapper.text()).toContain('一号厂区')
    expect(wrapper.text()).toContain('二号厂区')
    expect(wrapper.text()).toContain('产线总览')
  })

  /** 验证大屏查询仅限定当前选中项目。 */
  it('大屏只按当前项目拉', async () => {
    stubList()
    await render()
    expect(dashboardApi.listDashboards).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'p-1' }),
    )
  })

  /** 验证分页未完全展示时显示已列出数量提示。 */
  it('列表被截断时把「还有多少没列出来」说出来', async () => {
    vi.spyOn(dashboardApi, 'listProjects').mockResolvedValue(pageOf(PROJECTS))
    vi.spyOn(dashboardApi, 'listDashboards').mockResolvedValue(
      pageOf([dashboard()], 120),
    )
    expect((await render()).text()).toContain('已列出前 1 个')
  })

  /** 验证项目列表请求失败时展示错误态并支持重试恢复。 */
  it('取数失败给错误态与重试入口', async () => {
    vi.spyOn(dashboardApi, 'listProjects').mockRejectedValue(
      new Error('后端挂了'),
    )
    vi.spyOn(dashboardApi, 'listDashboards').mockResolvedValue(pageOf([]))
    const wrapper = await render()
    expect(wrapper.text()).toContain('加载失败')

    vi.spyOn(dashboardApi, 'listProjects').mockResolvedValue(pageOf(PROJECTS))
    const retry = wrapper
      .findAll('button')
      .find((button) => button.text() === '重试')
    await retry?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('一号厂区')
  })

  /** 验证无项目时展示空态和新建项目入口。 */
  it('一个项目都没有时给空态与新建项目入口', async () => {
    stubList([], [])
    const wrapper = await render()
    expect(wrapper.get('[data-test="no-projects"]').text()).toContain(
      '暂无项目',
    )
    expect(wrapper.find('[data-test="empty-create-project"]').exists()).toBe(
      true,
    )
  })

  /** 验证项目下无大屏时展示空态。 */
  it('项目下没有大屏时给空态', async () => {
    stubList(PROJECTS, [])
    expect((await render()).text()).toContain('暂无大屏')
  })
})

/** 缩略图保存后的界面更新契约。 */
describe('缩略图保存回执', () => {
  const saved = {
    dashboardId: 'thumbnail-receipt',
    data: 'data:image/png;base64,AAAA',
    updatedAt: '2026-08-01T00:00:00Z',
  }
  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', undefined)
    vi.mocked(getDashboardThumbnail).mockReset().mockResolvedValue(saved)
    vi.spyOn(client, 'requestData').mockResolvedValue({
      dashboard_id: saved.dashboardId,
      data: saved.data,
      updated_at: saved.updatedAt,
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  /** 验证不同上传时机下返回工作台均展示最新缩略图。 */
  it.each(['卡片挂载前', '卡片挂载后'])(
    '首次上传在%s完成，返回工作台就显示新图',
    async (timing) => {
      stubList()
      /** 结束挂起的大屏列表请求。 */
      let finish = (): void => undefined
      vi.mocked(dashboardApi.listDashboards).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () =>
              resolve(
                pageOf([
                  dashboard({ id: saved.dashboardId, hasThumbnail: false }),
                ]),
              )
          }),
      )
      const wrapper = await render()
      if (timing === '卡片挂载后') {
        finish()
        await flushPromises()
        expect(wrapper.find('[data-test="thumb-placeholder"]').exists()).toBe(
          true,
        )
      }
      await saveDashboardThumbnail(saved.dashboardId, saved.data)
      if (timing === '卡片挂载前') finish()
      await flushPromises()
      expect(
        wrapper.find('[data-test="dashboard-card"] img').attributes('src'),
      ).toBe(saved.data)
      wrapper.unmount()
    },
  )

  /** 验证较早开始的缩略图读取不会覆盖新上传结果。 */
  it('旧图读取晚于新图上传完成，卡片仍显示新图', async () => {
    stubList(PROJECTS, [dashboard({ id: saved.dashboardId })])
    /** 结束挂起的缩略图读取请求。 */
    let finish = (): void => undefined
    vi.mocked(getDashboardThumbnail).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ ...saved, data: 'data:image/png;base64,OLD' })
        }),
    )
    const wrapper = await render()
    expect(getDashboardThumbnail).toHaveBeenCalledTimes(1)
    await saveDashboardThumbnail(saved.dashboardId, saved.data)
    finish()
    await flushPromises()
    expect(
      wrapper.get('[data-test="dashboard-card"] img').attributes('src'),
    ).toBe(saved.data)
    wrapper.unmount()
  })

  /** 验证首次上传失败时保持占位展示且不请求缺失缩略图。 */
  it('首次上传失败时继续显示占位，不请求缺失的缩略图', async () => {
    stubList(PROJECTS, [
      dashboard({ id: saved.dashboardId, hasThumbnail: false }),
    ])
    const wrapper = await render()
    vi.mocked(client.requestData).mockRejectedValueOnce(new Error('上传失败'))
    await expect(
      saveDashboardThumbnail(saved.dashboardId, saved.data),
    ).rejects.toThrow('上传失败')
    await flushPromises()
    expect(getDashboardThumbnail).not.toHaveBeenCalled()
    expect(wrapper.find('[data-test="thumb-placeholder"]').exists()).toBe(true)
    wrapper.unmount()
  })
})

/** 缺少大屏查看权限时的访问控制契约。 */
describe('没有查看权限', () => {
  /** 验证无查看权限时不发起项目和大屏请求。 */
  it('一个请求都不发', async () => {
    signIn([])
    stubList()
    await render()
    expect(dashboardApi.listProjects).not.toHaveBeenCalled()
    expect(dashboardApi.listDashboards).not.toHaveBeenCalled()
  })

  /** 验证无查看权限时展示空态提示而非错误态。 */
  it('给的是空态不是错误态', async () => {
    signIn([])
    stubList()
    const wrapper = await render()
    expect(wrapper.get('[data-test="no-view-permission"]').text()).toContain(
      '没有大屏查看权限',
    )
    expect(wrapper.text()).not.toContain('加载失败')
  })

  /** 验证无查看权限时不渲染侧栏项目列表。 */
  it('连项目栏都不画', async () => {
    signIn([])
    stubList()
    expect(projectRows(await render())).toHaveLength(0)
  })
})

/** 项目切换与选择持久化契约。 */
describe('切项目', () => {
  /** 验证先发后回的旧项目请求不会覆盖新项目结果。 */
  it('慢的那次后返回也不许盖掉快的那次', async () => {
    vi.spyOn(dashboardApi, 'listProjects').mockResolvedValue(pageOf(PROJECTS))
    const settlers: Array<(page: Page<DashboardSummary>) => void> = []
    vi.spyOn(dashboardApi, 'listDashboards').mockImplementation(
      () =>
        new Promise<Page<DashboardSummary>>((resolve) => {
          settlers.push(resolve)
        }),
    )

    const wrapper = mount(HomePage)
    await flushPromises()
    await projectRows(wrapper)[1]?.trigger('click')
    await flushPromises()

    settlers[1]?.(pageOf([dashboard({ id: 'd-2', name: '二号屏' })]))
    await flushPromises()
    settlers[0]?.(pageOf([dashboard({ id: 'd-1', name: '一号屏' })]))
    await flushPromises()

    expect(wrapper.text()).toContain('二号屏')
    expect(wrapper.text()).not.toContain('一号屏')
  })

  /** 验证切换项目后持久化选中项目标识。 */
  it('选中的项目写进 localStorage', async () => {
    stubList()
    const wrapper = await render()
    await projectRows(wrapper)[1]?.trigger('click')
    await flushPromises()
    expect(localStorage.getItem(STORAGE_KEYS.lastProject)).toBe('p-2')
  })

  /** 验证重新挂载时恢复上次选中的项目。 */
  it('重新挂载沿用上次选中的项目', async () => {
    localStorage.setItem(STORAGE_KEYS.lastProject, 'p-2')
    stubList()
    await render()
    expect(dashboardApi.listDashboards).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'p-2' }),
    )
  })

  /** 验证记录的项目不存在时回退至首个项目。 */
  it('记着的项目已经不在了就回落到第一个', async () => {
    localStorage.setItem(STORAGE_KEYS.lastProject, 'p-gone')
    stubList()
    await render()
    expect(dashboardApi.listDashboards).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'p-1' }),
    )
  })
})

/** 大屏搜索过滤契约。 */
describe('搜索', () => {
  /** 验证按关键字仅显示名称匹配的大屏。 */
  it('只留名字匹配的大屏', async () => {
    stubList(PROJECTS, [
      dashboard({ id: 'd-1', name: '产线总览' }),
      dashboard({ id: 'd-2', name: '能耗看板' }),
    ])
    const wrapper = await render()
    await wrapper.get('[data-test="dashboard-search"]').setValue('能耗')
    await flushPromises()
    expect(wrapper.text()).toContain('能耗看板')
    expect(wrapper.text()).not.toContain('产线总览')
  })

  /** 验证无匹配结果时显示搜索未命中提示。 */
  it('搜不到时说清是搜索没命中，不是这个项目空了', async () => {
    stubList()
    const wrapper = await render()
    await wrapper.get('[data-test="dashboard-search"]').setValue('查无此屏')
    await flushPromises()
    expect(wrapper.text()).toContain('未找到匹配的大屏')
  })
})

/** 顶栏与工具条入口可见性及交互契约。 */
describe('顶栏与工具条入口', () => {
  const ENTRIES = [
    'open-template-library',
    'open-project-settings',
    'open-import',
    'open-new-dashboard',
  ] as const

  /** 验证展示四个核心操作入口并隐藏独立的运行参数入口。 */
  it('四个入口都在，且不再展示独立的运行参数入口', async () => {
    stubList()
    const wrapper = await render()
    for (const entry of ENTRIES) {
      expect(wrapper.find(`[data-test="${entry}"]`).exists()).toBe(true)
    }
    expect(wrapper.find('[data-test="open-runtime-params"]').exists()).toBe(
      false,
    )
  })

  /** 验证点击模板库入口后切换展开状态。 */
  it('点模板库把弹窗开关翻过去', async () => {
    stubList()
    const wrapper = await render()
    const button = wrapper.get('[data-test="open-template-library"]')
    expect(button.attributes('aria-expanded')).toBe('false')
    await button.trigger('click')
    expect(button.attributes('aria-expanded')).toBe('true')
  })

  /** 验证点击模板库入口后打开模板库弹窗。 */
  it('点模板库，模板库弹窗真的开了', async () => {
    stubList()
    const wrapper = await render()
    await wrapper.get('[data-test="open-template-library"]').trigger('click')
    await flushPromises()
    expect(wrapper.getComponent(TemplateLibraryDialog).props('open')).toBe(true)
  })

  /** 验证点击侧栏新建项目按钮后打开新建项目弹窗。 */
  it('点侧栏的新建项目，新建项目弹窗真的开了', async () => {
    stubList()
    const wrapper = await render()
    await wrapper.get('[data-test="sidebar-create-project"]').trigger('click')
    await flushPromises()
    expect(wrapper.getComponent(NewProjectDialog).props('open')).toBe(true)
  })

  /** 验证仅有查看权限时隐藏新建大屏与导入入口。 */
  it('只有读权限时建屏与导入的入口都不画', async () => {
    signIn([PERMISSION_CODES.dashboardView])
    stubList()
    const wrapper = await render()
    expect(wrapper.find('[data-test="open-new-dashboard"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="open-import"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="open-template-library"]').exists()).toBe(
      true,
    )
  })
})

/** 项目行内重命名契约。 */
describe('项目重命名', () => {
  /** 验证提交重命名后更新项目并刷新项目列表。 */
  it('提交后写库并重拉项目列表', async () => {
    stubList()
    const update = vi
      .spyOn(dashboardApi, 'updateProject')
      .mockResolvedValue(project({ name: '新厂区' }))
    const wrapper = await render()

    await projectRows(wrapper)[0]
      ?.get('[data-test="project-rename"]')
      .trigger('click')
    const field = wrapper.get('[data-test="inline-rename"]')
    await field.setValue('新厂区')
    await field.trigger('keydown', { key: 'Enter' })
    await flushPromises()

    expect(update).toHaveBeenCalledWith('p-1', { name: '新厂区' })
    expect(toastSuccess).toHaveBeenCalledWith('项目已重命名')
    expect(dashboardApi.listProjects).toHaveBeenCalledTimes(2)
  })

  /** 验证重命名失败时向用户给出错误提示。 */
  it('写库失败时报错，不静默吞掉', async () => {
    stubList()
    vi.spyOn(dashboardApi, 'updateProject').mockRejectedValue(
      new Error('没权限'),
    )
    const wrapper = await render()
    await projectRows(wrapper)[0]
      ?.get('[data-test="project-rename"]')
      .trigger('click')
    const field = wrapper.get('[data-test="inline-rename"]')
    await field.setValue('新厂区')
    await field.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(toastError).toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()
  })
})

/** 工作台弹窗回传事件处理契约。 */
describe('弹窗回来的三条信号', () => {
  /** 验证大屏变更事件同时刷新大屏与项目列表。 */
  it('改了大屏连项目一起重拉——侧栏的大屏计数要跟着变', async () => {
    stubList()
    const wrapper = await render()
    await wrapper.get('[data-test="sidebar-create-project"]').trigger('click')
    await flushPromises()
    wrapper.getComponent(WorkbenchDialogs).vm.$emit('changed', 'dashboards')
    await flushPromises()
    expect(dashboardApi.listDashboards).toHaveBeenCalledTimes(2)
    expect(dashboardApi.listProjects).toHaveBeenCalledTimes(2)
  })

  /** 验证大屏变更后项目刷新失败时保持错误态。 */
  it('改了大屏后项目重拉失败要停在错误态，不能被大屏的成功盖掉', async () => {
    stubList()
    const wrapper = await render()
    await wrapper.get('[data-test="sidebar-create-project"]').trigger('click')
    await flushPromises()
    vi.mocked(dashboardApi.listProjects).mockRejectedValue(
      new Error('后端挂了'),
    )
    wrapper.getComponent(WorkbenchDialogs).vm.$emit('changed', 'dashboards')
    await flushPromises()
    expect(wrapper.text()).toContain('加载失败')
    expect(dashboardApi.listDashboards).toHaveBeenCalledTimes(1)
  })

  /** 验证项目变更事件同时刷新项目与大屏列表。 */
  it('改了项目连大屏一起重拉——删掉当前项目后网格不能还留着它的屏', async () => {
    stubList()
    const wrapper = await render()
    await wrapper.get('[data-test="sidebar-create-project"]').trigger('click')
    await flushPromises()
    wrapper.getComponent(WorkbenchDialogs).vm.$emit('changed', 'projects')
    await flushPromises()
    expect(dashboardApi.listProjects).toHaveBeenCalledTimes(2)
    expect(dashboardApi.listDashboards).toHaveBeenCalledTimes(2)
  })

  /** 验证选中项目事件切换当前项目并加载其大屏。 */
  it('select-project 切到新项目并拉它的大屏', async () => {
    stubList()
    const wrapper = await render()
    await wrapper.get('[data-test="sidebar-create-project"]').trigger('click')
    await flushPromises()
    wrapper.getComponent(WorkbenchDialogs).vm.$emit('select-project', 'p-2')
    await flushPromises()
    expect(dashboardApi.listDashboards).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: 'p-2' }),
    )
  })

  /** 验证关闭事件关闭当前打开的弹窗。 */
  it('close 把开着的弹窗关掉', async () => {
    stubList()
    const wrapper = await render()
    const button = wrapper.get('[data-test="open-template-library"]')
    await button.trigger('click')
    expect(button.attributes('aria-expanded')).toBe('true')

    await flushPromises()
    wrapper.getComponent(WorkbenchDialogs).vm.$emit('close')
    await flushPromises()
    expect(button.attributes('aria-expanded')).toBe('false')
  })
})

/** 大屏卡片操作联动契约。 */
describe('卡片动作接线', () => {
  /**
   * 打开卡片更多操作菜单并点击指定菜单项。
   * @param wrapper 组件挂载封装
   * @param label 目标菜单项文案
   */
  async function pickMenu(wrapper: VueWrapper, label: string): Promise<void> {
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

  /** 验证点击预览跳转到对应大屏运行页。 */
  it('预览跳到大屏运行页', async () => {
    stubList()
    const wrapper = await render()
    await wrapper.get('[data-test="card-preview"]').trigger('click')
    expect(push).toHaveBeenCalledWith({
      name: 'dashboard-view',
      params: { dashboardId: 'd-1' },
    })
  })

  /** 验证点击编辑跳转到对应大屏编辑器。 */
  it('编辑跳到编辑器', async () => {
    stubList()
    const wrapper = await render()
    await wrapper.get('[data-test="card-edit"]').trigger('click')
    expect(push).toHaveBeenCalledWith({
      name: 'dashboard-editor',
      params: { dashboardId: 'd-1' },
    })
  })

  /** 验证确认创建副本后调用复制接口并刷新大屏与项目列表。 */
  it('创建副本调复制端点并重拉列表', async () => {
    stubList()
    const duplicate = vi
      .spyOn(transferApi, 'duplicateDashboard')
      .mockResolvedValue({ name: '产线总览 副本' } as never)
    const wrapper = await render()
    await pickMenu(wrapper, '创建副本')
    expect(duplicate).not.toHaveBeenCalled()
    wrapper.getComponent(PointBindingChoiceDialog).vm.$emit('submit', true)
    await flushPromises()
    expect(duplicate).toHaveBeenCalledWith('d-1', {
      includePointBindings: true,
    })
    expect(dashboardApi.listDashboards).toHaveBeenCalledTimes(2)
    expect(dashboardApi.listProjects).toHaveBeenCalledTimes(2)
  })

  /** 验证取消复制或导出选项弹窗时不发送写请求或导出请求。 */
  it.each(['创建副本', '导出 JSON'])('取消%s不发送请求', async (label) => {
    stubList()
    const duplicate = vi.spyOn(transferApi, 'duplicateDashboard')
    const exportOne = vi.spyOn(transferApi, 'exportDashboard')
    const wrapper = await render()
    await pickMenu(wrapper, label)
    wrapper
      .getComponent(PointBindingChoiceDialog)
      .vm.$emit('update:open', false)
    await flushPromises()
    expect(duplicate).not.toHaveBeenCalled()
    expect(exportOne).not.toHaveBeenCalled()
    expect(wrapper.getComponent(PointBindingChoiceDialog).props('open')).toBe(
      false,
    )
  })

  /** 验证确认删除大屏后调用删除接口并刷新项目列表。 */
  it('删除先二次确认再落库', async () => {
    stubList()
    const remove = vi
      .spyOn(dashboardApi, 'deleteDashboard')
      .mockResolvedValue(undefined)
    const wrapper = await render()
    await pickMenu(wrapper, '删除')
    expect(confirmSpy).toHaveBeenCalled()
    expect(remove).toHaveBeenCalledWith('d-1')
    await flushPromises()
    expect(dashboardApi.listProjects).toHaveBeenCalledTimes(2)
  })

  /** 验证取消删除确认时不调用删除接口。 */
  it('确认框点了取消就不删', async () => {
    stubList()
    confirmSpy.mockResolvedValue(false)
    const remove = vi
      .spyOn(dashboardApi, 'deleteDashboard')
      .mockResolvedValue(undefined)
    const wrapper = await render()
    await pickMenu(wrapper, '删除')
    expect(remove).not.toHaveBeenCalled()
  })

  /** 验证卡片行内重命名提交后调用更新接口并提示成功。 */
  it('卡片重命名写库', async () => {
    stubList()
    const update = vi
      .spyOn(dashboardApi, 'updateDashboard')
      .mockResolvedValue({ name: '新屏名' } as never)
    const wrapper = await render()
    await pickMenu(wrapper, '重命名')
    const field = wrapper.get('[data-test="inline-rename"]')
    await field.setValue('新屏名')
    await field.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(update).toHaveBeenCalledWith('d-1', { name: '新屏名' })
    expect(toastSuccess).toHaveBeenCalledWith('大屏已重命名')
  })

  /** 验证卡片行内重命名失败时提示错误且不弹出成功提示。 */
  it('卡片重命名失败时报错且不提示成功', async () => {
    stubList()
    vi.spyOn(dashboardApi, 'updateDashboard').mockRejectedValue(
      new Error('重命名失败'),
    )
    const wrapper = await render()
    await pickMenu(wrapper, '重命名')
    const field = wrapper.get('[data-test="inline-rename"]')
    await field.setValue('新屏名')
    await field.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(toastError).toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()
  })

  /** 验证导出 JSON 文件采用约定的下划线字段格式。 */
  it('导出存盘的是线形 snake_case，不是内存里的 camelCase', async () => {
    stubList()
    vi.spyOn(transferApi, 'exportDashboard').mockResolvedValue({
      schemaVersion: 1,
      name: '产线总览',
      description: null,
      designWidth: 1920,
      designHeight: 1080,
      themeJson: {},
      chromeJson: {},
      nodes: [],
    })
    const wrapper = await render()
    await pickMenu(wrapper, '导出 JSON')
    wrapper.getComponent(PointBindingChoiceDialog).vm.$emit('submit', false)
    await flushPromises()

    const [data] = downloadJson.mock.calls[0] ?? []
    expect(data).toMatchObject({
      schema_version: 1,
      design_width: 1920,
      design_height: 1080,
    })
    expect(data).not.toHaveProperty('designWidth')
  })

  /** 验证导出失败时弹出错误提示。 */
  it('导出失败时报错而不是静默无事发生', async () => {
    stubList()
    vi.spyOn(transferApi, 'exportDashboard').mockRejectedValue(
      new Error('导出炸了'),
    )
    const wrapper = await render()
    await pickMenu(wrapper, '导出 JSON')
    wrapper.getComponent(PointBindingChoiceDialog).vm.$emit('submit', false)
    await flushPromises()
    expect(toastError).toHaveBeenCalled()
  })
})

/** 验证跨页搜索、清除条件与翻页至末页的完整流程。 */
it('跨页搜索并清除条件后可走到末页', async () => {
  stubList([project({ dashboardCount: 61 })])
  const list = vi.mocked(dashboardApi.listDashboards)
  list.mockResolvedValueOnce(pageOf([dashboard()], 61))
  const wrapper = await render()
  const match = dashboard({ id: 'd61', name: '锅炉房总览' })
  list.mockResolvedValueOnce(pageOf([match]))
  const search = wrapper.get('[data-test="dashboard-search"]')
  await search.setValue('锅炉房')
  await search.trigger('keydown', { key: 'Enter' })
  await flushPromises()
  expect(list).toHaveBeenLastCalledWith(
    expect.objectContaining({ q: '锅炉房', page: 1, projectId: 'p-1' }),
  )
  expect(wrapper.text()).toContain('锅炉房总览')
  list.mockResolvedValueOnce(pageOf([dashboard()], 61))
  await wrapper.get('[data-test="clear-search"]').trigger('click')
  await flushPromises()
  list.mockResolvedValueOnce({ ...pageOf([match], 61), page: 2 })
  await wrapper
    .findAll('[aria-label="大屏分页"] button')
    .find((one) => one.text() === '下一页')
    ?.trigger('click')
  await flushPromises()
  expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }))
  expect(wrapper.text()).toContain('锅炉房总览')
  wrapper.unmount()
})

/** 验证搜索途中切换项目时取消旧请求并忽略过期响应。 */
it('搜索尚未返回时切换项目，取消旧请求并拒绝迟到的结果', async () => {
  stubList()
  const list = vi.mocked(dashboardApi.listDashboards)
  list.mockResolvedValueOnce(pageOf([dashboard()], 121))
  const wrapper = await render()
  let finish: ((result: Page<DashboardSummary>) => void) | undefined
  list.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const search = wrapper.get('[data-test="dashboard-search"]')
  await search.setValue('锅炉')
  await search.trigger('keydown', { key: 'Enter' })
  const query = list.mock.calls.at(-1)?.[0]
  expect(query?.q).toBe('锅炉')
  list.mockResolvedValueOnce(
    pageOf([
      dashboard({ id: 'fresh', name: '二号项目大屏', projectId: 'p-2' }),
    ]),
  )
  await projectRows(wrapper)[1]?.trigger('click')
  await flushPromises()
  expect(query?.signal?.aborted).toBe(true)
  finish?.(pageOf([dashboard({ name: '锅炉旧大屏' })]))
  await flushPromises()
  expect(wrapper.text()).toContain('二号项目大屏')
  expect(wrapper.text()).not.toContain('锅炉旧大屏')
  wrapper.unmount()
})

/** 验证项目列表请求失败时保持错误态而非空列表。 */
it('项目请求失败时不把未知数量渲染为空列表或零个大屏', async () => {
  vi.spyOn(dashboardApi, 'listProjects').mockRejectedValue(new Error('离线'))
  const wrapper = await render()
  expect(wrapper.text()).toContain('加载失败')
  expect(wrapper.text()).not.toContain('暂无项目')
  expect(wrapper.text()).not.toContain('0 个大屏')
  wrapper.unmount()
})

/** 验证清除搜索筛选后复用已加载的同版本缩略图。 */
it('清除筛选后复用同版本缩略图', async () => {
  vi.stubGlobal('IntersectionObserver', undefined)
  try {
    stubList()
    vi.mocked(getDashboardThumbnail).mockReset().mockResolvedValue({
      dashboardId: 'd1',
      data: 'data:image/png;base64,AAAA',
      updatedAt: '',
    })
    const wrapper = await render()
    const search = wrapper.get('[data-test="dashboard-search"]')
    await search.setValue('不存在')
    await search.setValue('')
    await flushPromises()
    expect(getDashboardThumbnail).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  } finally {
    vi.unstubAllGlobals()
  }
})

/** 验证预览跳转未完成期间卡片展示打开中反馈。 */
it('预览路由尚未完成时卡片立即反馈', async () => {
  stubList()
  /** 结束挂起的路由跳转。 */
  let finish = () => {}
  push.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve
    }),
  )
  const wrapper = await render()
  await wrapper.get('[data-test="card-preview"]').trigger('click')
  expect(wrapper.text()).toContain('正在打开大屏')
  finish()
  await flushPromises()
  expect(wrapper.text()).not.toContain('正在打开大屏')
  wrapper.unmount()
})
