/**
 * @fileoverview 验证工作台聚合弹窗按打开名称切换弹窗、提交后发出事件及处理弹窗接力流程。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref, type Ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import type { RouteLocationNormalizedLoaded } from 'vue-router'
import { PERMISSION_CODES } from '@dt/contracts'
import { useConfirm } from '@dt/ui'
import type {
  DashboardExportPayload,
  DashboardImportResult,
  DashboardPayload,
  DashboardTemplateSummary,
  Page,
} from '@dt/contracts'

import * as dashboardApi from '@/api/dashboard'
import * as templatesApi from '@/api/dashboardTemplates'
import type { DashboardSummary, ProjectSummary } from '@/api/dashboardWire'
import * as transferApi from '@/api/dashboardTransfer'
import * as themesApi from '@/api/projectThemes'
import {
  WORKSPACE_KEY,
  type Workspace,
  type WorkspaceTab,
} from '@/features/workspace/context'
import ImportDashboardDialog from '@/pages/Home/components/ImportDashboardDialog.vue'
import ImportFilePicker from '@/pages/Home/components/ImportFilePicker.vue'
import NewDashboardDialog from '@/pages/Home/components/NewDashboardDialog.vue'
import WorkbenchDialogs from '@/pages/Home/components/WorkbenchDialogs.vue'
import type { WorkbenchDialogName } from '@/pages/Home/scripts/dialogs'
import { useAuthStore } from '@/stores/auth'

const push = vi.fn()
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))

// 示例项目摘要
const PROJECT: ProjectSummary = {
  id: 'p1',
  name: 'A 园区',
  description: null,
  themeJson: {},
  brandJson: {},
  dashboardCount: 1,
  createdAt: '2026-08-01T00:00:00Z',
  updatedAt: '2026-08-01T00:00:00Z',
}

// 示例大屏摘要
const DASHBOARD: DashboardSummary = {
  id: 'd1',
  projectId: 'p1',
  name: '总览',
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

// 示例模板摘要
const TEMPLATE: DashboardTemplateSummary = {
  id: 't1',
  name: '光伏模板',
  description: null,
  category: null,
  thumbnail: null,
  sourceProjectId: null,
  createdAt: '2026-08-01T00:00:00Z',
  updatedAt: '2026-08-01T00:00:00Z',
}

/**
 * 构造大屏详情载荷。
 * @param name 大屏名称
 */
function payload(name: string): DashboardPayload {
  return {
    id: 'd9',
    projectId: 'p1',
    name,
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    themeJson: {},
    chromeJson: {},
    rowVersion: 1,
    schemaVersion: 1,
    isPublic: false,
    createdAt: '2026-08-01T00:00:00Z',
    updatedAt: '2026-08-01T00:00:00Z',
    nodes: [],
  }
}

/**
 * 构造包含未解析绑定的导入结果。
 * @param name 大屏名称
 */
function withDangling(name: string): DashboardImportResult {
  return {
    ...payload(name),
    unresolvedBindings: [
      {
        nodeKey: 's1:PV.P',
        fieldKey: 'value',
        sourceKind: 'opcua',
        reason: '点位不存在',
      },
    ],
  }
}

/** 构造单条模板的分页响应。 */
function templatePage(): Page<DashboardTemplateSummary> {
  return { items: [TEMPLATE], total: 1, page: 1, size: 100 }
}

// 空大屏导出载荷
const EMPTY_PACKAGE: DashboardExportPayload = {
  schemaVersion: 1,
  name: '光伏总览',
  description: null,
  designWidth: 1920,
  designHeight: 1080,
  themeJson: {},
  chromeJson: {},
  nodes: [],
}

/** 构造导出格式的大屏 JSON 文件。 */
function exportFile(): File {
  const wire = {
    schema_version: 1,
    name: '光伏总览',
    description: null,
    design_width: 1920,
    design_height: 1080,
    theme_json: {},
    chrome_json: {},
    nodes: [],
  }
  return new File([JSON.stringify(wire)], 'x.json')
}

/**
 * 挂载工作台弹窗聚合组件。
 * @param openName 当前打开的弹窗名称
 * @param overrides 可选的属性与注入覆盖配置
 */
function mountDialogs(
  openName: WorkbenchDialogName | null,
  overrides: {
    projects?: readonly ProjectSummary[]
    selectedProjectId?: string | null
    dashboards?: readonly DashboardSummary[]
    workspace?: Workspace
  } = {},
) {
  return mount(WorkbenchDialogs, {
    props: {
      openName,
      target: DASHBOARD,
      projects: overrides.projects ?? [PROJECT],
      selectedProjectId:
        overrides.selectedProjectId === undefined
          ? 'p1'
          : overrides.selectedProjectId,
      dashboards: overrides.dashboards ?? [DASHBOARD],
    },
    global: {
      stubs: { Teleport: true },
      ...(overrides.workspace === undefined
        ? {}
        : { provide: { [WORKSPACE_KEY]: overrides.workspace } }),
    },
  })
}

/**
 * 构造用于验证页签驱逐行为的测试工作区实例。
 * @param initial 初始已打开的页签列表
 */
function createFakeWorkspace(initial: WorkspaceTab[]): {
  workspace: Workspace
  tabs: Ref<readonly WorkspaceTab[]>
  evict: ReturnType<
    typeof vi.fn<(matches: (tab: WorkspaceTab) => boolean) => void>
  >
} {
  const tabs = ref<readonly WorkspaceTab[]>(initial)
  const evict = vi.fn((matches: (tab: WorkspaceTab) => boolean) => {
    tabs.value = tabs.value.filter((tab) => !matches(tab))
  })
  const workspace: Workspace = {
    tabs,
    activeKey: ref('/'),
    closing: ref(false),
    confirmingLogout: ref(false),
    canRetain: () => true,
    isClosing: () => false,
    close: () => Promise.resolve(undefined),
    closeOthers: () => Promise.resolve(undefined),
    evict,
    confirmLogout: () => Promise.resolve(true),
    update: () => undefined,
    registerGuard: () => () => undefined,
    recordDashboard: () => undefined,
  }
  return { workspace, tabs, evict }
}

/**
 * 构造测试用工作区页签对象。
 * @param key 页签唯一标识
 * @param params 路由参数键值对
 */
function makeTab(key: string, params: Record<string, string>): WorkspaceTab {
  const route = {
    path: key,
    fullPath: key,
    params,
  } as RouteLocationNormalizedLoaded
  return {
    key,
    route,
    title: key,
    cached: true,
    dirty: false,
    generation: 1,
  }
}

/**
 * 设置当前登录用户及权限集合。
 * @param codes 授权权限码列表
 */
function signIn(codes: readonly string[]): void {
  const auth = useAuthStore()
  auth.user = {
    username: 'u',
    role: { name: 'r' },
    role_permissions: codes,
    direct_permissions: [],
    permissions: codes,
  } as never
  auth.accessToken = 'token'
}

/**
 * 按文本内容查找并点击按钮。
 * @param wrapper 组件挂载封装
 * @param label 目标按钮文案片段
 */
async function clickText(
  wrapper: ReturnType<typeof mountDialogs>,
  label: string,
): Promise<void> {
  const hit = wrapper
    .findAll('button')
    .find((button) => button.text().includes(label))
  expect(hit, `没有文案含「${label}」的按钮`).toBeDefined()
  await hit?.trigger('click')
}

beforeEach(() => {
  setActivePinia(createPinia())
  push.mockReset()
  signIn([
    PERMISSION_CODES.dashboardView,
    PERMISSION_CODES.dashboardEdit,
    PERMISSION_CODES.dashboardManage,
  ])
  vi.spyOn(themesApi, 'listProjectThemes').mockResolvedValue([])
  vi.spyOn(templatesApi, 'getDashboardTemplate').mockResolvedValue({
    ...TEMPLATE,
    payload: EMPTY_PACKAGE,
  })
  vi.spyOn(templatesApi, 'listDashboardTemplates').mockResolvedValue(
    templatePage(),
  )
  vi.spyOn(dashboardApi, 'listDashboards').mockResolvedValue({
    items: [DASHBOARD],
    total: 1,
    page: 1,
    size: 200,
  })
  vi.spyOn(dashboardApi, 'validateDashboard').mockResolvedValue({
    dashboardId: 'd1',
    isValid: true,
    issues: [],
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 新建项目流程契约。 */
describe('新建项目', () => {
  /** 验证创建成功后依次通知刷新、选中新项目并关闭弹窗。 */
  it('建成后依次发 changed / select-project / close', async () => {
    vi.spyOn(dashboardApi, 'createProject').mockResolvedValue({
      ...PROJECT,
      id: 'p9',
      name: '新项目',
    })
    const wrapper = mountDialogs('new-project')
    await wrapper.find('input').setValue('新项目')

    await clickText(wrapper, '创建项目')
    await flushPromises()

    expect(wrapper.emitted('changed')).toEqual([['projects']])
    expect(wrapper.emitted('select-project')).toEqual([['p9']])
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  /** 验证创建失败时不通知刷新且保持弹窗打开。 */
  it('建失败时既不通知重拉也不关弹窗', async () => {
    vi.spyOn(dashboardApi, 'createProject').mockRejectedValue(new Error('炸了'))
    const wrapper = mountDialogs('new-project')
    await wrapper.find('input').setValue('新项目')

    await clickText(wrapper, '创建项目')
    await flushPromises()

    expect(wrapper.emitted('changed')).toBeUndefined()
    expect(wrapper.emitted('close')).toBeUndefined()
  })
})

/** 模板库跳转至新建大屏流程契约。 */
describe('模板库到新建大屏的接力', () => {
  /** 验证选择模板后关闭模板库并进入预选该模板的新建大屏弹窗。 */
  it('点一张模板会关掉模板库并把新建大屏顶上来，且预选了这张模板', async () => {
    const wrapper = mountDialogs('template-library')
    await flushPromises()

    await clickText(wrapper, '光伏模板')
    await flushPromises()

    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(wrapper.text()).toContain('新建大屏')
    expect(wrapper.text()).toContain('使用所选模板的布局和设计尺寸')
  })

  /** 验证缺少编辑权限时不进入新建大屏弹窗。 */
  it('没有建屏权限时只提示，不把新建大屏顶上来', async () => {
    signIn([PERMISSION_CODES.dashboardView])
    const wrapper = mountDialogs('template-library')
    await flushPromises()

    await clickText(wrapper, '光伏模板')
    await flushPromises()

    expect(wrapper.text()).not.toContain('使用所选模板的布局和设计尺寸')
    expect(wrapper.emitted('close')).toBeUndefined()
  })
})

/** 建屏与未解析绑定提示衔接契约。 */
describe('建屏与未解析绑定的接力', () => {
  /** 验证创建结果含未解析绑定时提示对应数量。 */
  it('建出来的屏有绑定没接上时，接着弹未解析绑定', async () => {
    vi.spyOn(templatesApi, 'instantiateDashboardTemplate').mockResolvedValue(
      withDangling('模板屏'),
    )
    const wrapper = mountDialogs('template-library')
    await flushPromises()
    await clickText(wrapper, '光伏模板')
    await flushPromises()

    await clickText(wrapper, '创建大屏')
    await flushPromises()

    expect(wrapper.emitted('changed')).toEqual([['dashboards']])
    expect(wrapper.text()).toContain('有 1 条绑定')
  })

  /** 验证点击预览跳转到新创建的大屏视图。 */
  it('去预览跳到新建出来的那张屏', async () => {
    vi.spyOn(templatesApi, 'instantiateDashboardTemplate').mockResolvedValue(
      withDangling('模板屏'),
    )
    const wrapper = mountDialogs('template-library')
    await flushPromises()
    await clickText(wrapper, '光伏模板')
    await flushPromises()
    await clickText(wrapper, '创建大屏')
    await flushPromises()

    await clickText(wrapper, '预览大屏')

    expect(push).toHaveBeenCalledWith({
      name: 'dashboard-view',
      params: { dashboardId: 'd9' },
    })
  })

  /** 验证无未解析绑定时不弹出提示弹窗。 */
  it('全部接上时不弹未解析绑定', async () => {
    vi.spyOn(dashboardApi, 'createDashboard').mockResolvedValue(payload('空屏'))
    const wrapper = mountDialogs('new-dashboard')
    await wrapper.findAll('input')[0]?.setValue('空屏')

    await clickText(wrapper, '创建大屏')
    await flushPromises()

    expect(wrapper.text()).not.toContain('有 1 条绑定')
  })
})

/** 跨项目复制来源加载契约。 */
describe('复制来源跨项目', () => {
  /** 验证打开新建大屏时可获取其他项目的复制来源。 */
  it('开新建大屏时拉一次全量，别的项目的屏也能当复制来源', async () => {
    const other: DashboardSummary = {
      ...DASHBOARD,
      id: 'd2',
      projectId: 'p2',
      name: 'B 园区的屏',
    }
    vi.spyOn(dashboardApi, 'listDashboards').mockResolvedValue({
      items: [DASHBOARD, other],
      total: 2,
      page: 1,
      size: 200,
    })
    const wrapper = mountDialogs('new-dashboard')
    await flushPromises()

    expect(dashboardApi.listDashboards).toHaveBeenCalledWith({ size: 200 })
    expect(
      wrapper.getComponent(NewDashboardDialog).props('dashboardsByProject'),
    ).toMatchObject({ p1: [DASHBOARD], p2: [other] })
  })

  /** 验证拉取复制来源失败时回退使用当前已有列表。 */
  it('拉不到时退回页面已有的那份，而不是给个空列表', async () => {
    vi.spyOn(dashboardApi, 'listDashboards').mockRejectedValue(
      new Error('炸了'),
    )
    const wrapper = mountDialogs('new-dashboard')
    await flushPromises()

    expect(
      wrapper.getComponent(NewDashboardDialog).props('dashboardsByProject'),
    ).toMatchObject({ p1: [DASHBOARD] })
  })
})

/** 项目自定义主题按需加载契约。 */
describe('自定义主题在开设置时才拉', () => {
  /** 验证仅在打开项目设置弹窗时请求主题列表。 */
  it('开项目设置才拉一次，别的弹窗不拉', async () => {
    mountDialogs('project-settings')
    await flushPromises()
    expect(themesApi.listProjectThemes).toHaveBeenCalledWith('p1')

    vi.mocked(themesApi.listProjectThemes).mockClear()
    mountDialogs('new-project')
    await flushPromises()

    expect(themesApi.listProjectThemes).not.toHaveBeenCalled()
  })
})

/** 项目设置弹窗交互契约。 */
describe('项目设置', () => {
  /** 验证保存当前项目设置后通知刷新并关闭弹窗。 */
  it('保存打的是当前选中项目，成功后通知重拉项目并关窗', async () => {
    const spy = vi
      .spyOn(dashboardApi, 'updateProject')
      .mockResolvedValue(PROJECT)
    const wrapper = mountDialogs('project-settings')
    await flushPromises()

    await clickText(wrapper, '保存设置')
    await flushPromises()

    expect(spy).toHaveBeenCalledWith('p1', {
      name: 'A 园区',
      description: '',
      themeJson: {},
      brandJson: {},
    })
    expect(wrapper.emitted('changed')).toEqual([['projects']])
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  /** 验证取消删除确认时不发起删除请求。 */
  it('删项目先问一遍，答不删就不发请求', async () => {
    const spy = vi.spyOn(dashboardApi, 'deleteProject').mockResolvedValue()
    const wrapper = mountDialogs('project-settings')
    await flushPromises()

    await clickText(wrapper, '删除项目')
    useConfirm().resolve(false)
    await flushPromises()

    expect(spy).not.toHaveBeenCalled()
  })

  /** 验证确认删除项目后调用删除接口并通知刷新。 */
  it('答应删了才删，删完通知重拉项目', async () => {
    const spy = vi.spyOn(dashboardApi, 'deleteProject').mockResolvedValue()
    const wrapper = mountDialogs('project-settings')
    await flushPromises()

    await clickText(wrapper, '删除项目')
    useConfirm().resolve(true)
    await flushPromises()

    expect(spy).toHaveBeenCalledWith('p1')
    expect(wrapper.emitted('changed')).toEqual([['projects']])
  })

  /** 验证新建项目主题后关联当前项目并重新加载主题列表。 */
  it('新建一套主题会落到当前项目下，并整组重拉一次', async () => {
    const spy = vi
      .spyOn(themesApi, 'createProjectTheme')
      .mockResolvedValue({ id: 'c1', name: '蓝', mode: 'dark', tokens: {} })
    const wrapper = mountDialogs('project-settings')
    await flushPromises()

    await clickText(wrapper, '主题')
    await clickText(wrapper, '新建主题')
    await wrapper.find('input[placeholder="主题名称"]').setValue('蓝')
    await clickText(wrapper, '创建')
    await flushPromises()

    expect(spy.mock.calls[0]?.[0]).toBe('p1')
    expect(themesApi.listProjectThemes).toHaveBeenCalledTimes(2)
  })
})

/** 模板保存与删除契约。 */
describe('模板的两个写操作', () => {
  /** 验证另存为模板提交当前大屏并关闭弹窗。 */
  it('另存为模板打的是当前这张屏，成功后关窗', async () => {
    const spy = vi
      .spyOn(templatesApi, 'createDashboardTemplate')
      .mockResolvedValue({ ...TEMPLATE, payload: EMPTY_PACKAGE })
    const wrapper = mountDialogs('save-as-template')

    await clickText(wrapper, '保存模板')
    await flushPromises()

    expect(spy).toHaveBeenCalledWith({
      sourceDashboardId: 'd1',
      name: '总览 模板',
      category: undefined,
      description: undefined,
    })
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  /** 验证确认删除模板后调用删除接口并刷新模板列表。 */
  it('删模板先问一遍，答应了才删并重拉模板库', async () => {
    const spy = vi
      .spyOn(templatesApi, 'deleteDashboardTemplate')
      .mockResolvedValue()
    const wrapper = mountDialogs('template-library')
    await flushPromises()

    await wrapper.find('[aria-label="删除模板"]').trigger('click')
    useConfirm().resolve(true)
    await flushPromises()

    expect(spy).toHaveBeenCalledWith('t1')
    expect(templatesApi.listDashboardTemplates).toHaveBeenCalledTimes(2)
  })
})

/** 大屏导入两步流程契约。 */
describe('导入的两步', () => {
  /** 验证选择导入文件后展示包含大屏名称的确认弹窗。 */
  it('选完文件才把导入确认框顶上来，并摆出包里的名字', async () => {
    const wrapper = mountDialogs('import')
    expect(wrapper.text()).toContain('选择导出的大屏 JSON 文件')

    wrapper.getComponent(ImportFilePicker).vm.$emit('pick', exportFile())
    await flushPromises()

    expect(wrapper.text()).toContain('光伏总览')
    expect(wrapper.text()).toContain('新大屏名称')
  })

  /** 验证确认导入后调用导入接口、通知刷新并关闭弹窗。 */
  it('确认后打导入端点，成功则通知重拉大屏并关窗', async () => {
    const spy = vi
      .spyOn(transferApi, 'importDashboard')
      .mockResolvedValue({ ...payload('光伏总览'), unresolvedBindings: [] })
    const wrapper = mountDialogs('import')
    wrapper.getComponent(ImportFilePicker).vm.$emit('pick', exportFile())
    await flushPromises()

    await clickText(wrapper, '导入')
    await flushPromises()

    expect(spy.mock.calls[0]?.[0]).toMatchObject({
      projectId: 'p1',
      newName: '光伏总览',
    })
    expect(wrapper.emitted('changed')).toEqual([['dashboards']])
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})

/** 弹窗关闭事件转发契约。 */
describe('关闭', () => {
  /** 验证取消操作时向上转发关闭事件。 */
  it('弹窗自己要关时把 close 转出去', async () => {
    const wrapper = mountDialogs('new-project')

    await clickText(wrapper, '取消')

    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})

/** 绑定自检异步竞态隔离契约。 */
describe('绑定自检竞态隔离', () => {
  /** 验证切换目标大屏后过期自检结果不会覆盖当前展示。 */
  it('切换大屏自检时，前一张大屏晚到的自检结果不覆盖当前大屏', async () => {
    let resolveFirst:
      ((value: dashboardApi.ValidationReport) => void) | undefined
    let resolveSecond:
      ((value: dashboardApi.ValidationReport) => void) | undefined
    vi.spyOn(dashboardApi, 'validateDashboard')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve
          }),
      )

    const wrapper = mountDialogs('validate')
    await flushPromises()

    await wrapper.setProps({ openName: null })
    await wrapper.setProps({
      openName: 'validate',
      target: { ...DASHBOARD, id: 'd2', name: '二号屏' },
    })
    await flushPromises()

    resolveFirst?.({
      dashboardId: 'd1',
      isValid: false,
      issues: [
        {
          field: 'nodes[0].bindings[0].nodeKey',
          code: 'point_missing',
          message: '旧屏失联点位',
        },
      ],
    })
    await flushPromises()
    expect(wrapper.text()).not.toContain('旧屏失联点位')

    resolveSecond?.({
      dashboardId: 'd2',
      isValid: true,
      issues: [],
    })
    await flushPromises()
    expect(wrapper.text()).toContain('二号屏')
    expect(wrapper.text()).not.toContain('旧屏失联点位')
  })
})

/** 导入目标全量加载与竞态隔离契约。 */
describe('导入目标全量加载与竞态保护', () => {
  /** 验证打开导入弹窗时跨页拉取当前项目无过滤大屏用于覆盖选择与重名校验。 */
  it('工作台被搜索或分页切片时，导入仍按全量校验重名与覆盖目标', async () => {
    const second: DashboardSummary = {
      ...DASHBOARD,
      id: 'd2',
      name: '光伏总览',
    }
    const listSpy = vi
      .spyOn(dashboardApi, 'listDashboards')
      .mockResolvedValueOnce({
        items: [DASHBOARD],
        total: 2,
        page: 1,
        size: 1,
      })
      .mockResolvedValueOnce({
        items: [second],
        total: 2,
        page: 2,
        size: 1,
      })

    const wrapper = mountDialogs('import', { dashboards: [] })
    wrapper.getComponent(ImportFilePicker).vm.$emit('pick', exportFile())
    await flushPromises()

    expect(listSpy).toHaveBeenNthCalledWith(1, {
      projectId: 'p1',
      page: 1,
      size: 200,
      signal: expect.any(AbortSignal),
    })
    expect(listSpy).toHaveBeenNthCalledWith(2, {
      projectId: 'p1',
      page: 2,
      size: 200,
      signal: expect.any(AbortSignal),
    })
    const dialog = wrapper.getComponent(ImportDashboardDialog)
    expect(dialog.props('conflict')).toBe(true)
    expect(dialog.props('targets')).toEqual([
      { id: 'd1', name: '总览' },
      { id: 'd2', name: '光伏总览' },
    ])
  })

  /** 验证切换项目时取消旧请求并忽略旧项目晚到的导入目标结果。 */
  it('切换项目时取消在途查询，旧项目晚到的结果不污染当前导入目标', async () => {
    const projectB: ProjectSummary = { ...PROJECT, id: 'p2', name: 'B 园区' }
    const bDash: DashboardSummary = {
      ...DASHBOARD,
      id: 'd-p2',
      projectId: 'p2',
      name: 'B 屏',
    }
    let firstSignal: AbortSignal | undefined
    let resolveFirst: ((page: Page<DashboardSummary>) => void) | undefined
    vi.spyOn(dashboardApi, 'listDashboards')
      .mockImplementationOnce((query) => {
        firstSignal = query?.signal
        return new Promise((resolve) => {
          resolveFirst = resolve
        })
      })
      .mockResolvedValueOnce({
        items: [bDash],
        total: 1,
        page: 1,
        size: 200,
      })

    const wrapper = mountDialogs('import', {
      projects: [PROJECT, projectB],
      selectedProjectId: 'p1',
      dashboards: [],
    })
    wrapper.getComponent(ImportFilePicker).vm.$emit('pick', exportFile())
    await flushPromises()

    await wrapper.setProps({ selectedProjectId: 'p2' })
    await flushPromises()

    expect(firstSignal?.aborted).toBe(true)
    resolveFirst?.({
      items: [{ ...DASHBOARD, id: 'd-old', name: '光伏总览' }],
      total: 1,
      page: 1,
      size: 200,
    })
    await flushPromises()

    const dialog = wrapper.getComponent(ImportDashboardDialog)
    expect(dialog.props('targets')).toEqual([{ id: 'd-p2', name: 'B 屏' }])
    expect(dialog.props('conflict')).toBe(false)
  })

  /** 验证卸载弹窗容器时中止在途导入目标请求。 */
  it('组件卸载时取消在途的导入目标查询', async () => {
    let signal: AbortSignal | undefined
    vi.spyOn(dashboardApi, 'listDashboards').mockImplementationOnce((query) => {
      signal = query?.signal
      return new Promise(() => undefined)
    })

    const wrapper = mountDialogs('import', { dashboards: [] })
    await flushPromises()

    wrapper.unmount()

    expect(signal?.aborted).toBe(true)
  })

  /** 验证全量目标拉取失败时回退使用页面已有大屏列表。 */
  it('拉取导入目标失败时退回工作台当前已有列表', async () => {
    vi.spyOn(dashboardApi, 'listDashboards').mockRejectedValueOnce(
      new Error('网络断开'),
    )
    const wrapper = mountDialogs('import', { dashboards: [DASHBOARD] })
    wrapper.getComponent(ImportFilePicker).vm.$emit('pick', exportFile())
    await flushPromises()

    expect(
      wrapper.getComponent(ImportDashboardDialog).props('targets'),
    ).toEqual([{ id: 'd1', name: '总览' }])
  })
})

/** 删除项目驱逐关联工作区页签契约。 */
describe('删除项目驱逐工作区页签', () => {
  /** 验证删除项目成功后仅驱逐该项目下已打开的大屏页签。 */
  it('删项目后驱逐该项目大屏页签，保留其他项目与非大屏页签', async () => {
    const fake = createFakeWorkspace([
      makeTab('/dashboards/d1/edit', { dashboardId: 'd1' }),
      makeTab('/dashboards/d1/edit/card/n1', {
        dashboardId: 'd1',
        nodeId: 'n1',
      }),
      makeTab('/dashboards/d2/edit', { dashboardId: 'd2' }),
      makeTab('/datasets/t1', { tableId: 't1' }),
    ])
    vi.spyOn(dashboardApi, 'listDashboards').mockResolvedValueOnce({
      items: [DASHBOARD],
      total: 1,
      page: 1,
      size: 200,
    })
    vi.spyOn(dashboardApi, 'deleteProject').mockResolvedValueOnce()

    const wrapper = mountDialogs('project-settings', {
      workspace: fake.workspace,
    })
    await flushPromises()

    await clickText(wrapper, '删除项目')
    useConfirm().resolve(true)
    await flushPromises()

    expect(dashboardApi.listDashboards).toHaveBeenCalledWith({
      projectId: 'p1',
      page: 1,
      size: 200,
    })
    expect(fake.evict).toHaveBeenCalledTimes(1)
    expect(fake.tabs.value.map((tab) => tab.key)).toEqual([
      '/dashboards/d2/edit',
      '/datasets/t1',
    ])
  })

  /** 验证删除项目失败时不驱逐任何工作区页签。 */
  it('删项目失败时保留全部已打开的工作区页签', async () => {
    const fake = createFakeWorkspace([
      makeTab('/dashboards/d1/edit', { dashboardId: 'd1' }),
    ])
    vi.spyOn(dashboardApi, 'listDashboards').mockResolvedValueOnce({
      items: [DASHBOARD],
      total: 1,
      page: 1,
      size: 200,
    })
    vi.spyOn(dashboardApi, 'deleteProject').mockRejectedValueOnce(
      new Error('删除失败'),
    )

    const wrapper = mountDialogs('project-settings', {
      workspace: fake.workspace,
    })
    await flushPromises()

    await clickText(wrapper, '删除项目')
    useConfirm().resolve(true)
    await flushPromises()

    expect(fake.evict).not.toHaveBeenCalled()
    expect(fake.tabs.value.map((tab) => tab.key)).toEqual([
      '/dashboards/d1/edit',
    ])
  })
})
