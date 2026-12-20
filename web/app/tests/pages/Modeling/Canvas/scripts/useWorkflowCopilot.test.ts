/** @fileoverview 工作流助手组合式逻辑测试，覆盖提案校验、应用撤销、草稿防覆盖与请求取消。 */
import type {
  ModelingGraph,
  ModelingGraphCheck,
  ModelingOperator,
  WorkflowProposalResponse,
} from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { validateModelingGraph } from '@/api/modeling'
import { requestWorkflowProposal } from '@/api/modelingCopilot'
import { useModelingGraph } from '@/pages/Modeling/Canvas/scripts/useModelingGraph'
import { useWorkflowCopilot } from '@/pages/Modeling/Canvas/scripts/useWorkflowCopilot'

vi.mock('@/api/modelingCopilot', () => ({ requestWorkflowProposal: vi.fn() }))
vi.mock('@/api/modeling', () => ({ validateModelingGraph: vi.fn() }))

const library = new Map<string, ModelingOperator>([
  [
    'read_table',
    {
      code: 'read_table',
      name: '读取数据',
      description: '',
      category: 'source',
      spec_version: '1',
      icon: 'table',
      inputs: [],
      outputs: [],
      config_schema: {},
      fit_required: false,
      serving_enabled: true,
      serving_window_required: false,
      serving_channel: '',
    },
  ],
])
const response: WorkflowProposalResponse = {
  reply: '建议先读取表格。',
  proposal: {
    summary: '读取数据',
    nodes: [{ id: 'source', operator: 'read_table', alias: '', config: {} }],
    edges: [],
    checks: ['核对字段。'],
  },
}
const valid: ModelingGraphCheck = {
  is_valid: true,
  issues: [],
  known_columns: {},
}

/** 挂载测试宿主组件并返回工作流助手实例与图状态。 */
function setupCopilot() {
  const graph = useModelingGraph()
  const applied = vi.fn((next: ModelingGraph) =>
    graph.commit((draft) => {
      draft.nodes = next.nodes
      draft.edges = next.edges
    }),
  )
  let captured: ReturnType<typeof useWorkflowCopilot> | undefined
  const wrapper = mount(
    defineComponent({
      /** 初始化并捕获工作流助手组合式实例。 */
      setup() {
        captured = useWorkflowCopilot(
          () => ({
            graph: graph.graph.value,
            operators: library,
            pipelineId: 'workflow',
            feedback: undefined,
            applyBlockReason: '',
          }),
          applied,
        )
        return () => h('div')
      },
    }),
  )
  if (captured === undefined) throw new Error('未挂载工作流助手')
  return { copilot: captured, graph, applied, wrapper }
}

/** 工作流助手独立草稿与提案状态测试。 */
describe('工作流助手的独立草稿', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(requestWorkflowProposal).mockResolvedValue(response)
    vi.mocked(validateModelingGraph).mockResolvedValue(valid)
  })

  /** 验证提案校验完成后仅展示建议，经确认才应用并支持一步撤销。 */
  it('校验完成仅展示因果建议，确认才提交并支持一步撤销', async () => {
    const { copilot, graph, applied, wrapper } = setupCopilot()
    await copilot.submit('读取现有台账')
    expect(graph.graph.value.nodes).toEqual([])
    expect(applied).not.toHaveBeenCalled()
    expect(validateModelingGraph).toHaveBeenCalledOnce()
    expect(copilot.proposal.value?.changes).toEqual([
      { id: 'node:source', label: '读取数据', detail: '添加算子', kind: 'add' },
    ])
    expect(copilot.proposal.value?.checks).toEqual(['核对字段。'])
    copilot.apply()
    expect(graph.graph.value.nodes.map(({ id }) => id)).toEqual(['source'])
    expect(graph.isDirty.value).toBe(true)
    graph.undo()
    expect(graph.graph.value.nodes).toEqual([])
    expect(graph.isDirty.value).toBe(false)
    wrapper.unmount()
  })

  /** 验证图校验返回错误时展示问题列表并拒绝应用提案。 */
  it('显示平台返回的图错误并拒绝应用', async () => {
    vi.mocked(validateModelingGraph).mockResolvedValue({
      is_valid: false,
      known_columns: {},
      issues: [{ node_id: 'source', edge_id: '', message: '缺少表名' }],
    })
    const { copilot, applied, wrapper } = setupCopilot()
    await copilot.submit('画数据源')
    expect(copilot.proposal.value?.problems).toEqual(['缺少表名'])
    expect(copilot.applyBlockReason.value).toBe('请先处理校验问题。')
    copilot.apply()
    expect(applied).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  /** 验证提案生成后画布发生修改时阻止覆盖用户草稿。 */
  it('画布在提案生成后被编辑时禁止覆盖用户草稿', async () => {
    const { copilot, graph, applied, wrapper } = setupCopilot()
    await copilot.submit('读取数据')
    graph.commit((draft) => {
      draft.nodes.push({
        id: 'manual',
        operator: 'read_table',
        alias: '',
        config: {},
        position: { left: 1, top: 20 },
      })
    })
    expect(copilot.applyBlockReason.value).toContain('画布已改变')
    copilot.apply()
    expect(applied).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  /** 验证取消旧请求后其迟到结果不会覆盖新一轮对话与提案。 */
  it('取消后的旧结果不会覆盖下一轮对话', async () => {
    /**
     * 结束被取消的旧提案请求。
     * @param value 旧提案响应结果
     */
    let resolveOld: (value: WorkflowProposalResponse) => void = () => undefined
    vi.mocked(requestWorkflowProposal).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve
        }),
    )
    const { copilot, wrapper } = setupCopilot()
    const pending = copilot.submit('旧问题')
    await flushPromises()
    const [, signal, onPhase] =
      vi.mocked(requestWorkflowProposal).mock.calls[0] ?? []
    onPhase?.('waiting_for_model')
    expect(copilot.phase.value).toBe('waiting_for_model')
    copilot.cancel()
    expect(signal?.aborted).toBe(true)
    onPhase?.('validating')
    expect(copilot.phase.value).toBeNull()
    await copilot.submit('新问题')
    resolveOld({ reply: '旧回复', proposal: null })
    await pending
    expect(copilot.messages.value.map(({ text }) => text)).toEqual([
      '旧问题',
      '新问题',
      response.reply,
    ])
    expect(copilot.proposal.value?.summary).toBe('读取数据')
    wrapper.unmount()
  })
})
