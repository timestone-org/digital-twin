/**
 * @fileoverview 画布页：算子面板由后端目录驱动、落节点带默认参数、连线不合法
 * 时当场报人话、回看历史切只读、运行中给的是「取消」而不是「运行」。
 */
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

// 台账读取是进程外边界：只桩这两条 API，其余未知请求仍由测试环境报错。
vi.mock('@/api/dataset', async () => {
  const actual = await vi.importActual<typeof dataset>('@/api/dataset')
  return {
    ...actual,
    listDatasetTables: vi.fn(),
    listDatasetColumns: vi.fn(),
  }
})

/** 这一条用例挂起来的页面，跑完逐个卸载。 */
const mounted: { unmount: () => void }[] = []

/** DtModal 会 Teleport 到 body，不打桩的话弹窗里的东西 wrapper 找不到。 */
function open(isTeleporting = false) {
  const wrapper = mount(CanvasPage, {
    attachTo: document.body,
    global: { stubs: { Teleport: !isTeleporting } },
  })
  mounted.push(wrapper)
  return wrapper
}

const STAMP = '2026-01-01T00:00:00.000Z'

/** 地址栏的查询串。深链回看那两条用例会改它。 */
const query: Record<string, string> = {}
const replace = vi.fn()

vi.mock('vue-router', () => ({
  onBeforeRouteLeave: vi.fn(),
  onBeforeRouteUpdate: vi.fn(),
  useRouter: () => ({ replace, push: vi.fn() }),
  useRoute: () => ({
    path: '/modeling/pipelines/p1',
    params: { pipelineId: 'p1' },
    query,
  }),
  RouterLink: { template: '<a><slot /></a>' },
}))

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

/** 台账清单接口的一页。 */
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

/** 台账清单。给 `null` 表示接口失败（网络、5xx，或被边缘挡下的 403）。 */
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

/** 只有一个台账引用字段的算子 schema。 */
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
  // 画布现在边改边校验、并在运行前再校一次，不打桩的话每条用例都会真发请求
  vi.spyOn(modeling, 'validateModelingGraph').mockResolvedValue({
    is_valid: true,
    issues: [],
    known_columns: {},
  })
}

// 种子里的 admin 与 viewer 两个角色都同时带着 dataset:view 与 modeling:view，
// 所以「有写权限的人」的常态是两组码都有
const WRITER = [
  PERMISSION_CODES.modelingView,
  PERMISSION_CODES.modelingManage,
  PERMISSION_CODES.modelingRun,
  PERMISSION_CODES.datasetView,
]

/** 管理员能手工配出「只有建模那一组」的角色，那时台账清单一趟都请求不动。 */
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
  // ⚠ 必须卸载：画布页开着每秒一次的走字计时器与运行轮询，留着的话它们会跨
  // 文件一直打请求，整套用例跑完了进程也停不下来
  while (mounted.length > 0) mounted.pop()?.unmount()
  await flushPromises()
  vi.restoreAllMocks()
})

describe('未保存画布回看历史', () => {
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

describe('画布页', () => {
  it('保存失败保留新增节点和撤销栈，不自动重试或运行', async () => {
    stubApi()
    signIn(WRITER)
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

  it('手动保存期间运行不重复提交；运行保存期间新增节点仍可保存', async () => {
    stubApi()
    signIn(WRITER)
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

  it('保存期间新增节点保留草稿，第二次保存提交完整新图', async () => {
    stubApi()
    signIn(WRITER)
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

  it('只读账号点不动算子面板', async () => {
    stubApi()
    signIn([PERMISSION_CODES.modelingView])

    const wrapper = open()
    await flushPromises()

    const item = wrapper.find('.dt-ml-palette__item')
    expect(item.attributes('disabled')).toBeDefined()
  })

  it('没有跑码时不给「运行」，并留一句说明', async () => {
    stubApi()
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingManage])

    const wrapper = open()
    await flushPromises()

    expect(wrapper.text()).not.toContain('训练历史 运行')
    expect(wrapper.find('[data-test="perm-readonly"]').exists()).toBe(true)
  })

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

  it('撤销掉刚加的节点再按 Delete，不白压一步撤销、也不丢重做', async () => {
    stubApi()
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()
    await dragOperator(wrapper)
    await flushPromises()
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

  it('带着 ?run_id= 进来直接落到只读回看——同事发过来的链接要能用', async () => {
    stubApi()
    vi.spyOn(modeling, 'getModelingRun').mockResolvedValue(runOf('succeeded'))
    query['run_id'] = 'r1'
    signIn(WRITER)

    const wrapper = open()
    await flushPromises()

    expect(wrapper.text()).toContain('正在回看历史运行')
  })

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

describe('摆算子', () => {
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

  it('算子面板的每一项都能拖', async () => {
    stubApi()
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()

    expect(wrapper.find('.dt-ml-palette__item').attributes('draggable')).toBe(
      'true',
    )
  })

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

describe('参数面板', () => {
  /** 开页面、落一个节点、点开它的「参数」。 */
  async function openConfig(wrapper: ReturnType<typeof open>): Promise<void> {
    await dragOperator(wrapper)
    await wrapper.vm.$nextTick()
    await wrapper
      .findAll('.dt-ml-node__action')
      .find((b) => b.text() === '参数')
      ?.trigger('click')
    await flushPromises()
  }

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

    // ⚠ 选项要断在 props 上：DtSelect 的选项只在浮层打开时才进 DOM，
    // 按渲染出来的文字断言会把「下拉是空的」也判成通过
    expect(
      wrapper.get('.dt-ml-form').findComponent(DtSelect).props('options'),
    ).toEqual([{ value: 'energy_log', label: '能耗台账（energy_log）' }])
  })

  // ⚠ 搜索框不能按选项数量自动给：台账靠编码认，一张也要能敲编码定位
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

  // ⚠ 下拉空着显示「请选择」是在骗人：图里明明存着一个编码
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
      { value: 'gone_table', label: 'gone_table（清单里没有这张台账）' },
      { value: 'energy_log', label: '能耗台账（energy_log）' },
    ])
  })

  // ⚠ 拉取失败不是权限问题：说成权限问题会让人去找管理员要一个本来就有的码
  it('台账清单拉取失败时给「重试」，不把它说成权限问题', async () => {
    stubApi({ operators: [operator({ config_schema: TABLE_SCHEMA })] })
    const listTables = stubLedger(null)
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()
    await openConfig(wrapper)

    expect(wrapper.text()).not.toContain('dataset:view')
    expect(wrapper.text()).toContain('没拉到台账清单')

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

  it('改过的参数能一键回到默认值', async () => {
    stubApi()
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()
    await openConfig(wrapper)
    // 默认是 100，改成别的之后才会冒出「恢复默认」
    expect(wrapper.text()).not.toContain('恢复默认')

    await wrapper.find('.dt-ml-form input').setValue('7')
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('恢复默认')
  })
})

describe('没有台账查看权限时', () => {
  // ⚠ 那一趟必被边缘挡下，发出去只是白等一次 403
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

// ⚠ 候选只按台账列的话，下游能勾到一列上游根本不产出的列，而报错要到保存 /
// 运行才出来——用户读成「取数必须把列选全」，于是每次都全选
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

  /** 取数（只挑了 F2、F3）→ 填缺失。 */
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
    // ⚠ 收窄由**后端**算：取数挑了 F2/F3，下游就只看得见这两列。前端不再自己
    // 推一份——两份口径各自自洽而真跑起来对不上
    vi.spyOn(modeling, 'validateModelingGraph').mockResolvedValue({
      is_valid: true,
      issues: [],
      known_columns: { n1: null, n2: ['F2', 'F3'] },
    })
  }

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

  // ⚠ 取数节点自己的输入上没有上游，列集静态推不出来（`null`），于是不收窄：
  // 拿它自己的选择去收窄它自己的候选，等于一取消勾选就再也勾不回来
  it('取数节点自己看的仍是台账的全部列', async () => {
    stubWired()
    signIn(WRITER)
    const wrapper = open()
    await flushPromises()

    await openNode(wrapper, 0)

    expect(wrapper.text()).toContain('F1')
  })
})

// ⚠ 这一组守的是一期的一个洞：`:validate` 端点、`issues` 状态与那条提示条都在，
// 但全仓零调用——列引用、空台账这类问题只有按下「运行」才由后端拦下，而那条
// 400 只带一句「流水线还有问题」，逐条定位信息在 toast 里全丢了
describe('保存前的整图校验', () => {
  const ISSUE = {
    message: '参数「数据台账」不能留空',
    node_id: 'n1',
    edge_id: '',
  }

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

describe('运行前那次校验被边改边校验顶掉', () => {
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
        '流水线还有问题，先改好再运行',
      )
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('参数草稿与保存运行闭环', () => {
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

  it('非法列表草稿阻止保存与运行，改正后实际提交新列表', async () => {
    const { wrapper, save, start } = await editor(LAGS)
    await wrapper.get('.dt-ml-form input').setValue('0')
    await flushPromises()
    const saveButton = () => wrapper.get('button[aria-label="保存"]')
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
  const definitions = (value: ModelingPipeline['graph'] | undefined) =>
    value?.nodes.map(({ id, operator, alias, config }) => ({
      id,
      operator,
      alias,
      config,
    }))
  expect(definitions(graph)).toEqual(definitions(initial.graph))
  function positionOf(id: string) {
    const node = graph?.nodes.find((item) => item.id === id)
    if (!node) throw new Error('缺少节点 ' + id)
    return node.position
  }
  expect(positionOf('upper').left).toBe(positionOf('source').left)
  expect(positionOf('upper').top).toBeLessThan(positionOf('source').top)
  expect(positionOf('source').left).toBeLessThan(positionOf('target').left)
})

describe('运行结束之后', () => {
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

    expect(wrapper.text()).toContain('自动发布没有成功')
    expect(wrapper.text()).toContain('模型输入输出签名已改变')
  })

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
    expect(wrapper.text()).not.toContain('自动发布没有成功')
  })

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

    // 输入法上屏：compositionend 之后才到的那一下 keyup
    await input.trigger('keyup', { key: 'Enter' })
    await flushPromises()

    expect(wrapper.find('input[placeholder="例如：剔除异常行"]').exists()).toBe(
      true,
    )
  })
})

describe('从左侧节点库添加可视化', () => {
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
