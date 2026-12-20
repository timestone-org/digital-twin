/** @fileoverview 部署配额校验、运行对比防重发、画布手势清理、轮询容错、重嵌任务回调、会话回放重试与运行进度夹紧验证。 */
import type {
  CursorPage,
  KnowledgeReembeddingJob,
  ModelingRun,
  ModelingRunSummary,
} from '@dt/contracts'
import { DtButton, DtNumberInput, DtSelect } from '@dt/ui'
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KeepAlive, defineComponent, h, provide, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'

import * as knowledgeChatApi from '@/api/knowledgeChat'
import * as reembeddingApi from '@/api/knowledgeReembedding'
import * as modelingApi from '@/api/modeling'
import * as modelingCopilotApi from '@/api/modelingCopilot'
import { useCursorPages } from '@/composables/useCursorPages'
import { WORKSPACE_PAGE_KEY } from '@/features/workspace/context'
import { useReembeddingTask } from '@/pages/Knowledge/scripts/useReembeddingTask'
import { select } from '@/pages/KnowledgeChat/scripts/knowledgeChatActions'
import { createState } from '@/pages/KnowledgeChat/scripts/knowledgeChatState'
import RunHistory from '@/pages/Modeling/Canvas/components/RunHistory.vue'
import { progressOf } from '@/pages/Modeling/Canvas/scripts/runProgress'
import { useCanvasPointer } from '@/pages/Modeling/Canvas/scripts/useCanvasPointer'
import ModelingRunsPage from '@/pages/Modeling/Runs/index.vue'
import DeploymentFormDialog from '@/pages/Modeling/Services/components/DeploymentFormDialog.vue'
import { deployment } from '@/testing/modelingTemplateFixtures'

const STAMP = '2026-01-01T00:00:00Z' // 固定测试时间戳

/**
 * 构造建模运行摘要测试夹具。
 * @param id 运行记录标识
 * @param over 需覆盖的摘要字段
 */
function runSummary(
  id: string,
  over: Partial<ModelingRunSummary> = {},
): ModelingRunSummary {
  return {
    id,
    pipeline_id: 'p1',
    pipeline_name: '测试工作流',
    status: 'succeeded',
    trigger: 'manual',
    started_at: STAMP,
    finished_at: STAMP,
    duration_ms: 1000,
    row_count: 10,
    is_source_truncated: false,
    is_keeping_frames: false,
    error_text: null,
    created_by_name: 'admin',
    created_at: STAMP,
    ...over,
  }
}

/**
 * 构造完整建模运行详情测试夹具。
 * @param id 运行记录标识
 * @param over 需覆盖的详情字段
 */
function fullRun(id: string, over: Partial<ModelingRun> = {}): ModelingRun {
  return {
    ...runSummary(id),
    graph: {
      format_version: '1',
      nodes: [
        {
          id: 'n1',
          operator: 'source',
          alias: '数据源',
          config: {},
          position: { left: 0, top: 0 },
        },
        {
          id: 'n2',
          operator: 'evaluate',
          alias: '评估',
          config: {},
          position: { left: 200, top: 0 },
        },
      ],
      edges: [],
    },
    nodes: [],
    ...over,
  }
}

/**
 * 构造知识库重嵌任务测试夹具。
 * @param id 任务标识
 * @param status 任务状态
 */
function reembeddingJob(
  id: string,
  status: KnowledgeReembeddingJob['status'],
): KnowledgeReembeddingJob {
  return {
    id,
    base_id: 'kb-1',
    status,
    target_model: 'bge-m3',
    target_dimensions: 1024,
    total_chunks: 10,
    completed_chunks: status === 'succeeded' ? 10 : 3,
    created_at: STAMP,
    finished_at: status === 'succeeded' ? STAMP : null,
    error_message: null,
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** 验证部署表单在配额输入为空时阻止提交并提示校验错误。 */
describe('BUG-277: DeploymentFormDialog 阻止清空配额后静默提交 undefined', () => {
  /** 验证清空任一配额会显示范围错误并禁用保存，恢复有效值后允许提交。 */
  it('清空任一配额输入框时显示校验错误并禁用保存按钮，恢复有效值后可提交', async () => {
    vi.spyOn(modelingApi, 'getModelingVersion').mockResolvedValue({
      id: deployment.model_version_id,
      pipeline_id: 'p1',
      run_id: 'r1',
      version: 1,
      name: 'v1',
      algo: 'linear_regression',
      task: 'regression',
      is_servable: true,
      serving_channel: 'json',
      unservable_reason: null,
      feature_keys: ['x'],
      target_key: 'y',
      created_by_name: null,
      created_at: STAMP,
      signature: {},
      metrics: {},
      fingerprint: {},
      description: null,
    })
    vi.spyOn(modelingApi, 'listModelingVersions').mockResolvedValue({
      items: [],
      page: 1,
      size: 20,
      total: 0,
    })

    const wrapper = mount(DeploymentFormDialog, {
      props: { deployment, isBusy: false },
      attachTo: document.body,
      global: { stubs: { Teleport: false } },
    })
    await flushPromises()

    const numInputs = wrapper.findAllComponents(DtNumberInput)
    expect(numInputs).toHaveLength(2)

    numInputs[0]?.vm.$emit('update:modelValue', undefined)
    await flushPromises()
    expect(numInputs[0]?.props('error')).toContain('1 至 1000')

    /** 查找正文中的保存按钮包装器。 */
    const saveBtn = () =>
      new DOMWrapper(document.body)
        .findAll('button')
        .find((btn) => btn.text() === '保存')
    expect(saveBtn()?.attributes('disabled')).toBeDefined()
    await saveBtn()?.trigger('click')
    expect(wrapper.emitted('submit')).toBeUndefined()

    numInputs[0]?.vm.$emit('update:modelValue', 200)
    numInputs[1]?.vm.$emit('update:modelValue', undefined)
    await flushPromises()
    expect(numInputs[1]?.props('error')).toContain('1 至 6000')
    expect(saveBtn()?.attributes('disabled')).toBeDefined()

    numInputs[1]?.vm.$emit('update:modelValue', 300)
    await flushPromises()
    expect(saveBtn()?.attributes('disabled')).toBeUndefined()
    await saveBtn()?.trigger('click')
    expect(wrapper.emitted('submit')?.[0]?.[0]).toMatchObject({
      max_rows_per_call: 200,
      rate_limit_per_minute: 300,
    })
    wrapper.unmount()
  })
})

/** 验证运行对比面板的首开请求去重、同运行清理与取消复位行为。 */
describe('BUG-278: RunHistory 对比面板首开不重发，同运行与取消不留陈旧结果或卡死加载态', () => {
  /** 验证首开仅拉取一次对比数据，切换同运行与取消请求均正确清理状态。 */
  it('首开仅拉取一次，切到 base===cand 清理结论并解除加载态，收起再开不卡加载态', async () => {
    const getRunSpy = vi
      .spyOn(modelingApi, 'getModelingRun')
      .mockImplementation((id) => Promise.resolve(fullRun(id)))
    vi.spyOn(modelingCopilotApi, 'getWorkflowRunEvidence').mockImplementation(
      (runId) =>
        Promise.resolve({
          run_id: runId,
          pipeline_id: 'p1',
          status: 'succeeded',
          row_count: 10,
          is_source_truncated: false,
          steps: [],
        }),
    )

    const wrapper = mount(RunHistory, {
      props: {
        runs: [runSummary('r2'), runSummary('r1')],
        currentId: 'r2',
      },
    })

    await wrapper.getComponent(DtButton).trigger('click')
    await flushPromises()
    expect(getRunSpy).toHaveBeenCalledTimes(2)

    const selects = wrapper.findAllComponents(DtSelect)
    selects[0]?.vm.$emit('update:modelValue', 'r2')
    await flushPromises()
    expect(getRunSpy).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).not.toContain('正在读取对比数据')

    const deferred: Array<() => void> = []
    getRunSpy.mockImplementationOnce(
      (id) =>
        new Promise((resolve) => {
          deferred.push(() => resolve(fullRun(id)))
        }),
    )
    selects[0]?.vm.$emit('update:modelValue', 'r1')
    await flushPromises()
    await wrapper.getComponent(DtButton).trigger('click')
    await flushPromises()
    deferred[0]?.()
    await flushPromises()
    expect(wrapper.find('.dt-ml-runs__compare').exists()).toBe(false)
    wrapper.unmount()
  })
})

/** 验证画布指针交互在取消、失焦与组件失活时的手势收尾与监听移除。 */
describe('BUG-279 & BUG-295: Modeling/Canvas useCanvasPointer 处理 pointercancel、blur 与 KeepAlive 失活', () => {
  /** 验证指针取消与页面失活均能终止拖拽并移除全局移动监听。 */
  it('pointercancel、blur 及 KeepAlive 失活均收尾手势并摘除 window 指针监听', async () => {
    const onDragMove = vi.fn()
    const onDragEnd = vi.fn()
    const show = ref(true)
    const active = ref(true)
    let api!: ReturnType<typeof useCanvasPointer>

    const Inner = defineComponent({
      /** 注册画布指针交互组合式逻辑。 */
      setup() {
        api = useCanvasPointer((left, top) => ({ left, top }), {
          onPan: vi.fn(),
          onDragMove,
          onDragEnd,
          onMarquee: vi.fn(),
          onWire: vi.fn(),
        })
        return () => h('div')
      },
    })
    const Host = defineComponent({
      /** 提供工作区激活状态并包裹缓存子树。 */
      setup() {
        provide(WORKSPACE_PAGE_KEY, { key: 'ml', active, cached: true })
        return () => h(KeepAlive, null, () => (show.value ? h(Inner) : null))
      },
    })
    const wrapper = mount(Host)

    /**
     * 构造指定类型与坐标的指针事件。
     * @param type 事件名称
     * @param clientX 视口横坐标
     * @param clientY 视口纵坐标
     */
    const ptr = (type: string, clientX: number, clientY: number) =>
      new PointerEvent(type, { clientX, clientY })

    api.startDrag(ptr('pointerdown', 10, 10), ['n1'])
    window.dispatchEvent(ptr('pointermove', 30, 40))
    expect(api.gesture.value.kind).toBe('dragging')
    window.dispatchEvent(ptr('pointercancel', 30, 40))
    expect(api.gesture.value.kind).toBe('idle')
    expect(onDragEnd).toHaveBeenCalledTimes(1)
    onDragMove.mockClear()
    window.dispatchEvent(ptr('pointermove', 90, 90))
    expect(onDragMove).not.toHaveBeenCalled()

    api.startDrag(ptr('pointerdown', 10, 10), ['n1'])
    window.dispatchEvent(ptr('pointermove', 25, 25))
    show.value = false
    await flushPromises()
    expect(api.gesture.value.kind).toBe('idle')
    onDragMove.mockClear()
    window.dispatchEvent(ptr('pointermove', 120, 120))
    expect(onDragMove).not.toHaveBeenCalled()

    show.value = true
    await flushPromises()
    api.startDrag(ptr('pointerdown', 10, 10), ['n1'])
    window.dispatchEvent(ptr('pointermove', 25, 25))
    active.value = false
    await flushPromises()
    expect(api.gesture.value.kind).toBe('idle')
    wrapper.unmount()
  })
})

/** 验证游标分页与运行历史页在后台轮询瞬时失败时保留既有列表。 */
describe('BUG-281: Runs 后台轮询与 useCursorPages 瞬时失败保留列表', () => {
  /** 验证后台刷新失败时保留现有条目并在后续成功后无缝更新。 */
  it('background 刷新报错时保留已有条目，下一次轮询成功后无缝更新', async () => {
    const fetcher = vi
      .fn<
        (
          after: string | null,
          signal: AbortSignal,
        ) => Promise<CursorPage<string>>
      >()
      .mockResolvedValueOnce({
        items: ['r-running'],
        next: 'c1',
        has_more: true,
      })
      .mockRejectedValueOnce(new Error('network blip'))
      .mockResolvedValueOnce({ items: ['r-done'], next: null, has_more: false })
    const pages = useCursorPages(fetcher, (err) =>
      err instanceof Error ? err.message : 'err',
    )

    await pages.reload()
    expect(pages.items.value).toEqual(['r-running'])

    await pages.refresh({ background: true })
    expect(pages.loading.value).toBe(false)
    expect(pages.problem.value).toBe('network blip')
    expect(pages.items.value).toEqual(['r-running'])
    expect(pages.hasNext.value).toBe(true)

    await pages.refresh({ background: true })
    expect(pages.problem.value).toBeNull()
    expect(pages.items.value).toEqual(['r-done'])
  })

  /** 验证存在活跃任务时定时轮询，并在任务完成后停止轮询。 */
  it('Modeling/Runs 页面存在运行中任务时后台轮询，瞬时失败后不清空并可自动恢复', async () => {
    vi.useFakeTimers()
    const listSpy = vi
      .spyOn(modelingApi, 'listModelingRunHistory')
      .mockResolvedValueOnce({
        items: [runSummary('r-active', { status: 'running' })],
        next: null,
        has_more: false,
      })
      .mockRejectedValueOnce(new Error('transient timeout'))
      .mockResolvedValueOnce({
        items: [runSummary('r-active', { status: 'succeeded' })],
        next: null,
        has_more: false,
      })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/modeling/runs', component: ModelingRunsPage }],
    })
    await router.push('/modeling/runs')
    await router.isReady()

    const wrapper = mount(ModelingRunsPage, {
      global: {
        plugins: [router],
        stubs: {
          AppShell: { template: '<div><slot /></div>' },
          RunTable: true,
          RunWorkflowPicker: true,
          ModelingBatchBar: true,
          DtPagination: true,
        },
      },
    })
    await flushPromises()
    expect(listSpy).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(5000)
    await flushPromises()
    expect(listSpy).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(5000)
    await flushPromises()
    expect(listSpy).toHaveBeenCalledTimes(3)

    await vi.advanceTimersByTimeAsync(10000)
    await flushPromises()
    expect(listSpy).toHaveBeenCalledTimes(3)
    wrapper.unmount()
  })
})

/** 验证重嵌任务组合式逻辑仅在后续状态完成时触发发布回调。 */
describe('BUG-282: useReembeddingTask 首次加载历史成功任务不误触发 onPublished', () => {
  /** 验证初次加载已完成任务不触发回调，后续刷新新任务完成时触发一次。 */
  it('挂载读到历史 succeeded 不回调 onPublished，仅后续状态推进到 succeeded 时回调', async () => {
    const onPublished = vi.fn()
    const latestSpy = vi
      .spyOn(reembeddingApi, 'latestReembedding')
      .mockResolvedValueOnce(reembeddingJob('job-old', 'succeeded'))
      .mockResolvedValueOnce(reembeddingJob('job-new', 'succeeded'))

    let api!: ReturnType<typeof useReembeddingTask>
    const Host = defineComponent({
      /** 初始化重嵌任务状态监听。 */
      setup() {
        api = useReembeddingTask('kb-1', onPublished)
        return () => h('div')
      },
    })
    const wrapper = mount(Host)
    await flushPromises()

    expect(api.job.value?.id).toBe('job-old')
    expect(onPublished).not.toHaveBeenCalled()

    await api.refresh()
    expect(latestSpy).toHaveBeenCalledTimes(2)
    expect(api.job.value?.id).toBe('job-new')
    expect(onPublished).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})

/** 验证知识库对话会话历史回放失败后支持重试选择同一会话。 */
describe('BUG-283: KnowledgeChat 会话历史回放失败后允许再次点击同一会话重试', () => {
  /** 验证回放失败置位失败状态后允许再次加载同一会话，成功后恢复防重。 */
  it('回放失败置位 hasReplayFailed，再次 select 同一会话会重新请求 readSession', async () => {
    const readSpy = vi
      .spyOn(knowledgeChatApi, 'readSession')
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({
        id: 's1',
        user_id: 'u1',
        title: '测试会话',
        base_scope: null,
        is_archived: false,
        row_version: 1,
        last_error: null,
        created_at: STAMP,
        updated_at: STAMP,
        messages: [],
      })

    const note = vi.fn()
    const restore = vi.fn()
    const state = createState({
      entries: ref([]),
      isRunning: ref(false),
      isAsking: ref(false),
      send: vi.fn(),
      stop: vi.fn(),
      clear: vi.fn(),
      restore,
      answerAsk: vi.fn(),
      note,
    })

    await select(state, 's1')
    expect(readSpy).toHaveBeenCalledTimes(1)
    expect(state.hasReplayFailed.value).toBe(true)
    expect(note).toHaveBeenCalledTimes(1)

    await select(state, 's1')
    expect(readSpy).toHaveBeenCalledTimes(2)
    expect(state.hasReplayFailed.value).toBe(false)
    expect(restore).toHaveBeenCalledTimes(1)

    await select(state, 's1')
    expect(readSpy).toHaveBeenCalledTimes(2)
  })
})

/** 验证运行进度文案按图节点总数计算并夹紧节点序号范围。 */
describe('BUG-284: progressOf 使用图节点总数并夹紧当前序号', () => {
  /** 验证空图不输出非法分数且全部节点完成时序号不超过节点总数。 */
  it('空节点图不出现 1/0，全部节点落定时夹紧到 N/N 而不显示 N+1/N', () => {
    const now = new Date('2026-01-01T00:01:05Z')
    expect(
      progressOf(
        fullRun('r0', {
          status: 'running',
          graph: { format_version: '1', nodes: [], edges: [] },
          nodes: [],
        }),
        now,
      ),
    ).toBe('运行中 · 已用 1m05s')

    expect(
      progressOf(
        fullRun('r1', {
          status: 'running',
          nodes: [],
        }),
        now,
      ),
    ).toBe('第 1/2 个节点 · 已用 1m05s')

    expect(
      progressOf(
        fullRun('r2', {
          status: 'running',
          nodes: [
            {
              node_id: 'n1',
              operator: 'source',
              alias: '数据源',
              ordinal: 0,
              status: 'succeeded',
              duration_ms: 100,
              has_preview: false,
              error_text: null,
            },
            {
              node_id: 'n2',
              operator: 'evaluate',
              alias: '评估',
              ordinal: 1,
              status: 'succeeded',
              duration_ms: 100,
              has_preview: false,
              error_text: null,
            },
          ],
        }),
        now,
      ),
    ).toBe('第 2/2 个节点 · 已用 1m05s')
  })
})
