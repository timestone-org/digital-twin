/** @fileoverview 训练记录取消与自动轮询、独立运行对比、在线试算表单与接入代码复制守卫用例。 */
import { PERMISSION_CODES } from '@dt/contracts'
import type {
  ModelingRun,
  ModelingRunSummary,
  OpenModelSignature,
  WorkflowRunEvidence,
} from '@dt/contracts'
import { useConfirm } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as clipboard from '@/utils/clipboard'
import * as hierarchy from '@/api/hierarchy'
import * as modeling from '@/api/modeling'
import * as copilotApi from '@/api/modelingCopilot'
import * as servingApi from '@/api/modelingServing'
import RunHistory from '@/pages/Modeling/Canvas/components/RunHistory.vue'
import RunsPage from '@/pages/Modeling/Runs/index.vue'
import DeploymentAccessDrawer from '@/pages/Modeling/Services/components/DeploymentAccessDrawer.vue'
import DeploymentTrial from '@/pages/Modeling/Services/components/DeploymentTrial.vue'
import { useAuthStore } from '@/stores/auth'
import { deployment } from '@/testing/modelingTemplateFixtures'

vi.mock('vue-router', async () => {
  const { reactive } = await import('vue')
  const route = reactive<{
    path: string
    query: Record<string, string | string[] | null>
  }>({ path: '/modeling/runs', query: {} })
  return {
    useRoute: () => route,
    useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
    RouterLink: { template: '<a><slot /></a>' },
  }
})

const STAMP = '2026-10-01T00:00:00Z' // 测试用固定 UTC 时间戳

/**
 * 构造指定 ID 与状态的训练记录摘要夹具。
 * @param id 训练记录 ID
 * @param status 训练记录状态
 */
function makeSummary(
  id: string,
  status: ModelingRunSummary['status'] = 'succeeded',
): ModelingRunSummary {
  return {
    id,
    pipeline_id: 'p1',
    pipeline_name: '能耗预测',
    status,
    trigger: 'manual',
    started_at: STAMP,
    finished_at: status === 'succeeded' ? STAMP : null,
    duration_ms: status === 'succeeded' ? 1200 : null,
    row_count: 100,
    is_source_truncated: false,
    is_keeping_frames: false,
    error_text: null,
    created_by_name: '分析员',
    created_at: STAMP,
    published_version_id: null,
    publication_status: 'not_requested',
    publication_error: null,
    auto_publish: false,
  }
}

// 测试账号拥有的建模权限码列表
const ALLOWED_PERMS: readonly string[] = [
  PERMISSION_CODES.modelingView,
  PERMISSION_CODES.modelingRun,
  PERMISSION_CODES.modelingPublish,
]

beforeEach(() => {
  setActivePinia(createPinia())
  vi.spyOn(useAuthStore(), 'can').mockImplementation((codes) =>
    codes.every((code) => ALLOWED_PERMS.includes(code)),
  )
})

afterEach(() => {
  useConfirm().resolve(false)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** 验证训练记录支持单条取消与活跃状态自动轮询。 */
describe('训练记录单条取消与活跃轮询', () => {
  /** 验证运行中记录可发起取消并按周期自动刷新列表。 */
  it('运行中记录支持单条取消，并定时自动刷新活跃运行状态', async () => {
    vi.useFakeTimers()
    vi.spyOn(hierarchy, 'capabilities').mockRejectedValue(new Error('off'))
    vi.spyOn(modeling, 'listModelingPipelines').mockResolvedValue({
      items: [],
      page: 1,
      size: 20,
      total: 0,
    })
    const active = makeSummary('run-active', 'running')
    const listSpy = vi
      .spyOn(modeling, 'listModelingRunHistory')
      .mockResolvedValue({
        items: [active],
        next: null,
        has_more: false,
      })
    const cancelSpy = vi
      .spyOn(modeling, 'cancelModelingRun')
      .mockResolvedValue({
        ...active,
        status: 'cancelling',
        graph: { format_version: '1.0', nodes: [], edges: [] },
        nodes: [],
      })

    const wrapper = mount(RunsPage, { global: { stubs: { Teleport: true } } })
    await flushPromises()
    expect(listSpy).toHaveBeenCalledTimes(1)

    await wrapper.get('button[aria-label="训练记录更多操作"]').trigger('click')
    await flushPromises()
    const cancelItem = wrapper
      .findAll('[role="menuitem"]')
      .find((el) => el.text().includes('取消训练'))
    expect(cancelItem).toBeDefined()
    await cancelItem?.trigger('click')
    expect(useConfirm().pending.value).toMatchObject({
      title: '取消训练',
      danger: true,
    })
    useConfirm().resolve(true)
    await flushPromises()
    expect(cancelSpy).toHaveBeenCalledWith('run-active')

    await vi.advanceTimersByTimeAsync(5000)
    await flushPromises()
    expect(listSpy.mock.calls.length).toBeGreaterThanOrEqual(3)

    wrapper.unmount()
  })

  /** 验证单条取消训练在用户拒绝确认时不发起取消请求。 */
  it('单条取消训练拒绝确认时不发起取消请求', async () => {
    vi.spyOn(hierarchy, 'capabilities').mockRejectedValue(new Error('off'))
    vi.spyOn(modeling, 'listModelingPipelines').mockResolvedValue({
      items: [],
      page: 1,
      size: 20,
      total: 0,
    })
    const active = makeSummary('run-active', 'running')
    vi.spyOn(modeling, 'listModelingRunHistory').mockResolvedValue({
      items: [active],
      next: null,
      has_more: false,
    })
    const cancelSpy = vi.spyOn(modeling, 'cancelModelingRun')

    const wrapper = mount(RunsPage, { global: { stubs: { Teleport: true } } })
    await flushPromises()

    await wrapper.get('button[aria-label="训练记录更多操作"]').trigger('click')
    await flushPromises()
    const cancelItem = wrapper
      .findAll('[role="menuitem"]')
      .find((el) => el.text().includes('取消训练'))
    await cancelItem?.trigger('click')
    expect(useConfirm().pending.value).toMatchObject({
      title: '取消训练',
      danger: true,
    })
    useConfirm().resolve(false)
    await flushPromises()
    expect(cancelSpy).not.toHaveBeenCalled()

    wrapper.unmount()
  })
})

/** 验证训练历史独立对比两次成功运行的能力。 */
describe('训练历史独立对比两次运行', () => {
  /** 验证不依赖助手弹窗即可比较两次运行的评估指标变化。 */
  it('不依赖 AI 助手弹窗即可选择两次成功运行并对比评估指标变化', async () => {
    const graph = {
      format_version: '1.0',
      nodes: [
        {
          id: 'src',
          operator: 'ledger_source',
          alias: '',
          config: { table_code: 'energy' },
          position: { left: 0, top: 0 },
        },
        {
          id: 'split',
          operator: 'split_dataset',
          alias: '',
          config: { target_column: 'y' },
          position: { left: 100, top: 0 },
        },
        {
          id: 'eval',
          operator: 'regression_metrics',
          alias: '评估',
          config: {},
          position: { left: 200, top: 0 },
        },
      ],
      edges: [
        {
          id: 'e1',
          from_node: 'src',
          from_port: 'frame',
          to_node: 'split',
          to_port: 'frame',
        },
        {
          id: 'e2',
          from_node: 'split',
          from_port: 'test',
          to_node: 'eval',
          to_port: 'scored',
        },
      ],
    }
    const sampleKey = 'a'.repeat(64)
    /**
     * 构造指定 ID 的训练详情测试数据。
     * @param id 训练记录 ID
     */
    const runDetail = (id: string): ModelingRun => ({
      ...makeSummary(id),
      graph,
      nodes: [],
    })
    /**
     * 构造指定 ID 与 RMSE 指标的运行证据测试数据。
     * @param id 训练记录 ID
     * @param rmse 均方根误差指标值
     */
    const evidenceOf = (id: string, rmse: number): WorkflowRunEvidence => ({
      run_id: id,
      pipeline_id: 'p1',
      status: 'succeeded',
      row_count: 100,
      is_source_truncated: false,
      steps: [
        {
          node_id: 'eval',
          operator: 'regression_metrics',
          alias: '评估',
          ordinal: 2,
          status: 'succeeded',
          duration_ms: 10,
          has_preview: true,
          is_preview_truncated: false,
          is_metrics_truncated: false,
          failure_category: null,
          evaluation_sample_key: sampleKey,
          metrics: { 'metrics.rmse': rmse, 'metrics.test_rows': 20 },
        },
      ],
    })
    vi.spyOn(modeling, 'getModelingRun').mockImplementation((id) =>
      Promise.resolve(runDetail(id)),
    )
    vi.spyOn(copilotApi, 'getWorkflowRunEvidence').mockImplementation((id) =>
      Promise.resolve(evidenceOf(id, id === 'r1' ? 5.0 : 3.2)),
    )

    const wrapper = mount(RunHistory, {
      props: {
        runs: [makeSummary('r2'), makeSummary('r1')],
        currentId: 'r2',
      },
    })
    await wrapper.get('button[aria-label="对比两次训练"]').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('5')
    expect(wrapper.text()).toContain('3.2')
    expect(wrapper.text()).toContain('改善')
    wrapper.unmount()
  })
})

/** 验证部署试算结构化表单与接入代码一键复制。 */
describe('部署试算结构化填表与接入代码一键复制', () => {
  /** 验证结构化表单输入会同步更新请求 JSON 载荷。 */
  it('试算页提供按签名生成的结构化输入表单并同步更新 JSON 载荷', async () => {
    const signature: OpenModelSignature = {
      task: 'regression',
      invoke_url: '/api/v1/platform/open-models/energy-forecast:predict',
      timestamp_key: '__ts__',
      output: { task: 'regression' },
      inputs: [
        {
          key: 'temperature',
          label: '温度',
          unit: '℃',
          dtype: 'number',
          is_required: true,
        },
        {
          key: 'mode',
          label: '模式',
          unit: '',
          dtype: 'string',
          is_required: false,
        },
      ],
      requires_timestamp: true,
    }
    vi.spyOn(servingApi, 'getOpenModelSignature').mockResolvedValue(signature)
    vi.spyOn(servingApi, 'callOpenModel').mockResolvedValue({
      model: { code: deployment.code, version: 1 },
      predictions: [12.3],
      warnings: [],
    })

    const wrapper = mount(DeploymentTrial, { props: { deployment } })
    await flushPromises()

    await wrapper.get('input[aria-label="试算字段：温度"]').setValue('24.5')
    await wrapper.get('input[aria-label="试算字段：模式"]').setValue('eco')
    await wrapper
      .get('input[aria-label="试算字段：时间戳"]')
      .setValue('2026-10-30T00:00:00Z')

    const parsed = JSON.parse(
      wrapper.get<HTMLTextAreaElement>('textarea').element.value,
    ) as { rows: Record<string, unknown>[] }
    expect(parsed.rows[0]).toEqual({
      temperature: 24.5,
      mode: 'eco',
      __ts__: '2026-10-30T00:00:00Z',
    })
    wrapper.unmount()
  })

  /** 验证调用说明支持复制调用地址、cURL 与 Python 示例代码。 */
  it('部署调用说明提供接口地址与 cURL / Python 调用代码的一键复制', async () => {
    const copySpy = vi.spyOn(clipboard, 'copyText').mockResolvedValue(true)
    const wrapper = mount(DeploymentAccessDrawer, {
      props: {
        deployment,
        stats: [],
        isLoading: false,
        error: null,
      },
      global: { stubs: { Teleport: true, DeploymentTrial: true } },
    })

    await wrapper.get('button[aria-label="复制调用地址"]').trigger('click')
    expect(copySpy).toHaveBeenLastCalledWith(
      expect.stringContaining(
        `/api/v1/platform/open-models/${deployment.code}:predict`,
      ),
    )

    expect(wrapper.text()).toContain('curl -X POST')
    expect(wrapper.text()).toContain('requests.post')
    await wrapper.get('button[aria-label="复制 cURL 示例"]').trigger('click')
    expect(copySpy).toHaveBeenLastCalledWith(
      expect.stringContaining('curl -X POST'),
    )
    await wrapper.get('button[aria-label="复制 Python 示例"]').trigger('click')
    expect(copySpy).toHaveBeenLastCalledWith(
      expect.stringContaining('requests.post'),
    )

    wrapper.unmount()
  })
})
