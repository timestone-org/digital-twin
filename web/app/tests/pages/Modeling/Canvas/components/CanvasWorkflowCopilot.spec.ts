/**
 * @fileoverview 工作流画布助手入口测试，覆盖权限门控、图草稿应用与基准恢复、分析运行及弹窗事件转发。
 */
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PERMISSION_CODES,
  type AuthUser,
  type ModelingGraph,
  type ModelingRun,
} from '@dt/contracts'

import type * as DtUi from '@dt/ui'
import type { WorkflowCopilotHost } from '@/pages/Modeling/Canvas/scripts/workflowCopilotHost'
import { useAuthStore } from '@/stores/auth'

const toastSuccess = vi.fn()
const copilotFns = {
  messages: ref([]),
  phase: ref('idle'),
  error: ref(''),
  proposal: ref<unknown>(null),
  includeFeedback: ref(true),
  isLoading: ref(false),
  applyBlockReason: ref(''),
  requestBlockReason: ref(''),
  submit: vi.fn().mockResolvedValue(undefined),
  apply: vi.fn(),
  reset: vi.fn(),
  cancel: vi.fn(),
}
const optFns = {
  baseline: ref<{ run: ModelingRun } | null>(null),
  view: ref<{
    run: { steps: { id: string; canOpen: boolean }[] } | null
  }>({
    run: {
      steps: [
        { id: 'n1', canOpen: true },
        { id: 'n2', canOpen: false },
      ],
    },
  }),
  launch: vi.fn().mockResolvedValue(undefined),
  cancelRun: vi.fn().mockResolvedValue(undefined),
  analyze: vi.fn().mockResolvedValue(undefined),
  retryResults: vi.fn().mockResolvedValue(undefined),
  pinBaseline: vi.fn(),
  selectMetric: vi.fn(),
  restoreBaseline: vi.fn(),
  reset: vi.fn(),
}
let capturedApply: ((next: ModelingGraph) => void) | null = null
let capturedOptOpts: {
  source: () => WorkflowCopilotHost
  isOpen: () => boolean
  canRun: () => boolean
  editBlockReason: () => string
  isAnalyzing: () => boolean
  onAnalyze: (
    run: ModelingRun,
    baselineRunId: string | undefined,
    metric: string | undefined,
  ) => Promise<void>
  onRestore: (base: ModelingGraph) => void
} | null = null
let capturedCopilotCtx: (() => { applyBlockReason: string }) | null = null

vi.mock('@dt/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof DtUi>()
  return { ...actual, useToast: () => ({ success: toastSuccess }) }
})

vi.mock('@/pages/Modeling/Canvas/scripts/useWorkflowCopilot', () => ({
  useWorkflowCopilot: (
    ctx: () => { applyBlockReason: string },
    onApply: (next: ModelingGraph) => void,
  ) => {
    capturedCopilotCtx = ctx
    capturedApply = onApply
    return copilotFns
  },
}))

vi.mock('@/pages/Modeling/Canvas/scripts/useWorkflowOptimization', () => ({
  useWorkflowOptimization: (opts: typeof capturedOptOpts) => {
    capturedOptOpts = opts
    return optFns
  },
}))

import CanvasWorkflowCopilot from '@/pages/Modeling/Canvas/components/CanvasWorkflowCopilot.vue'

const DialogStub = defineComponent({
  emits: [
    'submit',
    'set-feedback',
    'apply',
    'reset',
    'cancel',
    'close',
    'run-workflow',
    'cancel-run',
    'analyze-run',
    'retry-results',
    'set-baseline',
    'select-metric',
    'select-step',
    'restore-baseline',
  ],
  template: '<div data-test="copilot-dialog" />',
})

// 拥有建模查看、管理与运行权限的测试用户
const USER: AuthUser = {
  id: 'u-1',
  username: 'admin',
  email: 'a@b.c',
  full_name: 'Admin',
  avatar_url: null,
  phone: null,
  is_active: true,
  last_login_at: null,
  role: { id: 'r-1', name: 'admin', description: null, is_builtin: true },
  role_permissions: [],
  direct_permissions: [],
  permissions: [
    PERMISSION_CODES.modelingView,
    PERMISSION_CODES.modelingManage,
    PERMISSION_CODES.modelingRun,
  ],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

/**
 * 创建工作流助手宿主桩对象及其响应式图状态与动作间谍。
 * @param overrides 宿主只读或草稿状态覆盖项
 */
function makeHost(
  overrides: { isReadonly?: boolean; hasDraft?: boolean } = {},
) {
  const graph = ref<ModelingGraph>({
    format_version: '1',
    nodes: [],
    edges: [],
  })
  const commit = vi.fn((fn: (draft: ModelingGraph) => void) => {
    fn(graph.value)
  })
  const openNodeResult = vi.fn().mockResolvedValue(undefined)
  const host = {
    pipelineId: 'pipe-1',
    isReadonly: overrides.isReadonly ?? false,
    hasDraft: overrides.hasDraft ?? false,
    openNodeResult,
    page: {
      graph: { graph, commit },
      runner: { run: ref<ModelingRun | null>(null), previews: ref(new Map()) },
      runs: ref([]),
      operatorMap: ref(new Map()),
    },
    saving: { run: vi.fn(), isPreparingRun: ref(false) },
  } as unknown as WorkflowCopilotHost
  return { host, graph, commit, openNodeResult }
}

beforeEach(() => {
  setActivePinia(createPinia())
  useAuthStore().user = USER
  toastSuccess.mockReset()
  copilotFns.submit.mockClear()
  copilotFns.reset.mockClear()
  copilotFns.cancel.mockClear()
  optFns.reset.mockClear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 工作流画布助手入口交互与状态联动测试。 */
describe('CanvasWorkflowCopilot', () => {
  /** 验证弹窗事件转发、步骤跳转与权限收回后的自动关闭重置。 */
  it('转发弹窗事件、选中步骤跳转并支持权限收回时自动重置', async () => {
    const { host, openNodeResult } = makeHost()
    const wrapper = mount(CanvasWorkflowCopilot, {
      props: { host },
      global: { stubs: { WorkflowCopilotDialog: DialogStub } },
    })

    await wrapper.get('button').trigger('click')
    const dlg = wrapper.getComponent(DialogStub)
    dlg.vm.$emit('submit', '优化节点')
    dlg.vm.$emit('set-feedback', false)
    dlg.vm.$emit('apply')
    dlg.vm.$emit('reset')
    dlg.vm.$emit('cancel')
    dlg.vm.$emit('run-workflow')
    dlg.vm.$emit('cancel-run')
    dlg.vm.$emit('analyze-run')
    dlg.vm.$emit('retry-results')
    dlg.vm.$emit('set-baseline', 'r1')
    dlg.vm.$emit('select-metric', 'rmse')
    dlg.vm.$emit('restore-baseline')
    dlg.vm.$emit('select-step', 'n2')
    dlg.vm.$emit('select-step', 'n1')
    dlg.vm.$emit('close')
    await flushPromises()

    expect(copilotFns.submit).toHaveBeenCalledWith('优化节点')
    expect(copilotFns.includeFeedback.value).toBe(false)
    expect(optFns.launch).toHaveBeenCalledTimes(1)
    expect(openNodeResult).toHaveBeenCalledTimes(1)
    expect(openNodeResult).toHaveBeenCalledWith('n1')

    useAuthStore().user = { ...USER, permissions: [] }
    await flushPromises()
    expect(copilotFns.reset).toHaveBeenCalled()
    expect(optFns.reset).toHaveBeenCalled()
    wrapper.unmount()
  })

  /** 验证草稿应用、基准恢复、编辑阻断原因及运行分析提示词构建。 */
  it('覆盖草稿应用、恢复基准（含/不含 observations）、阻断原因与运行分析提示词', async () => {
    const wReadonly = mount(CanvasWorkflowCopilot, {
      props: { host: makeHost({ isReadonly: true }).host },
      global: { stubs: { WorkflowCopilotDialog: DialogStub } },
    })
    expect(capturedCopilotCtx?.().applyBlockReason).toContain('回到工作流编辑')
    wReadonly.unmount()

    const wDraft = mount(CanvasWorkflowCopilot, {
      props: { host: makeHost({ hasDraft: true }).host },
      global: { stubs: { WorkflowCopilotDialog: DialogStub } },
    })
    expect(capturedOptOpts?.editBlockReason()).toContain('请先应用或关闭')
    wDraft.unmount()

    const clean = makeHost()
    const wrapper = mount(CanvasWorkflowCopilot, {
      props: { host: clean.host },
      global: { stubs: { WorkflowCopilotDialog: DialogStub } },
    })
    expect(capturedOptOpts?.editBlockReason()).toBe('')
    expect(capturedOptOpts?.canRun()).toBe(true)

    capturedApply?.({ format_version: '1', nodes: [], edges: [] })
    capturedOptOpts?.onRestore({
      format_version: '2',
      nodes: [],
      edges: [],
      observations: [],
    })
    expect(clean.graph.value.observations).toEqual([])
    capturedOptOpts?.onRestore({ format_version: '2', nodes: [], edges: [] })
    expect(clean.graph.value.observations).toBeUndefined()
    expect(toastSuccess).toHaveBeenCalledTimes(3)

    await capturedOptOpts?.onAnalyze(
      { id: 'r1', status: 'failed' } as ModelingRun,
      'base-1',
      'mae',
    )
    await capturedOptOpts?.onAnalyze(
      { id: 'r2', status: 'succeeded' } as ModelingRun,
      undefined,
      undefined,
    )
    expect(copilotFns.submit).toHaveBeenCalledWith(
      expect.stringContaining('优先比较 mae'),
      expect.objectContaining({ baselineRunId: 'base-1' }),
    )
    wrapper.unmount()
  })
})
