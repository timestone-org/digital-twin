/**
 * @fileoverview 验证工作台弹窗聚合组件完整挂载全部子弹窗，并按打开名称互斥显示目标弹窗。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { PERMISSION_CODES } from '@dt/contracts'

import * as dashboardApi from '@/api/dashboard'
import * as shareApi from '@/api/dashboardShare'
import { listDashboardTemplates } from '@/api/dashboardTemplates'
import { listProjectThemes } from '@/api/projectThemes'
import type { DashboardSummary, ProjectSummary } from '@/api/dashboardWire'
import { WORKBENCH_DIALOGS } from '@/pages/Home/scripts/dialogs'
import type { WorkbenchDialogName } from '@/pages/Home/scripts/dialogs'
import WorkbenchDialogs from '@/pages/Home/components/WorkbenchDialogs.vue'
import ImportDashboardDialog from '@/pages/Home/components/ImportDashboardDialog.vue'
import ImportFilePicker from '@/pages/Home/components/ImportFilePicker.vue'
import NewDashboardDialog from '@/pages/Home/components/NewDashboardDialog.vue'
import NewProjectDialog from '@/pages/Home/components/NewProjectDialog.vue'
import ProjectSettingsDialog from '@/pages/Home/components/ProjectSettingsDialog.vue'
import SaveAsTemplateDialog from '@/pages/Home/components/SaveAsTemplateDialog.vue'
import ShareDashboardDialog from '@/pages/Home/components/ShareDashboardDialog.vue'
import TemplateLibraryDialog from '@/pages/Home/components/TemplateLibraryDialog.vue'
import UnresolvedBindingsDialog from '@/pages/Home/components/UnresolvedBindingsDialog.vue'
import ValidateBindingsDialog from '@/pages/Home/components/ValidateBindingsDialog.vue'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useRoute: () => ({ path: '/', query: {} }),
}))

vi.mock('@/api/projectThemes', () => ({
  listProjectThemes: vi.fn(),
  createProjectTheme: vi.fn(),
  updateProjectTheme: vi.fn(),
  deleteProjectTheme: vi.fn(),
}))

vi.mock('@/api/dashboardTemplates', () => ({
  listDashboardTemplates: vi.fn(),
  getDashboardTemplate: vi.fn(),
  createDashboardTemplate: vi.fn(),
  deleteDashboardTemplate: vi.fn(),
  instantiateDashboardTemplate: vi.fn(),
}))

const validateDashboard = vi.fn()

/** 重置弹窗依赖接口的默认空响应。 */
function stubApis(): void {
  vi.mocked(listProjectThemes).mockResolvedValue([])
  vi.mocked(listDashboardTemplates).mockResolvedValue({
    items: [],
    page: 1,
    size: 20,
    total: 0,
  })
}

// 弹窗名称与对应组件的映射
const MOUNTED_BY_NAME = [
  ['new-project', NewProjectDialog],
  ['new-dashboard', NewDashboardDialog],
  ['project-settings', ProjectSettingsDialog],
  ['save-as-template', SaveAsTemplateDialog],
  ['template-library', TemplateLibraryDialog],
  ['share', ShareDashboardDialog],
  ['validate', ValidateBindingsDialog],
  ['import', ImportFilePicker],
] as const

// 全部需要挂载的弹窗组件
const ALL_MOUNTED = [
  ...MOUNTED_BY_NAME.map(([, component]) => component),
  ImportDashboardDialog,
  UnresolvedBindingsDialog,
]

// 示例项目摘要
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

// 示例大屏摘要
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
  nodeCount: 3,
  createdAt: '2026-08-01T00:00:00Z',
  updatedAt: '2026-08-01T00:00:00Z',
}

/** 设置具备完整大屏权限的登录状态。 */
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
 * 按指定弹窗名称挂载聚合组件。
 * @param openName 当前打开的弹窗名称
 */
function render(openName: WorkbenchDialogName | null): VueWrapper {
  return mount(WorkbenchDialogs, {
    props: {
      openName,
      target: DASHBOARD,
      projects: [PROJECT],
      selectedProjectId: PROJECT.id,
      dashboards: [DASHBOARD],
    },
    global: { stubs: { Teleport: true } },
  })
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  validateDashboard.mockReset().mockResolvedValue({
    dashboardId: 'd-1',
    isValid: true,
    issues: [],
  })
  vi.spyOn(dashboardApi, 'listDashboards').mockResolvedValue({
    items: [DASHBOARD],
    total: 1,
    page: 1,
    size: 200,
  })
  vi.spyOn(dashboardApi, 'validateDashboard').mockImplementation(
    validateDashboard,
  )
  vi.spyOn(shareApi, 'getDashboardPublication').mockResolvedValue({
    dashboardId: DASHBOARD.id,
    isPublic: false,
    publicToken: null,
    unpublishedTargets: [],
  })
  stubApis()
  signIn()
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 子弹窗挂载完整性契约。 */
describe('九个弹窗都挂在树上', () => {
  /** 验证全部预期弹窗组件均已挂载。 */
  it('一个都不许少——少一个的表现只是按钮点了没反应', () => {
    const wrapper = render(null)
    for (const component of ALL_MOUNTED) {
      expect(wrapper.findComponent(component).exists()).toBe(true)
    }
  })

  /** 验证已登记弹窗名称均有对应挂载项。 */
  it('`dialogs.ts` 里登记的名字都有人认', () => {
    const covered = MOUNTED_BY_NAME.map(([name]) => name)
    const missing = WORKBENCH_DIALOGS.filter(
      (name) =>
        name !== 'unresolved-bindings' &&
        !covered.some((item) => item === name),
    )
    expect(missing).toEqual([])
  })
})

/** 弹窗名称互斥展开契约。 */
describe('openName 决定开哪一个', () => {
  for (const [name, opened] of MOUNTED_BY_NAME) {
    /** 验证指定名称仅打开对应弹窗。 */
    it(`${name} 只开它自己`, async () => {
      const wrapper = render(name)
      await flushPromises()

      expect(wrapper.getComponent(opened).props('open')).toBe(true)
      for (const [other, component] of MOUNTED_BY_NAME) {
        if (other === name) continue
        expect(
          wrapper.getComponent(component).props('open'),
          `${name} 打开时 ${other} 不该跟着开`,
        ).toBe(false)
      }
    })
  }

  /** 验证未指定打开名称时所有弹窗均关闭。 */
  it('都关着时一个都不开', async () => {
    const wrapper = render(null)
    await flushPromises()
    for (const [, component] of MOUNTED_BY_NAME) {
      expect(wrapper.getComponent(component).props('open')).toBe(false)
    }
  })
})

/** 导入两步交互契约。 */
describe('导入分两步', () => {
  /** 验证尚未读取文件时先展示文件选择步骤。 */
  it('还没读到包时开的是选文件那一步，不是确认框', async () => {
    const wrapper = render('import')
    await flushPromises()

    expect(wrapper.getComponent(ImportFilePicker).props('open')).toBe(true)
    expect(wrapper.getComponent(ImportDashboardDialog).props('open')).toBe(
      false,
    )
  })
})

/** 绑定自检触发时机契约。 */
describe('自检在弹窗打开的那一刻就发请求', () => {
  /** 验证打开自检弹窗时立即对目标大屏发起校验。 */
  it('开 validate 时按目标屏发，而不是等用户再点一下', async () => {
    const wrapper = render('validate')
    await flushPromises()

    expect(validateDashboard).toHaveBeenCalledWith('d-1')
    expect(
      wrapper.getComponent(ValidateBindingsDialog).props('result'),
    ).toEqual({ dashboardId: 'd-1', isValid: true, issues: [] })
  })

  /** 验证打开其他弹窗时不触发绑定自检请求。 */
  it('没开 validate 就不发', async () => {
    render('share')
    await flushPromises()
    expect(validateDashboard).not.toHaveBeenCalled()
  })
})

/** 验证更换文件或关闭弹窗后过期解析结果不覆盖当前状态。 */
it('换文件后迟到的解析不能覆盖新包，关闭后的迟到文件不影响再开', async () => {
  const wrapper = render('import')
  /**
   * 生成大屏导出 JSON 文本。
   * @param name 大屏名称
   */
  const wire = (name: string) =>
    JSON.stringify({
      schema_version: 1,
      name,
      description: null,
      design_width: 1920,
      design_height: 1080,
      theme_json: {},
      chrome_json: {},
      nodes: [],
    })
  const picker = wrapper.getComponent(ImportFilePicker)
  const confirm = wrapper.getComponent(ImportDashboardDialog)
  /**
   * 释放挂起的文件解析结果。
   * @param name 大屏名称
   */
  let release = (name: string) => {
    void name
  }
  const old = new File([], 'old.json')
  Object.defineProperty(old, 'text', {
    value: () =>
      new Promise<string>((resolve) => {
        release = (name) => resolve(wire(name))
      }),
  })
  picker.vm.$emit('pick', old)
  const fresh = new File([], 'fresh.json')
  Object.defineProperty(fresh, 'text', {
    value: () => Promise.resolve(wire('新文件')),
  })
  picker.vm.$emit('pick', fresh)
  await flushPromises()
  release('旧文件')
  await flushPromises()
  expect(confirm.props('payload')?.name).toBe('新文件')
  confirm.vm.$emit('choose-file')
  await flushPromises()
  expect(picker.props('open')).toBe(true)
  picker.vm.$emit('pick', old)
  await wrapper.setProps({ openName: null })
  release('已取消')
  await wrapper.setProps({ openName: 'import' })
  await flushPromises()
  expect(confirm.props('payload')).toBeNull()
})
