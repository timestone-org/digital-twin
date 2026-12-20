/** @fileoverview 建模画布页面测试，覆盖路由离开保护、加载重试、助手联动及异步竞态隔离。 */
import { PERMISSION_CODES } from '@dt/contracts'
import type {
  ModelingOperator,
  ModelingPipeline,
  ModelingRun,
  WorkflowProposalResponse,
  WorkflowRunEvidence,
} from '@dt/contracts'
import { useConfirm } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'

import * as modeling from '@/api/modeling'
import * as copilotApi from '@/api/modelingCopilot'
import CanvasPage from '@/pages/Modeling/Canvas/index.vue'
import { useAuthStore } from '@/stores/auth'
import { dragOperator } from '@/testing/dragOperator'

const STAMP = '2026-01-01T00:00:00.000Z' // 测试用固定时间戳
// 测试用空建模流水线
const PIPELINE: ModelingPipeline = {
  id: 'p1',
  code: 'test',
  name: '测试流水线',
  description: null,
  node_count: 0,
  source_table_codes: [],
  created_by_name: null,
  created_at: STAMP,
  updated_at: STAMP,
  graph: { format_version: '1', nodes: [], edges: [] },
}
// 测试用基础算子定义
const OPERATOR: ModelingOperator = {
  code: 'test',
  name: '测试算子',
  description: '',
  category: 'source',
  spec_version: '1',
  icon: 'table',
  inputs: [],
  outputs: [],
  config_schema: {},
  fit_required: false,
  serving_enabled: false,
  serving_window_required: false,
  serving_channel: 'json',
}
const mounted: { unmount: () => void }[] = []
// 测试用运行记录样例
const RUN: ModelingRun = {
  id: 'r1',
  pipeline_id: 'p1',
  status: 'running',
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
  graph: PIPELINE.graph,
  nodes: [],
}

beforeEach(() => {
  setActivePinia(createPinia())
  const auth = useAuthStore()
  const permissions = [
    PERMISSION_CODES.modelingView,
    PERMISSION_CODES.modelingManage,
    PERMISSION_CODES.modelingRun,
  ]
  auth.user = {
    id: 'test',
    username: 'test',
    email: 'test@example.test',
    full_name: null,
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: STAMP,
    updated_at: STAMP,
    role: { id: 'test', name: 'test', description: null, is_builtin: false },
    role_permissions: permissions,
    direct_permissions: [],
    permissions,
  }
  auth.accessToken = 'test-token'
  vi.spyOn(modeling, 'listModelingOperators').mockResolvedValue([OPERATOR])
  vi.spyOn(modeling, 'getModelingPipeline').mockResolvedValue(PIPELINE)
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
})
afterEach(() => {
  useConfirm().resolve(false)
  while (mounted.length > 0) mounted.pop()?.unmount()
  vi.restoreAllMocks()
})

/**
 * 按指定路径挂载建模画布路由并可选拖入测试算子。
 * @param path 初始导航路由路径
 * @param isAddingNode 是否在打开后拖入一个测试算子
 */
async function open(path = '/modeling/pipelines/p1', isAddingNode = true) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/modeling/pipelines/:pipelineId', component: CanvasPage },
      { path: '/workbench', component: { template: '<div>工作台</div>' } },
      { path: '/', component: { template: '<div>首页</div>' } },
      { path: '/profile', component: { template: '<div>个人资料</div>' } },
      {
        path: '/modeling/pipelines',
        component: { template: '<div>流水线</div>' },
      },
      {
        path: '/modeling/runs',
        component: { template: '<div>训练记录</div>' },
      },
      {
        path: '/modeling/models',
        component: { template: '<div>模型版本</div>' },
      },
      {
        path: '/modeling/services',
        component: { template: '<div>模型服务</div>' },
      },
    ],
  })
  await router.push('/workbench')
  await router.push(path)
  const wrapper = mount(RouterView, {
    attachTo: document.body,
    global: { plugins: [router], stubs: { Teleport: true } },
  })
  mounted.push(wrapper)
  await flushPromises()
  if (isAddingNode) await dragOperator(wrapper)
  return { router, wrapper }
}

/** 验证打开工作流失败后可通过重试按钮恢复进入画布。 */
it('打开工作流失败后可以重试并进入画布', async () => {
  vi.mocked(modeling.getModelingPipeline).mockRejectedValueOnce(
    new Error('暂时无法读取工作流'),
  )
  const { wrapper } = await open('/modeling/pipelines/p1', false)

  expect(wrapper.text()).toContain('加载失败')
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '重试')
    ?.trigger('click')
  await flushPromises()

  expect(wrapper.text()).toContain('测试算子')
})

/** 创建可手动控制的待定 Promise 及其完成回调。 */
function pending<T>() {
  /**
   * 结束待定 Promise 并传入结果值。
   * @param value 要解析的结果值
   */
  let finish: (value: T) => void = () => undefined
  const result = new Promise<T>((resolve) => {
    finish = resolve
  })
  return { finish, result }
}

/** 画布内独立工作流助手交互与分析联动测试。 */
describe('画布内的独立工作流助手', () => {
  /** 验证运行并分析会先保存配置、触发运行并将实际结果交给助手。 */
  it('保存当前配置并运行，结束后将实际运行交给助手分析', async () => {
    vi.spyOn(modeling, 'updateModelingPipeline').mockImplementation(
      (_id, patch) =>
        Promise.resolve({ ...PIPELINE, graph: patch.graph ?? PIPELINE.graph }),
    )
    const start = vi.spyOn(modeling, 'startModelingRun').mockResolvedValue({
      ...RUN,
      status: 'succeeded',
      finished_at: STAMP,
    })
    vi.spyOn(copilotApi, 'getWorkflowRunEvidence').mockResolvedValue({
      run_id: RUN.id,
      pipeline_id: PIPELINE.id,
      status: 'succeeded',
      row_count: 40,
      is_source_truncated: false,
      steps: [
        {
          node_id: 'read',
          operator: OPERATOR.code,
          alias: '读取运行结果',
          ordinal: 1,
          status: 'succeeded',
          duration_ms: 100,
          has_preview: true,
          is_preview_truncated: false,
          is_metrics_truncated: false,
          evaluation_sample_key: null,
          failure_category: null,
          metrics: { 'frame.rows': 40 },
        },
      ],
    })
    const suggest = vi
      .spyOn(copilotApi, 'requestWorkflowProposal')
      .mockResolvedValue({
        reply: '已经检查这次运行的算子。',
        proposal: null,
      })
    const { wrapper } = await open()
    await wrapper
      .findAll('button')
      .find((item) => item.text() === '工作流助手')
      ?.trigger('click')
    const modal = wrapper.get('[role="dialog"]')
    await modal
      .findAll('button')
      .find((item) => item.text() === '运行并分析')
      ?.trigger('click')
    await flushPromises()
    expect(modeling.updateModelingPipeline).toHaveBeenCalledOnce()
    expect(start).toHaveBeenCalledWith('p1', 'manual', false)
    expect(suggest).toHaveBeenCalledWith(
      expect.objectContaining({ pipeline_id: 'p1', run_id: 'r1' }),
      expect.any(AbortSignal),
      expect.any(Function),
    )
    expect(modal.text()).toContain('读取运行结果')
    expect(modal.text()).toContain('已经检查这次运行的算子。')
  })

  /** 验证运行证据就绪时等待在途对话完成再自动触发一次分析。 */
  it('训练结果就绪时等待正在进行的对话，随后自动分析一次', async () => {
    vi.spyOn(modeling, 'updateModelingPipeline').mockResolvedValue(PIPELINE)
    vi.spyOn(modeling, 'startModelingRun').mockResolvedValue({
      ...RUN,
      status: 'succeeded',
      finished_at: STAMP,
    })
    const evidence = pending<WorkflowRunEvidence>()
    const chat = pending<WorkflowProposalResponse>()
    vi.spyOn(copilotApi, 'getWorkflowRunEvidence').mockReturnValue(
      evidence.result,
    )
    const suggest = vi
      .spyOn(copilotApi, 'requestWorkflowProposal')
      .mockReturnValueOnce(chat.result)
      .mockResolvedValue({ reply: '已分析本轮训练。', proposal: null })

    const { wrapper } = await open()
    const opener = wrapper
      .findAll('button')
      .find((button) => button.text() === '工作流助手')
    if (opener === undefined) throw new Error('工作流助手入口不可见')
    await opener.trigger('click')
    const modal = wrapper.get('[role="dialog"]')
    const run = modal
      .findAll('button')
      .find((button) => button.text() === '运行并分析')
    if (run === undefined) throw new Error('没有运行入口')
    await run.trigger('click')
    await flushPromises()
    expect(copilotApi.getWorkflowRunEvidence).toHaveBeenCalledOnce()

    const editor = modal.get('textarea')
    await editor.setValue('请说明算子作用')
    await editor.trigger('keydown', { key: 'Enter', ctrlKey: true })
    evidence.finish({
      run_id: RUN.id,
      pipeline_id: PIPELINE.id,
      status: 'succeeded',
      row_count: 40,
      is_source_truncated: false,
      steps: [],
    })
    await flushPromises()
    expect(suggest).toHaveBeenCalledOnce()

    chat.finish({ reply: '这是算子说明。', proposal: null })
    await flushPromises()
    expect(suggest).toHaveBeenCalledTimes(2)
    expect(suggest).toHaveBeenLastCalledWith(
      expect.objectContaining({ run_id: RUN.id }),
      expect.any(AbortSignal),
      expect.any(Function),
    )
    expect(modal.text()).toContain('已分析本轮训练。')
  })

  /** 验证从画布打开助手、附带运行反馈、应用建议并支持撤销。 */
  it('从画布打开、发送所选反馈、确认建议并撤销', async () => {
    const generate = vi
      .spyOn(copilotApi, 'requestWorkflowProposal')
      .mockResolvedValue({
        reply: '根据运行建议添加一步取数。',
        proposal: {
          summary: '添加取数',
          nodes: [
            {
              id: 'generated',
              operator: OPERATOR.code,
              alias: '建议取数',
              config: {},
            },
          ],
          edges: [],
          checks: ['复查输入字段'],
        },
      })
    vi.mocked(modeling.listModelingRuns).mockResolvedValue({
      items: [{ ...RUN, status: 'failed', finished_at: STAMP }],
      page: 1,
      size: 50,
      total: 1,
    })
    vi.spyOn(modeling, 'getModelingRun').mockResolvedValue({
      ...RUN,
      status: 'failed',
    })
    vi.spyOn(copilotApi, 'getWorkflowRunEvidence').mockResolvedValue({
      run_id: RUN.id,
      pipeline_id: PIPELINE.id,
      status: 'failed',
      row_count: null,
      is_source_truncated: false,
      steps: [],
    })
    const { wrapper } = await open('/modeling/pipelines/p1', false)
    const opener = wrapper
      .findAll('button')
      .find((button) => button.text() === '工作流助手')
    if (opener === undefined) throw new Error('工作流助手入口不可见')
    await opener.trigger('click')
    const modal = wrapper.get('[role="dialog"]')
    const editor = modal.get('textarea')
    await editor.setValue('根据运行优化')
    await editor.trigger('keydown', { key: 'Enter', ctrlKey: true })
    await flushPromises()
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({
        pipeline_id: 'p1',
        prompt: '根据运行优化',
        run_id: 'r1',
      }),
      expect.any(AbortSignal),
      expect.any(Function),
    )
    expect(modal.text()).toContain('添加取数')
    expect(wrapper.find('.dt-ml-node').exists()).toBe(false)
    const apply = modal
      .findAll('button')
      .find((button) => button.text() === '应用到画布')
    if (apply === undefined) throw new Error('没有应用建议入口')
    await apply.trigger('click')
    expect(wrapper.get('.dt-ml-node').text()).toContain('建议取数')
    await wrapper.get('button[aria-label="撤销"]').trigger('click')
    expect(wrapper.find('.dt-ml-node').exists()).toBe(false)
  })

  /** 验证仅拥有查看权限时隐藏工作流助手入口按钮。 */
  it('仅建模查看权限时隐藏工作流助手入口', async () => {
    const auth = useAuthStore()
    if (auth.user === null) throw new Error('测试账号未装配')
    auth.user = { ...auth.user, permissions: [PERMISSION_CODES.modelingView] }
    const { wrapper } = await open('/modeling/pipelines/p1', false)
    expect(
      wrapper
        .findAll('button')
        .some((button) => button.text() === '工作流助手'),
    ).toBe(false)
  })
})

/** 未保存画布离开保护与异步切换竞态测试。 */
describe('普通未保存画布离开', () => {
  /** 验证其他路由守卫拦截离开时保留建模页尚未应用的参数草稿。 */
  it('确认建模页后另一守卫拒绝离开，保留尚未应用的参数草稿', async () => {
    vi.mocked(modeling.listModelingOperators).mockResolvedValue([
      {
        ...OPERATOR,
        config_schema: {
          properties: {
            values: {
              type: 'array',
              items: { type: 'integer', minimum: 1 },
              default: [1],
            },
          },
        },
      },
    ])
    const { router, wrapper } = await open()
    await wrapper
      .findAll('.dt-ml-node__action')
      .find((button) => button.text() === '参数')
      ?.trigger('click')
    await wrapper.get('.dt-ml-form input').setValue('0')
    router.beforeEach((to) => to.path !== '/workbench')
    const leaving = router.push('/workbench')
    await flushPromises()
    expect(useConfirm().pending.value?.title).toBe('放弃未保存的画布？')
    useConfirm().resolve(true)
    await leaving
    expect(router.currentRoute.value.path).toBe('/modeling/pipelines/p1')
    expect(
      wrapper.get<HTMLInputElement>('.dt-ml-form input').element.value,
    ).toBe('0')
  })

  /** 验证算子库与画布间提供可聚焦分隔线且保留已拖入节点。 */
  it('算子和画布之间提供分隔线并保留画布节点', async () => {
    const { wrapper } = await open()
    const splitter = wrapper.get('[role="separator"]')
    expect(splitter.attributes('tabindex')).toBe('0')
    expect(splitter.attributes('aria-label')).toContain('算子库')
    expect(wrapper.text()).toContain('测试算子')
  })

  /** 验证目标流水线历史未就绪时不开放编辑且就绪后的新编辑不被重置。 */
  it('p2文档先回来但历史未完成时不开放旧算子，完成后新编辑不会被重置', async () => {
    vi.mocked(modeling.getModelingPipeline).mockImplementation((id) =>
      Promise.resolve({ ...PIPELINE, id, name: id }),
    )
    /**
     * 结束目标流水线历史列表的模拟请求。
     * @param value 运行历史分页结果
     */
    let finish: (value: {
      items: []
      page: number
      size: number
      total: number
    }) => void = () => undefined
    vi.mocked(modeling.listModelingRuns).mockImplementation((id) =>
      id === 'p2'
        ? new Promise((resolve) => {
            finish = resolve
          })
        : Promise.resolve({ items: [], page: 1, size: 50, total: 0 }),
    )
    const { router, wrapper } = await open('/modeling/pipelines/p1', false)
    await router.push('/modeling/pipelines/p2')
    await flushPromises()
    const palette = wrapper.find('.dt-ml-palette__item')
    const wasEditable = palette.exists()
    if (wasEditable) {
      await dragOperator(wrapper)
      expect(wrapper.findAll('.dt-ml-node')).toHaveLength(1)
    }
    finish({ items: [], page: 1, size: 50, total: 0 })
    await flushPromises()
    expect(wasEditable).toBe(false)
    await dragOperator(wrapper)
    expect(wrapper.findAll('.dt-ml-node')).toHaveLength(1)
  })

  /** 验证带运行参数初始加载未完成时卸载页面不再发起历史恢复。 */
  it('带run_id的初始加载未完成就卸载，不再发起历史恢复', async () => {
    /**
     * 结束模拟运行历史列表请求。
     * @param value 运行历史分页结果
     */
    let finish: (value: {
      items: []
      page: number
      size: number
      total: number
    }) => void = () => undefined
    vi.mocked(modeling.listModelingRuns).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const getRun = vi.spyOn(modeling, 'getModelingRun').mockResolvedValue(RUN)
    const { wrapper } = await open('/modeling/pipelines/p1?run_id=r1', false)
    wrapper.unmount()
    finish({ items: [], page: 1, size: 50, total: 0 })
    await flushPromises()
    expect(getRun).not.toHaveBeenCalled()
  })

  /** 验证切换流水线后旧流水线在途历史恢复响应不污染新画布。 */
  it('p1历史恢复已在飞时切p2，迟到结果不恢复旧运行', async () => {
    vi.mocked(modeling.getModelingPipeline).mockImplementation((id) =>
      Promise.resolve({ ...PIPELINE, id, name: id }),
    )
    /**
     * 结束旧流水线在途运行详情请求。
     * @param value 运行详情结果
     */
    let finish: (value: ModelingRun) => void = () => undefined
    vi.spyOn(modeling, 'getModelingRun').mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const { router, wrapper } = await open(
      '/modeling/pipelines/p1?run_id=r1',
      false,
    )
    await router.push('/modeling/pipelines/p2')
    await flushPromises()
    finish(RUN)
    await flushPromises()
    expect(wrapper.text()).not.toContain('取消训练')
    expect(wrapper.text()).toContain('p2')
  })

  /** 验证归属其他流水线的运行 ID 不会被恢复到当前画布。 */
  it('其它流水线的run_id不会恢复到当前画布', async () => {
    vi.spyOn(modeling, 'getModelingRun').mockResolvedValue({
      ...RUN,
      pipeline_id: 'p2',
    })
    const { wrapper } = await open('/modeling/pipelines/p1?run_id=r2', false)
    await flushPromises()
    expect(wrapper.text()).not.toContain('取消训练')
  })

  /** 验证旧流水线启动请求的迟到回执不在新流水线触发恢复或轮询。 */
  it('已发起p1运行的迟到回执不在p2恢复旧运行或轮询', async () => {
    vi.mocked(modeling.getModelingPipeline).mockImplementation((id) =>
      Promise.resolve({ ...PIPELINE, id, name: id }),
    )
    vi.spyOn(modeling, 'updateModelingPipeline').mockImplementation(
      (id, patch) =>
        Promise.resolve({
          ...PIPELINE,
          id,
          graph: patch.graph ?? PIPELINE.graph,
        }),
    )
    /**
     * 结束旧流水线启动运行请求。
     * @param value 启动返回的运行记录
     */
    let finish: (value: ModelingRun) => void = () => undefined
    vi.spyOn(modeling, 'startModelingRun').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const getRun = vi.spyOn(modeling, 'getModelingRun').mockResolvedValue(RUN)
    const { router, wrapper } = await open()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '开始训练')
      ?.trigger('click')
    await flushPromises()
    await router.push('/modeling/pipelines/p2')
    await flushPromises()
    finish(RUN)
    await flushPromises()
    expect(wrapper.text()).toContain('p2')
    expect(wrapper.text()).not.toContain('取消训练')
    expect(getRun).not.toHaveBeenCalled()
  })

  /** 验证旧流水线运行前保存迟到时不污染新流水线且允许新流水线正常保存。 */
  it('p1运行保存迟到不污染p2，也不启动p2；p2仍可保存自己的新图', async () => {
    vi.mocked(modeling.getModelingPipeline).mockImplementation((id) =>
      Promise.resolve({ ...PIPELINE, id, name: id }),
    )
    /**
     * 结束旧流水线运行前保存请求。
     * @param value 保存返回的流水线文档
     */
    let finish: (value: ModelingPipeline) => void = () => undefined
    const update = vi
      .spyOn(modeling, 'updateModelingPipeline')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      )
    const start = vi.spyOn(modeling, 'startModelingRun').mockResolvedValue(RUN)
    const { router, wrapper } = await open()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '开始训练')
      ?.trigger('click')
    const switching = router.push('/modeling/pipelines/p2')
    await flushPromises()
    useConfirm().resolve(true)
    await switching
    await flushPromises()
    await dragOperator(wrapper)
    vi.mocked(modeling.validateModelingGraph).mockClear()
    finish({
      ...PIPELINE,
      graph: update.mock.calls[0]?.[1].graph ?? PIPELINE.graph,
    })
    await flushPromises()
    expect(wrapper.text()).toContain('p2')
    expect(wrapper.findAll('.dt-ml-node')).toHaveLength(1)
    expect(start).not.toHaveBeenCalled()
    expect(modeling.validateModelingGraph).not.toHaveBeenCalled()
    update.mockImplementationOnce((id, patch) =>
      Promise.resolve({
        ...PIPELINE,
        id,
        name: id,
        graph: patch.graph ?? PIPELINE.graph,
      }),
    )
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '保存')
      ?.trigger('click')
    await flushPromises()
    expect(update.mock.calls[1]?.[0]).toBe('p2')
    expect(update.mock.calls[1]?.[1].graph?.nodes).toHaveLength(1)
  })

  /** 验证运行保存尚未返回时确认离开，迟到响应不再校验、启动或拉取历史。 */
  it('运行保存未返回时确认离开，迟到保存不校验、不起运行、不拉历史', async () => {
    /**
     * 结束离开前未完成的保存请求。
     * @param value 保存返回的流水线文档
     */
    let finish: (value: ModelingPipeline) => void = () => undefined
    const update = vi
      .spyOn(modeling, 'updateModelingPipeline')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      )
    const start = vi.spyOn(modeling, 'startModelingRun').mockResolvedValue(RUN)
    const { router, wrapper } = await open()
    vi.mocked(modeling.validateModelingGraph).mockClear()
    vi.mocked(modeling.listModelingRuns).mockClear()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '开始训练')
      ?.trigger('click')
    const leaving = router.push('/workbench')
    await flushPromises()
    useConfirm().resolve(true)
    await leaving
    await flushPromises()
    finish({
      ...PIPELINE,
      graph: update.mock.calls[0]?.[1].graph ?? PIPELINE.graph,
    })
    await flushPromises()
    expect(modeling.validateModelingGraph).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    expect(modeling.listModelingRuns).not.toHaveBeenCalled()
  })

  /** 验证同组件切换流水线先弹窗确认，取消保留原草稿且确认后仅加载新图。 */
  it('同组件切流水线先确认，取消保留p1草稿，确认后只加载p2', async () => {
    const get = vi
      .mocked(modeling.getModelingPipeline)
      .mockImplementation((id) =>
        Promise.resolve({ ...PIPELINE, id, name: id }),
      )
    const { router, wrapper } = await open()
    const cancelled = router.push('/modeling/pipelines/p2')
    await flushPromises()
    expect(useConfirm().pending.value?.message).toContain('未保存')
    useConfirm().resolve(false)
    await cancelled
    expect(router.currentRoute.value.params['pipelineId']).toBe('p1')
    expect(wrapper.findAll('.dt-ml-node')).toHaveLength(1)
    expect(get).toHaveBeenCalledTimes(1)
    const confirmed = router.push('/modeling/pipelines/p2')
    await flushPromises()
    useConfirm().resolve(true)
    await confirmed
    await flushPromises()
    expect(get).toHaveBeenLastCalledWith('p2', expect.any(AbortSignal))
    expect(wrapper.text()).toContain('p2')
    expect(wrapper.findAll('.dt-ml-node')).toHaveLength(0)
  })

  /** 验证浏览器返回取消保留草稿、刷新仅脏态拦截且卸载后清除监听。 */
  it('浏览器返回取消保留草稿，刷新仅脏时拦截，卸载清除监听', async () => {
    const { router, wrapper } = await open()
    const dirtyUnload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(dirtyUnload)
    expect(dirtyUnload.defaultPrevented).toBe(true)
    router.back()
    await flushPromises()
    expect(useConfirm().pending.value).not.toBeNull()
    useConfirm().resolve(false)
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/modeling/pipelines/p1')
    expect(wrapper.findAll('.dt-ml-node')).toHaveLength(1)
    await wrapper.find('button[aria-label="撤销"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.dt-ml-node')).toHaveLength(0)
    const cleanUnload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(cleanUnload)
    expect(cleanUnload.defaultPrevented).toBe(false)
    await router.push('/workbench')
    expect(useConfirm().pending.value).toBeNull()
    await flushPromises()
    const afterLeave = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(afterLeave)
    expect(afterLeave.defaultPrevented).toBe(false)
  })

  /** 验证无并发保存时离开脏画布仍会确认，取消保留图且确认后才跳转。 */
  it('无需保存竞态也会询问；取消保持图和保存按钮，确认才离开', async () => {
    const { router, wrapper } = await open()
    const leaving = router.push('/workbench')
    await flushPromises()
    expect(useConfirm().pending.value?.message).toContain('未保存')
    expect(router.currentRoute.value.path).toBe('/modeling/pipelines/p1')
    useConfirm().resolve(false)
    await leaving
    await flushPromises()
    expect(wrapper.findAll('.dt-ml-node')).toHaveLength(1)
    expect(
      wrapper
        .findAll('button')
        .find((button) => button.text() === '保存')
        ?.attributes('disabled'),
    ).toBeUndefined()
    const confirmed = router.push('/workbench')
    await flushPromises()
    useConfirm().resolve(true)
    await confirmed
    expect(router.currentRoute.value.path).toBe('/workbench')
  })
})
