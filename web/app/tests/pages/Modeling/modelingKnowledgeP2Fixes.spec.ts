/**
 * @fileoverview 回归测试：DeploymentFormDialog 配额必填校验（BUG-277）、RunHistory 对比防重发与状态复位（BUG-278）、
 * Modeling/Canvas 指针取消与 KeepAlive 清理（BUG-279/295）、Runs 后台轮询与瞬时失败保底（BUG-281）、
 * 重嵌任务首载不误触发发布（BUG-282）、知识库对话回放失败可重试（BUG-283）及运行进度上界夹紧（BUG-284）。
 */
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

const STAMP = '2026-01-01T00:00:00Z'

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

describe('BUG-277: DeploymentFormDialog 阻止清空配额后静默提交 undefined', () => {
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

describe('BUG-278: RunHistory 对比面板首开不重发，同运行与取消不留陈旧结果或卡死加载态', () => {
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
    // 仅拉取 r1 与 r2 各一次，共 2 次，不再重复触发 4 次
    expect(getRunSpy).toHaveBeenCalledTimes(2)

    // 把两个下拉改为同一运行：立刻清理旧对比结果且不再发请求
    const selects = wrapper.findAllComponents(DtSelect)
    selects[0]?.vm.$emit('update:modelValue', 'r2')
    await flushPromises()
    expect(getRunSpy).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).not.toContain('正在读取对比数据')

    // 切回不同运行并模拟在途时点击收起：加载态必须被清理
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

describe('BUG-279 & BUG-295: Modeling/Canvas useCanvasPointer 处理 pointercancel、blur 与 KeepAlive 失活', () => {
  it('pointercancel、blur 及 KeepAlive 失活均收尾手势并摘除 window 指针监听', async () => {
    const onDragMove = vi.fn()
    const onDragEnd = vi.fn()
    const show = ref(true)
    const active = ref(true)
    let api!: ReturnType<typeof useCanvasPointer>

    const Inner = defineComponent({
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
      setup() {
        provide(WORKSPACE_PAGE_KEY, { key: 'ml', active, cached: true })
        return () => h(KeepAlive, null, () => (show.value ? h(Inner) : null))
      },
    })
    const wrapper = mount(Host)

    const ptr = (type: string, clientX: number, clientY: number) =>
      new PointerEvent(type, { clientX, clientY })

    // pointercancel 结束拖拽并摘除 window 监听
    api.startDrag(ptr('pointerdown', 10, 10), ['n1'])
    window.dispatchEvent(ptr('pointermove', 30, 40))
    expect(api.gesture.value.kind).toBe('dragging')
    window.dispatchEvent(ptr('pointercancel', 30, 40))
    expect(api.gesture.value.kind).toBe('idle')
    expect(onDragEnd).toHaveBeenCalledTimes(1)
    onDragMove.mockClear()
    window.dispatchEvent(ptr('pointermove', 90, 90))
    expect(onDragMove).not.toHaveBeenCalled()

    // KeepAlive 停用结束拖拽并摘除监听
    api.startDrag(ptr('pointerdown', 10, 10), ['n1'])
    window.dispatchEvent(ptr('pointermove', 25, 25))
    show.value = false
    await flushPromises()
    expect(api.gesture.value.kind).toBe('idle')
    onDragMove.mockClear()
    window.dispatchEvent(ptr('pointermove', 120, 120))
    expect(onDragMove).not.toHaveBeenCalled()

    // 重新激活后通过页签 active=false 失活也能收尾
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

describe('BUG-281: Runs 后台轮询与 useCursorPages 瞬时失败保留列表', () => {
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

    // 瞬时报错后保留运行中列表，定时器继续触发直到自动恢复
    await vi.advanceTimersByTimeAsync(5000)
    await flushPromises()
    expect(listSpy).toHaveBeenCalledTimes(3)

    // 恢复为 succeeded 后不再存在活跃任务，停止继续轮询
    await vi.advanceTimersByTimeAsync(10000)
    await flushPromises()
    expect(listSpy).toHaveBeenCalledTimes(3)
    wrapper.unmount()
  })
})

describe('BUG-282: useReembeddingTask 首次加载历史成功任务不误触发 onPublished', () => {
  it('挂载读到历史 succeeded 不回调 onPublished，仅后续状态推进到 succeeded 时回调', async () => {
    const onPublished = vi.fn()
    const latestSpy = vi
      .spyOn(reembeddingApi, 'latestReembedding')
      .mockResolvedValueOnce(reembeddingJob('job-old', 'succeeded'))
      .mockResolvedValueOnce(reembeddingJob('job-new', 'succeeded'))

    let api!: ReturnType<typeof useReembeddingTask>
    const Host = defineComponent({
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

describe('BUG-283: KnowledgeChat 会话历史回放失败后允许再次点击同一会话重试', () => {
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

    // 再次点击同一会话：允许重试并成功恢复，随后第三次点击则防抖跳过
    await select(state, 's1')
    expect(readSpy).toHaveBeenCalledTimes(2)
    expect(state.hasReplayFailed.value).toBe(false)
    expect(restore).toHaveBeenCalledTimes(1)

    await select(state, 's1')
    expect(readSpy).toHaveBeenCalledTimes(2)
  })
})

describe('BUG-284: progressOf 使用图节点总数并夹紧当前序号', () => {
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
