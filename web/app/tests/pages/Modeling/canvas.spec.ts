/** @fileoverview 建模画布页的算子目录驱动、保存运行闭环、参数面板、整图校验、历史回看与观察图创建测试。 */
import { PERMISSION_CODES } from '@dt/contracts'
import type {
  DatasetColumn,
  ModelingOperator,
  ModelingPipeline,
  ModelingRun,
} from '@dt/contracts'
import * as ui from '@dt/ui'
import { DtSelect, useConfirm } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as dataset from '@/api/dataset'
import * as modeling from '@/api/modeling'
import * as workflow from '@/api/modelingWorkflow'
import CanvasPage from '@/pages/Modeling/Canvas/index.vue'
import { useAuthStore } from '@/stores/auth'
import { dragOperator } from '@/testing/dragOperator'

vi.mock('@/api/dataset', async () => {
  const actual = await vi.importActual<typeof dataset>('@/api/dataset')
  return {
    ...actual,
    listDatasetTables: vi.fn(),
    listDatasetColumns: vi.fn(),
  }
})

/** 当前用例已挂载的页面包装器列表。 */
const mounted: { unmount: () => void }[] = []

/**
 * 挂载建模画布页组件。
 * @param isTeleporting 是否允许弹窗真实传送至文档根节点
 */
function open(isTeleporting = false) {
  const wrapper = mount(CanvasPage, {
    attachTo: document.body,
    global: { stubs: { Teleport: !isTeleporting } },
  })
  mounted.push(wrapper)
  return wrapper
}

const STAMP = '2026-01-01T00:00:00.000Z' // 测试固定时间戳

/** 路由查询参数映射。 */
const query: Record<string, string> = {}
const replace = vi.fn()

vi.mock('vue-router', () => ({
  onBeforeRouteLeave: vi.fn(),
  onBeforeRouteUpdate: vi.fn(),
  /** 返回路由导航桩对象。 */
  useRouter: () => ({ replace, push: vi.fn() }),
  /** 返回当前路由状态桩对象。 */
  useRoute: () => ({
    path: '/modeling/pipelines/p1',
    params: { pipelineId: 'p1' },
    query,
  }),
  RouterLink: { template: '<a><slot /></a>' },
}))

/**
 * 构造测试用算子定义。
 * @param over 需要覆盖的算子字段
 */
function operator(over: Partial<ModelingOperator> = {}): ModelingOperator {
  return {
    code: 'ledger_source',
    name: '台账取数',
    description: '从一张台账里取行',
    category: 'source',
    spec_version: '1',
    icon: 'table',
    inputs: [],
    outputs: [
      {
        name: 'out',
        contract: 'frame',
        label: '数据',
        is_required: true,
        description: '',
      },
    ],
    config_schema: {
      properties: {
        row_limit: { default: 100, title: '行数上限', type: 'integer' },
      },
      required: [],
      type: 'object',
    },
    fit_required: false,
    serving_enabled: false,
    serving_window_required: false,
    serving_channel: 'json',
    ...over,
  }
}

/** 构造默认空建模流水线。 */
function pipeline(): ModelingPipeline {
  return {
    id: 'p1',
    code: 'energy_fit',
    name: '能耗回归',
    description: null,
    node_count: 0,
    source_table_codes: [],
    created_by_name: null,
    created_at: STAMP,
    updated_at: STAMP,
    graph: { format_version: '1', nodes: [], edges: [] },
  }
}

/**
 * 构造指定状态的训练运行记录。
 * @param status 运行状态
 */
function runOf(status: ModelingRun['status']): ModelingRun {
  return {
    id: 'r1',
    pipeline_id: 'p1',
    status,
    trigger: 'manual',
    started_at: STAMP,
    finished_at: null,
    duration_ms: null,
    row_count: null,
    is_source_truncated: false,
    is_keeping_frames: false,
    error_text: null,
    created_by_name: null,
    created_at: STAMP,
    graph: { format_version: '1', nodes: [], edges: [] },
    nodes: [],
  }
}

/**
 * 以指定权限集合设置当前登录态。
 * @param permissions 权限编码列表
 */
function signIn(permissions: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    username: 'u',
    permissions,
    role_permissions: permissions,
    direct_permissions: [],
    role: { name: 'r', description: '' },
  } as never
  auth.accessToken = 'token'
}

/**
 * 构造台账分页响应。
 * @param tables 台账概要列表
 */
function tablePage(tables: { id: string; code: string; name: string }[]) {
  return {
    items: tables.map((table) => ({
      ...table,
      description: null,
      column_count: 1,
      cadence: 'day',
      created_at: STAMP,
      updated_at: STAMP,
    })),
    page: 1,
    size: 200,
    total: tables.length,
  } as never
}

/**
 * 模拟台账列表及列列表接口响应。
 * @param tables 台账概要列表，传入 null 表示模拟接口失败
 */
function stubLedger(
  tables: { id: string; code: string; name: string }[] | null,
) {
  const listTables = vi.spyOn(dataset, 'listDatasetTables')
  if (tables === null) {
    listTables.mockRejectedValue(new Error('403'))
    return listTables
  }
  listTables.mockResolvedValue(tablePage(tables))
  vi.spyOn(dataset, 'listDatasetColumns').mockResolvedValue([])
  return listTables
}

// 仅含台账引用字段的算子参数结构
const TABLE_SCHEMA = {
  properties: {
    table_code: {
      title: '数据台账',
      type: 'string',
      'x-dt-widget': 'table',
    },
  },
  required: ['table_code'],
  type: 'object',
}

/**
 * 模拟建模画布页所需的后端接口。
 * @param over 可选覆盖的算子列表与流水线数据
 */
function stubApi(
  over: { operators?: ModelingOperator[]; pipeline?: ModelingPipeline } = {},
) {
  stubLedger([{ id: 't1', code: 'energy_log', name: '能耗台账' }])
  vi.spyOn(modeling, 'listModelingOperators').mockResolvedValue(
    over.operators ?? [operator()],
  )
  vi.spyOn(modeling, 'getModelingPipeline').mockResolvedValue(
    over.pipeline ?? pipeline(),
  )
  vi.spyOn(modeling, 'listModelingRuns').mockResolvedValue({
    items: [],
    page: 1,
    size: 50,
    total: 0,
  })
  vi.spyOn(modeling, 'validateModelingGraph').mockResolvedValue({
    is_valid: true,
    issues: [],
    known_columns: {},
  })
}

// 具备建模与台账查看权限的角色权限集
const WRITER = [
  PERMISSION_CODES.modelingView,
  PERMISSION_CODES.modelingManage,
  PERMISSION_CODES.modelingRun,
  PERMISSION_CODES.datasetView,
]

// 仅具备建模权限而无台账查看权限的角色权限集
const MODELING_ONLY = [
  PERMISSION_CODES.modelingView,
  PERMISSION_CODES.modelingManage,
  PERMISSION_CODES.modelingRun,
]

beforeEach(() => {
  setActivePinia(createPinia())
  for (const key of Object.keys(query)) delete query[key]
  replace.mockReset()
  stubLedger([])
})

afterEach(async () => {
  useConfirm().resolve(false)
  while (mounted.length > 0) mounted.pop()?.unmount()
  await flushPromises()
  vi.restoreAllMocks()
})

/** 验证存在未保存草稿时回看历史运行的确认与恢复流程。 */
describe('未保存画布回看历史', () => {
  /** 在存在未保存节点时点击历史运行条目触发确认框。 */
  async function pickWithDraft() {
    stubApi()
    vi.mocked(modeling.listModelingRuns).mockResolvedValue({
      items: [runOf('succeeded')],
      page: 1,
      size: 50,
      total: 1,
    })
    const fetchRun = vi
      .spyOn(modeling, 'getModelingRun')
      .mockResolvedValue(runOf('succeeded'))
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()
    await dragOperator(wrapper)
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '训练历史')
      ?.trigger('click')
    await wrapper.find('.dt-ml-runs__item').trigger('click')
    await flushPromises()
    return { wrapper, fetchRun }
  }

  /** 验证确认前不覆盖草稿且取消后保留当前图与历史列表。 */
  it('确认前不覆盖草稿；取消保留图和历史列表，也不改地址', async () => {
    const { wrapper, fetchRun } = await pickWithDraft()
    expect(useConfirm().pending.value?.message).toContain('未保存')
    expect(fetchRun).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
    expect(wrapper.find('.dt-ml-node').exists()).toBe(true)
    useConfirm().resolve(false)
    await flushPromises()
    expect(wrapper.find('.dt-ml-node').exists()).toBe(true)
    expect(wrapper.find('.dt-ml-runs__item').exists()).toBe(true)
    expect(fetchRun).not.toHaveBeenCalled()
  })

  /** 验证确认放弃草稿后进入历史回看并在返回时恢复已保存图。 */
  it('明确放弃后回看历史，返回编辑时恢复已保存图', async () => {
    const { wrapper, fetchRun } = await pickWithDraft()
    expect(useConfirm().pending.value?.confirmText).toContain('放弃')
    useConfirm().resolve(true)
    await flushPromises()
    expect(fetchRun).toHaveBeenCalledWith('r1', expect.any(AbortSignal))
    expect(wrapper.text()).toContain('正在回看历史运行')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '回到编辑')
      ?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('正在回看历史运行')
    expect(wrapper.find('.dt-ml-node').exists()).toBe(false)
    expect(replace).toHaveBeenLastCalledWith({ query: {} })
  })
})

/** 验证画布页的保存竞态、算子面板、历史回看、快捷键与异常处理。 */
describe('画布页', () => {
  /** 验证保存失败保留新增节点和撤销栈且不自动重试或运行。 */
  it('保存失败保留新增节点和撤销栈，不自动重试或运行', async () => {
    stubApi()
    signIn(WRITER)
    /** 触发挂起保存请求的失败回调。 */
    let reject: (error: unknown) => void = () => undefined
    const save = vi
      .spyOn(modeling, 'updateModelingPipeline')
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, fail) => {
            reject = fail
          }),
      )
    const start = vi.spyOn(modeling, 'startModelingRun')
    const wrapper = open()
    await flushPromises()
    await dragOperator(wrapper)
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '保存')
      ?.trigger('click')
    await dragOperator(wrapper)
    reject(new Error('服务不可用'))
    await flushPromises()
    expect(save).toHaveBeenCalledTimes(1)
    expect(start).not.toHaveBeenCalled()
    expect(wrapper.findAll('.dt-ml-node')).toHaveLength(2)
    expect(
      wrapper
        .findAll('button')
        .find((button) => button.text() === '保存')
        ?.attributes('disabled'),
    ).toBeUndefined()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '撤销')
      ?.trigger('click')
    expect(wrapper.findAll('.dt-ml-node')).toHaveLength(1)
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '重做')
      ?.trigger('click')
    expect(wrapper.findAll('.dt-ml-node')).toHaveLength(2)
  })

  /** 验证手动保存期间不重复提交运行，且运行保存期间新编辑仍可保存。 */
  it('手动保存期间运行不重复提交；运行保存期间新增节点仍可保存', async () => {
    stubApi()
    signIn(WRITER)
    /** 触发挂起保存请求的成功回调。 */
    let finish: (value: ModelingPipeline) => void = () => undefined
    const save = vi
      .spyOn(modeling, 'updateModelingPipeline')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      )
    const start = vi
      .spyOn(modeling, 'startModelingRun')
      .mockResolvedValue(runOf('succeeded'))
    const wrapper = open()
    await flushPromises()
    await dragOperator(wrapper)
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '保存')
      ?.trigger('click')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '开始训练')
      ?.trigger('click')
    expect(save).toHaveBeenCalledTimes(1)
    expect(start).not.toHaveBeenCalled()
    finish({
      ...pipeline(),
      graph: save.mock.calls[0]?.[1].graph ?? pipeline().graph,
    })
    await flushPromises()
    await dragOperator(wrapper)
    save.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '开始训练')
      ?.trigger('click')
    await dragOperator(wrapper)
    const sent = save.mock.calls[1]?.[1].graph
    finish({ ...pipeline(), graph: sent ?? pipeline().graph })
    await flushPromises()
    expect(start).toHaveBeenCalledTimes(1)
    expect(modeling.validateModelingGraph).toHaveBeenLastCalledWith(
      'p1',
      sent,
      expect.any(AbortSignal),
    )
    expect(wrapper.findAll('.dt-ml-node')).toHaveLength(3)
    expect(
      wrapper
        .findAll('button')
        .find((button) => button.text() === '保存')
        ?.attributes('disabled'),
    ).toBeUndefined()
  })

  /** 验证保存期间新增节点保留草稿并在下次保存提交完整新图。 */
  it('保存期间新增节点保留草稿，第二次保存提交完整新图', async () => {
    stubApi()
    signIn(WRITER)
    /** 触发挂起保存请求的成功回调。 */
    let finish: (value: ModelingPipeline) => void = () => undefined
    const save = vi
      .spyOn(modeling, 'updateModelingPipeline')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      )
    const wrapper = open()
    await flushPromises()
    await dragOperator(wrapper)
    /** 查找顶栏保存按钮。 */
    const saveButton = () =>
      wrapper.findAll('button').find((button) => button.text() === '保存')
    await saveButton()?.trigger('click')
    const sent = save.mock.calls[0]?.[1].graph
    expect(sent?.nodes).toHaveLength(1)
    await dragOperator(wrapper)
    finish({ ...pipeline(), graph: sent ?? pipeline().graph })
    await flushPromises()
    expect(wrapper.findAll('.dt-ml-node')).toHaveLength(2)
    expect(saveButton()?.attributes('disabled')).toBeUndefined()
    save.mockImplementationOnce((_id, patch) =>
      Promise.resolve({
        ...pipeline(),
        graph: patch.graph ?? pipeline().graph,
      }),
    )
    await saveButton()?.trigger('click')
    await flushPromises()
    expect(save.mock.calls[1]?.[1].graph?.nodes).toHaveLength(2)
    expect(saveButton()?.attributes('disabled')).toBeDefined()
  })

  /** 验证算子面板内容完全由后端算子目录驱动。 */
  it('算子面板整份来自后端目录，加一个算子不用改前端', async () => {
    stubApi({
      operators: [
        operator(),
        operator({ code: 'brand_new', name: '将来才有的算子' }),
      ],
    })
    signIn(WRITER)

    const wrapper = open()
    await flushPromises()

    expect(wrapper.text()).toContain('台账取数')
    expect(wrapper.text()).toContain('将来才有的算子')
  })

  /** 验证算子仅在拖放至画布后添加，点击或取消拖动不产生修改。 */
  it('算子拖到画布上才添加，点击和取消拖动都不产生修改', async () => {
    stubApi()
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()

    const item = wrapper.get('.dt-ml-palette__item')
    await item.trigger('click')
    expect(wrapper.findAll('.dt-ml-node')).toHaveLength(0)
    const dataTransfer = new DataTransfer()
    await item.trigger('dragstart', { dataTransfer })
    await item.trigger('dragend', { dataTransfer })
    expect(wrapper.findAll('.dt-ml-node')).toHaveLength(0)
    expect(
      wrapper.get('button[aria-label="撤销"]').attributes('disabled'),
    ).toBeDefined()
    expect(wrapper.text()).not.toContain('有未保存修改')

    await dragOperator(wrapper)
    await flushPromises()

    const node = wrapper.find('.dt-ml-node')
    expect(node.exists()).toBe(true)
    expect(node.text()).toContain('台账取数')
  })

  /** 验证只读权限下算子面板条目处于禁用状态。 */
  it('只读账号点不动算子面板', async () => {
    stubApi()
    signIn([PERMISSION_CODES.modelingView])

    const wrapper = open()
    await flushPromises()

    const item = wrapper.find('.dt-ml-palette__item')
    expect(item.attributes('disabled')).toBeDefined()
  })

  /** 验证缺少运行权限时隐藏运行操作并提示原因。 */
  it('没有跑码时不给「运行」，并留一句说明', async () => {
    stubApi()
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingManage])

    const wrapper = open()
    await flushPromises()

    expect(wrapper.text()).not.toContain('训练历史 运行')
    expect(wrapper.find('[data-test="perm-readonly"]').exists()).toBe(true)
  })

  /** 验证运行中顶栏提供取消训练操作。 */
  it('运行中给的是「取消运行」，不是再来一次', async () => {
    stubApi()
    vi.spyOn(modeling, 'startModelingRun').mockResolvedValue(runOf('running'))
    vi.spyOn(modeling, 'getModelingRun').mockResolvedValue(runOf('running'))
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()

    const buttons = wrapper.findAll('button')
    await buttons.find((b) => b.text() === '开始训练')?.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('取消训练')
  })

  /** 验证回看历史运行时切换只读态并提供返回编辑入口。 */
  it('回看历史运行时切成只读，并给一条回到编辑的路', async () => {
    stubApi()
    vi.spyOn(modeling, 'listModelingRuns').mockResolvedValue({
      items: [
        {
          id: 'r1',
          pipeline_id: 'p1',
          status: 'succeeded',
          trigger: 'manual',
          started_at: STAMP,
          finished_at: STAMP,
          duration_ms: 1200,
          row_count: 42,
          is_source_truncated: false,
          is_keeping_frames: false,
          error_text: null,
          created_by_name: '张三',
          created_at: STAMP,
        },
      ],
      page: 1,
      size: 50,
      total: 1,
    })
    vi.spyOn(modeling, 'getModelingRun').mockResolvedValue(runOf('succeeded'))
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((b) => b.text() === '训练历史')
      ?.trigger('click')
    await flushPromises()
    await wrapper.find('.dt-ml-runs__item').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('正在回看历史运行')
    expect(wrapper.text()).toContain('回到编辑')
    expect(
      wrapper.find('.dt-ml-palette__item').attributes('disabled'),
    ).toBeDefined()
  })

  /** 验证选中节点后按 Delete 可删除节点。 */
  it('选中一个节点再按 Delete，它真的从画布上没了', async () => {
    stubApi()
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()
    await dragOperator(wrapper)
    await flushPromises()
    await wrapper.find('.dt-ml-canvas__node').trigger('pointerdown')
    await flushPromises()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' }))
    await flushPromises()

    expect(wrapper.find('.dt-ml-node').exists()).toBe(false)
  })

  /** 验证删除节点后按 Ctrl+Z 可撤销恢复。 */
  it('删错了按 Ctrl+Z 能退回来', async () => {
    stubApi()
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()
    await dragOperator(wrapper)
    await flushPromises()
    await wrapper.find('.dt-ml-canvas__node').trigger('pointerdown')
    await flushPromises()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' }))
    await flushPromises()

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }),
    )
    await flushPromises()

    expect(wrapper.find('.dt-ml-node').exists()).toBe(true)
  })

  /** 验证撤销新增节点后按 Delete 不破坏撤销与重做栈。 */
  it('撤销掉刚加的节点再按 Delete，不白压一步撤销、也不丢重做', async () => {
    stubApi()
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()
    await dragOperator(wrapper)
    await flushPromises()
    /**
     * 派发全局键盘按下事件。
     * @param init 键盘事件初始化参数
     */
    const key = (init: KeyboardEventInit) =>
      window.dispatchEvent(new KeyboardEvent('keydown', init))

    key({ key: 'z', ctrlKey: true })
    await flushPromises()
    key({ key: 'Delete' })
    await flushPromises()
    key({ key: 'z', ctrlKey: true, shiftKey: true })
    await flushPromises()

    expect(wrapper.find('.dt-ml-node').exists()).toBe(true)
  })

  /** 验证运行期间顶栏显示当前节点进度信息。 */
  it('跑起来之后顶栏给进度，不然卡死与慢跑长得一样', async () => {
    stubApi()
    const running = {
      ...runOf('running'),
      nodes: [
        {
          node_id: 'n1',
          operator: 'ledger_source',
          alias: null,
          ordinal: 0,
          status: 'succeeded' as const,
          duration_ms: 30,
          has_preview: false,
          error_text: null,
        },
        {
          node_id: 'n2',
          operator: 'ledger_source',
          alias: null,
          ordinal: 1,
          status: 'running' as const,
          duration_ms: null,
          has_preview: false,
          error_text: null,
        },
      ],
    }
    vi.spyOn(modeling, 'startModelingRun').mockResolvedValue(running)
    vi.spyOn(modeling, 'getModelingRun').mockResolvedValue(running)
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((b) => b.text() === '开始训练')
      ?.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('第 2/2 个节点')
  })

  /** 验证通过查询参数直达页面时直接进入历史只读回看。 */
  it('带着 ?run_id= 进来直接落到只读回看——同事发过来的链接要能用', async () => {
    stubApi()
    vi.spyOn(modeling, 'getModelingRun').mockResolvedValue(runOf('succeeded'))
    query['run_id'] = 'r1'
    signIn(WRITER)

    const wrapper = open()
    await flushPromises()

    expect(wrapper.text()).toContain('正在回看历史运行')
  })

  /** 验证返回编辑模式时清除地址栏中的运行编号参数。 */
  it('回到编辑时把 run_id 从地址栏清掉，刷新不会又跳回只读', async () => {
    stubApi()
    vi.spyOn(modeling, 'getModelingRun').mockResolvedValue(runOf('succeeded'))
    query['run_id'] = 'r1'
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((b) => b.text() === '回到编辑')
      ?.trigger('click')
    await flushPromises()

    expect(replace).toHaveBeenLastCalledWith({ query: {} })
    expect(wrapper.text()).not.toContain('正在回看历史运行')
  })

  /** 验证流水线加载失败时展示错误态而非空画布。 */
  it('流水线取不回来时给出错页，而不是一张空画布', async () => {
    vi.spyOn(modeling, 'listModelingOperators').mockResolvedValue([])
    vi.spyOn(modeling, 'getModelingPipeline').mockRejectedValue(
      new Error('库里没有这条'),
    )
    vi.spyOn(modeling, 'listModelingRuns').mockResolvedValue({
      items: [],
      page: 1,
      size: 50,
      total: 0,
    })
    signIn(WRITER)

    const wrapper = open()
    await flushPromises()

    expect(wrapper.find('.dt-ml-canvas').exists()).toBe(false)
  })
})

/** 验证从算子面板拖拽摆放算子的位置与权限控制。 */
describe('摆算子', () => {
  /** 验证分别拖放到不同坐标的节点落在各自对应位置。 */
  it('分别拖到两个位置，两张卡片各自落在指针处', async () => {
    stubApi()
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()

    await dragOperator(wrapper, 300)
    await dragOperator(wrapper, 600)

    const spots = wrapper
      .findAll('.dt-ml-canvas__node')
      .map((el) => el.attributes('style') ?? '')
    expect(spots).toHaveLength(2)
    expect(spots[0]).not.toBe(spots[1])
  })

  /** 验证算子面板中各项均允许拖拽。 */
  it('算子面板的每一项都能拖', async () => {
    stubApi()
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()

    expect(wrapper.find('.dt-ml-palette__item').attributes('draggable')).toBe(
      'true',
    )
  })

  /** 验证只读权限下算子面板条目不可拖拽或点击。 */
  it('只读时拖不动，也点不动', async () => {
    stubApi()
    signIn([PERMISSION_CODES.modelingView])
    const wrapper = open()
    await flushPromises()

    const item = wrapper.find('.dt-ml-palette__item')
    expect(item.attributes('draggable')).toBe('false')
    expect(item.attributes('disabled')).toBeDefined()
  })
})

/** 验证节点参数面板中的台账选择、重试与恢复默认行为。 */
describe('参数面板', () => {
  /**
   * 添加节点并打开其参数编辑面板。
   * @param wrapper 画布页挂载包装器
   */
  async function openConfig(wrapper: ReturnType<typeof open>): Promise<void> {
    await dragOperator(wrapper)
    await wrapper.vm.$nextTick()
    await wrapper
      .findAll('.dt-ml-node__action')
      .find((b) => b.text() === '参数')
      ?.trigger('click')
    await flushPromises()
  }

  /** 验证台账下拉选项正确加载后端台账列表。 */
  it('台账下拉列的是真台账，不是一个空下拉', async () => {
    stubApi({
      operators: [
        operator({
          config_schema: {
            properties: {
              table_code: {
                title: '数据台账',
                type: 'string',
                'x-dt-widget': 'table',
              },
            },
            required: ['table_code'],
            type: 'object',
          },
        }),
      ],
    })
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()

    await openConfig(wrapper)

    expect(
      wrapper.get('.dt-ml-form').findComponent(DtSelect).props('options'),
    ).toEqual([{ value: 'energy_log', label: '能耗台账（energy_log）' }])
  })

  /** 验证台账下拉始终提供搜索输入框。 */
  it('台账下拉不看选项多少，总有搜索框', async () => {
    stubApi({ operators: [operator({ config_schema: TABLE_SCHEMA })] })
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()
    await openConfig(wrapper)

    await wrapper
      .get('.dt-ml-form')
      .find('.dt-select__trigger')
      .trigger('click')

    expect(document.querySelector('.dt-select-menu__input')).not.toBeNull()
  })

  /** 验证已存台账编码不在当前列表时仍保留展示并标注。 */
  it('图里存的编码不在清单里时，下拉仍把它列出来并标注', async () => {
    stubApi({
      operators: [operator({ config_schema: TABLE_SCHEMA })],
      pipeline: {
        ...pipeline(),
        graph: {
          format_version: '1',
          nodes: [
            {
              id: 'n1',
              operator: 'ledger_source',
              alias: '',
              position: { left: 0, top: 0 },
              config: { table_code: 'gone_table' },
            },
          ],
          edges: [],
        },
      },
    })
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()

    await wrapper
      .findAll('.dt-ml-node__action')
      .find((b) => b.text() === '参数')
      ?.trigger('click')
    await flushPromises()

    expect(
      wrapper.get('.dt-ml-form').findComponent(DtSelect).props('options'),
    ).toEqual([
      { value: 'gone_table', label: 'gone_table（未在台账列表中找到）' },
      { value: 'energy_log', label: '能耗台账（energy_log）' },
    ])
  })

  /** 验证台账列表加载失败时提示重试而非误报权限不足。 */
  it('台账清单拉取失败时给「重试」，不把它说成权限问题', async () => {
    stubApi({ operators: [operator({ config_schema: TABLE_SCHEMA })] })
    const listTables = stubLedger(null)
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()
    await openConfig(wrapper)

    expect(wrapper.text()).not.toContain('dataset:view')
    expect(wrapper.text()).toContain('台账列表加载失败')

    listTables.mockResolvedValue(
      tablePage([{ id: 't1', code: 'energy_log', name: '能耗台账' }]),
    )
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '重试')
      ?.trigger('click')
    await flushPromises()

    expect(
      wrapper.get('.dt-ml-form').findComponent(DtSelect).props('options'),
    ).toEqual([{ value: 'energy_log', label: '能耗台账（energy_log）' }])
  })

  /** 验证修改参数后显示恢复默认操作入口。 */
  it('改过的参数能一键回到默认值', async () => {
    stubApi()
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()
    await openConfig(wrapper)
    expect(wrapper.text()).not.toContain('恢复默认')

    await wrapper.find('.dt-ml-form input').setValue('7')
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('恢复默认')
  })
})

/** 验证缺少台账查看权限时不发起台账请求并提示原因。 */
describe('没有台账查看权限时', () => {
  /** 验证无权限时不请求台账接口并展示缺失权限说明。 */
  it('一趟请求都不发，并把原因说出来', async () => {
    stubApi({
      operators: [
        operator({
          config_schema: {
            properties: {
              table_code: {
                title: '数据台账',
                type: 'string',
                'x-dt-widget': 'table',
              },
            },
            required: ['table_code'],
            type: 'object',
          },
        }),
      ],
    })
    const listTables = vi.mocked(dataset.listDatasetTables).mockClear()
    signIn(MODELING_ONLY)
    const wrapper = open()
    await flushPromises()

    await dragOperator(wrapper)
    await wrapper.vm.$nextTick()
    await wrapper
      .findAll('.dt-ml-node__action')
      .find((b) => b.text() === '参数')
      ?.trigger('click')
    await flushPromises()

    expect(listTables).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('dataset:view')
  })
})

/** 验证下游节点列候选范围跟随上游取数输出收窄。 */
describe('下游的列候选跟着上游取数收窄', () => {
  const PICK_FIELD = {
    title: '处理哪些列',
    type: 'array',
    items: { type: 'string' },
    'x-dt-widget': 'column',
  }
  const PICK_SCHEMA = { properties: { columns: PICK_FIELD }, type: 'object' }
  const SOURCE_SCHEMA = {
    properties: {
      table_code: TABLE_SCHEMA.properties.table_code,
      columns: { ...PICK_FIELD, title: '取哪些列' },
    },
    required: ['table_code'],
    type: 'object',
  }

  /**
   * 构造台账列定义。
   * @param key 列标识与显示名
   */
  function column(key: string): DatasetColumn {
    return {
      id: key,
      table_id: 't1',
      key,
      name: key,
      unit: null,
      decimals: null,
      data_type: 'number',
      source: 'point',
      agg: 'avg',
      node_key: null,
      formula: null,
      formula_deps: null,
      order_index: 0,
      is_required: false,
      default_value: null,
      created_at: STAMP,
      updated_at: STAMP,
    }
  }

  /** 构造取数节点连向下游处理节点的测试流水线。 */
  function wired(): ModelingPipeline {
    return {
      ...pipeline(),
      graph: {
        format_version: '1',
        nodes: [
          {
            id: 'n1',
            operator: 'ledger_source',
            alias: '',
            position: { left: 0, top: 0 },
            config: { table_code: 'energy_log', columns: ['F2', 'F3'] },
          },
          {
            id: 'n2',
            operator: 'fill_missing',
            alias: '',
            position: { left: 200, top: 0 },
            config: { columns: [] },
          },
        ],
        edges: [
          {
            id: 'e1',
            from_node: 'n1',
            from_port: 'out',
            to_node: 'n2',
            to_port: 'in',
          },
        ],
      },
    }
  }

  /**
   * 选中指定序号节点并打开其参数面板。
   * @param wrapper 画布页挂载包装器
   * @param index 节点序号
   */
  async function openNode(
    wrapper: ReturnType<typeof open>,
    index: number,
  ): Promise<void> {
    await wrapper.findAll('.dt-ml-node')[index]?.trigger('click')
    await wrapper.vm.$nextTick()
    const buttons = wrapper
      .findAll('.dt-ml-node__action')
      .filter((item) => item.text() === '参数')
    await buttons[index]?.trigger('click')
    await flushPromises()
  }

  /** 模拟包含上下游连接关系的画布与已知列校验响应。 */
  function stubWired() {
    stubApi({
      operators: [
        operator({ config_schema: SOURCE_SCHEMA }),
        operator({
          code: 'fill_missing',
          name: '填缺失',
          category: 'preprocess',
          config_schema: PICK_SCHEMA,
        }),
      ],
      pipeline: wired(),
    })
    vi.spyOn(dataset, 'listDatasetColumns').mockResolvedValue([
      column('F1'),
      column('F2'),
      column('F3'),
    ])
    vi.spyOn(modeling, 'validateModelingGraph').mockResolvedValue({
      is_valid: true,
      issues: [],
      known_columns: { n1: null, n2: ['F2', 'F3'] },
    })
  }

  /** 验证下游列候选仅展示上游实际产出的列。 */
  it('下游只列得出上游真的会产出的那几列', async () => {
    stubWired()
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()

    await openNode(wrapper, 1)
    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('F2')
    })

    expect(wrapper.text()).not.toContain('F1')
  })

  /** 验证取数节点本身仍展示台账全部可选列。 */
  it('取数节点自己看的仍是台账的全部列', async () => {
    stubWired()
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()

    await openNode(wrapper, 0)

    expect(wrapper.text()).toContain('F1')
  })
})

/** 验证自动整图校验与运行前校验拦截逻辑。 */
describe('保存前的整图校验', () => {
  const ISSUE = {
    message: '参数「数据台账」不能留空',
    node_id: 'n1',
    edge_id: '',
  }

  /** 验证进入页面仅触发一次初始整图校验。 */
  it('进页面只校验一次，不是一次直发再加一次防抖', async () => {
    vi.useFakeTimers()
    try {
      stubApi()
      signIn(WRITER)
      open()
      await vi.runOnlyPendingTimersAsync()
      await vi.advanceTimersByTimeAsync(1000)

      expect(modeling.validateModelingGraph).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  /** 验证图结构变化后自动校验并展示问题列表。 */
  it('图一改就自动校验，问题逐条挂在画布上', async () => {
    vi.useFakeTimers()
    try {
      stubApi()
      vi.spyOn(modeling, 'validateModelingGraph').mockResolvedValue({
        is_valid: false,
        issues: [ISSUE],
        known_columns: {},
      })
      signIn(WRITER)
      const wrapper = open()
      await vi.runOnlyPendingTimersAsync()

      await dragOperator(wrapper)
      await vi.runOnlyPendingTimersAsync()

      expect(wrapper.text()).toContain('参数「数据台账」不能留空')
    } finally {
      vi.useRealTimers()
    }
  })

  /** 验证存在校验问题时阻止启动训练运行。 */
  it('图有问题时不发起运行，并把第一条问题说出来', async () => {
    stubApi()
    vi.spyOn(modeling, 'validateModelingGraph').mockResolvedValue({
      is_valid: false,
      issues: [ISSUE],
      known_columns: {},
    })
    const start = vi.spyOn(modeling, 'startModelingRun')
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((b) => b.text() === '开始训练')
      ?.trigger('click')
    await flushPromises()

    expect(start).not.toHaveBeenCalled()
  })
})

/** 验证被新校验覆盖的过期运行前校验不会误报失败提示。 */
describe('运行前那次校验被边改边校验顶掉', () => {
  /** 验证竞态取消的运行前校验不弹出校验未通过警告。 */
  it('不把被顶掉的校验说成「流水线还有问题」', async () => {
    vi.useFakeTimers()
    try {
      stubApi()
      const toast = {
        info: vi.fn(),
        success: vi.fn(),
        warning: vi.fn(),
        error: vi.fn(),
        dismiss: vi.fn(),
        clear: vi.fn(),
        toasts: { value: [] },
      }
      vi.spyOn(ui, 'useToast').mockReturnValue(toast as never)
      const valid = { is_valid: true, issues: [], known_columns: {} }
      let finishRunCheck: ((value: typeof valid) => void) | undefined
      let calls = 0
      vi.spyOn(modeling, 'validateModelingGraph').mockImplementation(() => {
        calls += 1
        if (calls !== 2) return Promise.resolve(valid)
        return new Promise((resolve) => {
          finishRunCheck = resolve
        })
      })
      signIn(WRITER)
      const wrapper = open()
      await vi.runOnlyPendingTimersAsync()

      await wrapper
        .findAll('button')
        .find((b) => b.text() === '开始训练')
        ?.trigger('click')
      await vi.advanceTimersByTimeAsync(0)
      await dragOperator(wrapper)
      await vi.advanceTimersByTimeAsync(450)
      finishRunCheck?.(valid)
      await vi.advanceTimersByTimeAsync(0)

      expect(toast.warning).not.toHaveBeenCalledWith(
        '工作流校验未通过，请修正后再运行。',
      )
    } finally {
      vi.useRealTimers()
    }
  })
})

/** 验证参数草稿校验阻止保存运行及确认丢弃闭环。 */
describe('参数草稿与保存运行闭环', () => {
  /**
   * 挂载带单算子节点的画布并打开参数编辑面板。
   * @param property 目标参数结构定义
   * @param extra 附加参数结构定义
   * @param isTeleporting 是否允许弹窗真实传送至文档根节点
   */
  async function editor(
    property: Record<string, unknown>,
    extra: Record<string, unknown> = {},
    isTeleporting = false,
  ) {
    stubApi({
      operators: [
        operator({
          config_schema: { properties: { value: property, ...extra } },
        }),
      ],
    })
    const save = vi
      .spyOn(modeling, 'updateModelingPipeline')
      .mockImplementation((_id, patch) =>
        Promise.resolve({
          ...pipeline(),
          graph: patch.graph ?? pipeline().graph,
        }),
      )
    const start = vi
      .spyOn(modeling, 'startModelingRun')
      .mockResolvedValue(runOf('succeeded'))
    signIn(WRITER)
    const wrapper = open(isTeleporting)
    await flushPromises()
    await dragOperator(wrapper)
    await wrapper
      .findAll('.dt-ml-node__action')
      .find((button) => button.text() === '参数')
      ?.trigger('click')
    await flushPromises()
    return { wrapper, save, start }
  }

  const LAGS = {
    type: 'array',
    items: { type: 'integer', minimum: 1, maximum: 100 },
    default: [1],
    minItems: 1,
    title: '滞后几期',
  }

  /** 验证非法列表草稿阻止保存运行并在修正后提交新值。 */
  it('非法列表草稿阻止保存与运行，改正后实际提交新列表', async () => {
    const { wrapper, save, start } = await editor(LAGS)
    await wrapper.get('.dt-ml-form input').setValue('0')
    await flushPromises()
    /** 查找顶栏保存按钮。 */
    const saveButton = () => wrapper.get('button[aria-label="保存"]')
    /** 查找顶栏开始训练按钮。 */
    const runButton = () =>
      wrapper.findAll('button').find((button) => button.text() === '开始训练')
    expect(saveButton().attributes('disabled')).toBeDefined()
    expect(runButton()?.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('不小于 1')
    await saveButton().trigger('click')
    await runButton()?.trigger('click')
    expect(save).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    await wrapper.get('.dt-ml-form input').setValue('2')
    await flushPromises()
    expect(saveButton().attributes('disabled')).toBeUndefined()
    await saveButton().trigger('click')
    await flushPromises()
    expect(save.mock.calls[0]?.[1].graph?.nodes[0]?.config['value']).toEqual([
      2,
    ])
  })

  /** 验证结构化配置草稿须显式应用后才允许保存与运行。 */
  it('JSON必须应用后才允许保存与运行', async () => {
    const { wrapper, save } = await editor({
      type: 'object',
      default: {},
      title: '列映射',
      'x-dt-widget': 'energy-rules-json',
    })
    await wrapper.get('textarea').setValue('{"energy":"用电量"}')
    await flushPromises()
    expect(
      wrapper.get('button[aria-label="保存"]').attributes('disabled'),
    ).toBeDefined()
    expect(wrapper.text()).toContain('尚未应用')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '应用配置')
      ?.trigger('click')
    await flushPromises()
    expect(
      wrapper.get('button[aria-label="保存"]').attributes('disabled'),
    ).toBeUndefined()
    await wrapper.get('button[aria-label="保存"]').trigger('click')
    await flushPromises()
    expect(save.mock.calls[0]?.[1].graph?.nodes[0]?.config['value']).toEqual({
      energy: '用电量',
    })
  })

  /** 验证关闭含草稿的参数面板时需确认并支持保留或丢弃。 */
  it('关闭有草稿的参数面板先确认，取消保留，明确丢弃后解除阻止', async () => {
    const { wrapper } = await editor(LAGS)
    await wrapper.get('.dt-ml-form input').setValue('0')
    await wrapper.get('button[aria-label="关闭"]').trigger('click')
    await flushPromises()
    expect(useConfirm().pending.value?.message).toContain('草稿')
    useConfirm().resolve(false)
    await flushPromises()
    expect(
      wrapper.get<HTMLInputElement>('.dt-ml-form input').element.value,
    ).toBe('0')
    await wrapper.get('button[aria-label="关闭"]').trigger('click')
    useConfirm().resolve(true)
    await flushPromises()
    expect(wrapper.find('.dt-ml-form').exists()).toBe(false)
    expect(
      wrapper.get('button[aria-label="保存"]').attributes('disabled'),
    ).toBeUndefined()
  })

  /** 验证编辑其他字段不会覆盖未应用的结构化配置草稿。 */
  it('修改其他字段不会丢弃未应用的JSON草稿', async () => {
    const { wrapper, save } = await editor(
      {
        type: 'object',
        default: {},
        title: '列映射',
        'x-dt-widget': 'energy-rules-json',
      },
      { limit: { type: 'integer', default: 10, title: '行数' } },
      true,
    )
    const form = wrapper.findComponent({ name: 'ConfigForm' })
    await form.get('textarea').setValue('{"energy":"用电量"}')
    await form.get('.dt-ml-form input').setValue('12')
    await flushPromises()
    expect(form.get('textarea').element.value).toContain('用电量')
    expect(
      wrapper.get('button[aria-label="保存"]').attributes('disabled'),
    ).toBeDefined()
    expect(save).not.toHaveBeenCalled()
  })
})

/** 验证一键整理按汇合端口分列、支持单步撤销且仅变更位置。 */
it('一键整理按汇合端口分列，重复整理一次撤销，仅保存位置变化', async () => {
  const initial = pipeline()
  initial.graph = {
    format_version: '1',
    nodes: [
      {
        id: 'source',
        operator: 'ledger_source',
        alias: '输入',
        config: { row_limit: 123 },
        position: { left: 700, top: 400 },
      },
      {
        id: 'upper',
        operator: 'ledger_source',
        alias: '上方输入',
        config: {},
        position: { left: 120, top: 400 },
      },
      {
        id: 'target',
        operator: 'transform',
        alias: '变换',
        config: { factor: 2 },
        position: { left: -200, top: 400 },
      },
    ],
    edges: [
      {
        id: 'source-target',
        from_node: 'source',
        from_port: 'out',
        to_node: 'target',
        to_port: 'in',
      },
      {
        id: 'upper-target',
        from_node: 'upper',
        from_port: 'out',
        to_node: 'target',
        to_port: 'first',
      },
    ],
  }
  stubApi({
    pipeline: initial,
    operators: [
      operator(),
      operator({
        code: 'transform',
        category: 'preprocess',
        inputs: [
          {
            name: 'first',
            label: '第一路',
            contract: 'frame',
            is_required: true,
            description: '',
          },
          {
            name: 'in',
            label: '输入',
            contract: 'frame',
            is_required: true,
            description: '',
          },
        ],
        outputs: [],
        config_schema: {
          type: 'object',
          properties: { factor: { type: 'number' } },
        },
      }),
    ],
  })
  const save = vi
    .spyOn(modeling, 'updateModelingPipeline')
    .mockImplementation((_id, patch) =>
      Promise.resolve({
        ...initial,
        graph: patch.graph ?? initial.graph,
      }),
    )
  signIn(WRITER)
  const wrapper = open()
  await flushPromises()
  const arrange = wrapper
    .findAll('button')
    .find((button) => button.text().trim() === '一键整理')
  if (!arrange) throw new Error('缺少自动整理入口')
  await arrange.trigger('click')
  await flushPromises()
  await arrange.trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('有未保存修改')
  await wrapper.get('button[aria-label="撤销"]').trigger('click')
  expect(wrapper.text()).not.toContain('有未保存修改')
  await arrange.trigger('click')
  await flushPromises()
  await wrapper.get('button[aria-label="保存"]').trigger('click')
  await flushPromises()
  expect(save).toHaveBeenCalledTimes(1)
  const graph = save.mock.calls[0]?.[1].graph
  expect(graph?.edges).toEqual(initial.graph.edges)
  /**
   * 提取图节点定义用于忽略位置比较。
   * @param value 待提取的画布图对象
   */
  const definitions = (value: ModelingPipeline['graph'] | undefined) =>
    value?.nodes.map(({ id, operator, alias, config }) => ({
      id,
      operator,
      alias,
      config,
    }))
  expect(definitions(graph)).toEqual(definitions(initial.graph))
  /**
   * 读取保存后指定节点的位置信息。
   * @param id 节点标识
   */
  function positionOf(id: string) {
    const node = graph?.nodes.find((item) => item.id === id)
    if (!node) throw new Error('缺少节点 ' + id)
    return node.position
  }
  expect(positionOf('upper').left).toBe(positionOf('source').left)
  expect(positionOf('upper').top).toBeLessThan(positionOf('source').top)
  expect(positionOf('source').left).toBeLessThan(positionOf('target').left)
})

/** 验证训练结束后的历史刷新、自动发布失败提示与改名输入法保护。 */
describe('运行结束之后', () => {
  /** 验证打开训练历史面板时重新拉取最新运行列表。 */
  it('打开训练历史时现取列表，跑完的那条不再停在排队中', async () => {
    stubApi()
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()
    const list = vi.mocked(modeling.listModelingRuns)
    const before = list.mock.calls.length

    await wrapper
      .findAll('button')
      .find((b) => b.text() === '训练历史')
      ?.trigger('click')
    await flushPromises()

    expect(list.mock.calls.length).toBe(before + 1)
  })

  /** 验证自动发布失败时展示具体失败原因。 */
  it('训练并发布里发布没成时把原因说出来', async () => {
    stubApi()
    vi.spyOn(modeling, 'getModelingRun').mockResolvedValue({
      ...runOf('succeeded'),
      auto_publish: true,
      publication_status: 'failed',
      publication_error: '模型输入输出签名已改变，请核对并显式确认',
    })
    query['run_id'] = 'r1'
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()

    expect(wrapper.text()).toContain('自动发布失败')
    expect(wrapper.text()).toContain('模型输入输出签名已改变')
  })

  /** 验证手动重新发布成功后清除自动发布失败提示。 */
  it('照提示点「发布本次模型」发成之后，发布失败的提示随之撤下', async () => {
    stubApi()
    const failed = {
      ...runOf('succeeded'),
      auto_publish: true,
      publication_status: 'failed' as const,
      publication_error: '模型输入输出签名已改变，请核对并显式确认',
    }
    vi.spyOn(modeling, 'getModelingRun')
      .mockResolvedValueOnce(failed)
      .mockResolvedValue({
        ...failed,
        publication_status: 'published',
        publication_error: null,
      })
    vi.spyOn(workflow, 'deployModelingRun').mockResolvedValue({
      code: 'p1',
    } as never)
    query['run_id'] = 'r1'
    signIn([...WRITER, PERMISSION_CODES.modelingPublish])
    const wrapper = open()
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((b) => b.text() === '发布本次模型')
      ?.trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()

    expect(workflow.deployModelingRun).toHaveBeenCalledOnce()
    expect(wrapper.text()).not.toContain('自动发布失败')
  })

  /** 验证改名框内输入法回车上屏不会误提交弹窗。 */
  it('改名框里输入法回车上屏不会把弹窗提交掉', async () => {
    stubApi()
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()
    await dragOperator(wrapper)
    await flushPromises()
    await wrapper.find('.dt-ml-canvas__node').trigger('pointerdown')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2' }))
    await flushPromises()
    const input = wrapper.find('input[placeholder="例如：剔除异常行"]')
    await input.setValue('ab')

    await input.trigger('keyup', { key: 'Enter' })
    await flushPromises()

    expect(wrapper.find('input[placeholder="例如：剔除异常行"]').exists()).toBe(
      true,
    )
  })
})

/** 验证从左侧可视化节点库添加观察图的来源校验与只读保护。 */
describe('从左侧节点库添加可视化', () => {
  /**
   * 初始化带双台账节点的画布页及可用观察图来源配置。
   * @param allowedSources 允许挂接观察图的来源节点标识列表
   * @param historical 是否处于历史回看只读模式
   */
  function chartSetup(allowedSources: readonly string[], historical = false) {
    const initial = pipeline()
    const records = [
      { id: 'floor-a', alias: '一楼台账' },
      { id: 'floor-b', alias: '二楼台账' },
    ]
    initial.graph = {
      format_version: '1.0',
      nodes: records.map(({ id, alias }) => ({
        id,
        alias,
        operator: 'ledger_source',
        config: { table_code: id },
        position: { left: 0, top: 0 },
      })),
      edges: [],
    }
    stubApi({
      pipeline: initial,
      operators: [
        operator({
          outputs: [
            {
              name: 'frame',
              label: '特征帧',
              contract: 'frame',
              description: '',
              is_required: true,
            },
          ],
        }),
      ],
    })
    vi.mocked(modeling.validateModelingGraph).mockResolvedValue({
      is_valid: true,
      issues: [],
      known_columns: {},
      observation_kinds: Object.fromEntries(
        allowedSources.map((id) => [id, { frame: ['missing_rate'] }]),
      ),
    })
    const save = vi
      .spyOn(modeling, 'updateModelingPipeline')
      .mockImplementation((_id, patch) =>
        Promise.resolve({ ...initial, graph: patch.graph ?? initial.graph }),
      )
    if (historical) {
      query['run_id'] = 'r1'
      vi.spyOn(modeling, 'getModelingRun').mockResolvedValue({
        ...runOf('succeeded'),
        graph: initial.graph,
      })
    }
    signIn(WRITER)
    return { initial, save, wrapper: open() }
  }

  /**
   * 切换左侧面板至可视化库并返回缺失率观察图条目。
   * @param wrapper 画布页挂载包装器
   */
  async function openChartLibrary(wrapper: ReturnType<typeof open>) {
    await flushPromises()
    const segment = wrapper
      .get('[role="group"][aria-label="节点类型"]')
      .findAll('button')
      .find((button) => button.text() === '可视化（8）')
    if (!segment) throw new Error('左侧没有可视化入口')
    await segment.trigger('click')
    return wrapper.get<HTMLButtonElement>(
      '[data-palette-observer="missing_rate"]',
    )
  }

  /** 验证根据允许来源创建观察图并保存具名输出绑定。 */
  it.each([
    { allowedSources: ['floor-b'] },
    { allowedSources: ['floor-a', 'floor-b'] },
  ])(
    '根据允许的来源创建观察图并保存具名绑定（候选 $allowedSources）',
    async ({ allowedSources }) => {
      const { wrapper, initial, save } = chartSetup(allowedSources)
      await (await openChartLibrary(wrapper)).trigger('click')
      await flushPromises()
      const dialog = wrapper.get('[role="dialog"]')
      expect(dialog.text()).toContain('添加列缺失率')
      expect(dialog.text()).toContain('来源步骤与输出口')
      const source = dialog.get('[role="combobox"]')
      if (allowedSources.length > 1) {
        await source.trigger('click')
        const options = wrapper.findAll('[role="option"]')
        const desired = options.find(
          (entry) =>
            entry.text().includes('二楼台账') &&
            entry.text().includes('特征帧'),
        )
        if (!desired) throw new Error('来源列表没有第二张台账及其具名输出')
        await desired.trigger('click')
      }
      expect(source.text()).toContain('二楼台账')
      const submit = dialog
        .findAll('button')
        .find((button) => button.text().trim() === '添加观察图')
      if (!submit) throw new Error('没有可操作的添加确认键')
      await submit.trigger('click')
      await flushPromises()
      expect(
        wrapper.findAll('[data-observation-kind="missing_rate"]'),
      ).toHaveLength(1)
      await wrapper.get('button[aria-label="保存"]').trigger('click')
      await flushPromises()
      const saved = save.mock.calls[0]?.[1].graph
      expect(saved?.nodes).toEqual(initial.graph.nodes)
      expect(saved?.edges).toEqual([])
      expect(saved?.observations).toEqual([
        expect.objectContaining({
          kind: 'missing_rate',
          source_node: 'floor-b',
          source_port: 'frame',
          columns: [],
        }),
      ])
    },
  )

  /** 验证无合规来源时提示数据要求并禁止创建观察图。 */
  it('具备编辑权限但没有合规来源时说明数据要求，不能创建观察图', async () => {
    const { wrapper, save } = chartSetup([])
    await (await openChartLibrary(wrapper)).trigger('click')
    await flushPromises()
    const dialog = wrapper.get('[role="dialog"]')
    expect(dialog.text()).toContain('添加列缺失率')
    expect(dialog.text()).toMatch(/没有|暂无|尚无/)
    expect(dialog.text()).toMatch(/取数|预处理|特征|切分/)
    expect(dialog.find('button:disabled').exists()).toBe(true)
    expect(
      wrapper.find('[data-observation-kind="missing_rate"]').exists(),
    ).toBe(false)
    expect(save).not.toHaveBeenCalled()
  })

  /** 验证历史回看模式下可视化库可见但保持只读不可创建。 */
  it('历史运行中仍可浏览图型，点击条目保持冻结图只读', async () => {
    const { wrapper, save } = chartSetup(['floor-b'], true)
    const item = await openChartLibrary(wrapper)
    expect(wrapper.text()).toContain('正在回看历史运行')
    expect(item.element.disabled).toBe(true)
    await item.trigger('click')
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(
      wrapper.find('[data-observation-kind="missing_rate"]').exists(),
    ).toBe(false)
    expect(save).not.toHaveBeenCalled()
  })
})
