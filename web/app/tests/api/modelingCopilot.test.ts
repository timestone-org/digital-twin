/** @fileoverview 工作流建议接口的流式阶段、终态校验与响应兼容测试。 */
import type {
  WorkflowProposalDraft,
  WorkflowProposalRequest,
} from '@dt/contracts'
import { afterEach, expect, it, vi } from 'vitest'
import { requestWorkflowProposal } from '@/api/modelingCopilot'

const body: WorkflowProposalRequest = {
  pipeline_id: 'workflow',
  prompt: '先确认目标列',
  history: [],
  graph: { nodes: [], edges: [] },
  run_id: null,
}
const result = { reply: '目标列是什么？', proposal: null }
const proposal: WorkflowProposalDraft = {
  summary: '按时间留出验证样本',
  checks: ['核对训练时间范围'],
  nodes: [
    { id: 'input', operator: 'source', alias: '电表数据', config: {} },
    { id: 'split', operator: 'split', alias: '时间切分', config: {} },
  ],
  edges: [
    {
      id: 'input-to-split',
      from_node: 'input',
      from_port: 'frame',
      to_node: 'split',
      to_port: 'frame',
    },
  ],
}

/**
 * 模拟返回指定文本分块的流式响应。
 * @param chunks 待依次输出的分块内容
 */
function mockStream(chunks: string[]) {
  const encoder = new TextEncoder()
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(
      new ReadableStream({
        /**
         * 向可读流依次写入模拟分块并关闭流。
         * @param controller 可读流控制器
         */
        start(controller) {
          for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
          controller.close()
        },
      }),
      { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } },
    ),
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => vi.unstubAllGlobals())

/** 验证终态返回前按顺序回调阶段通知。 */
it('在读取完整终态前报告分块传输的阶段', async () => {
  const fetchMock = mockStream([
    'event: step\nda',
    'ta: {"phase":"reading_context"}\n\n',
    'event: step\ndata: {"phase":"waiting_for_model"}\n\n',
    `event: turn.done\ndata: ${JSON.stringify(result)}\n\n`,
  ])
  const onPhase = vi.fn()
  await expect(
    requestWorkflowProposal(body, new AbortController().signal, onPhase),
  ).resolves.toEqual(result)
  expect(onPhase.mock.calls).toEqual([
    ['reading_context'],
    ['waiting_for_model'],
  ])
  expect(fetchMock).toHaveBeenCalledOnce()
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/v1/assistant/workflow-proposals:generate',
    expect.objectContaining({
      headers: expect.objectContaining({ Accept: 'text/event-stream' }),
    }),
  )
})

/** 验证终态错误直接抛出且不重复请求。 */
it('将终态错误显示给调用者，不重发同一次对话', async () => {
  const fetchMock = mockStream([
    'event: error\ndata: {"code":50301,"message":"请分配模型","trace_id":"trace"}\n\n',
  ])
  await expect(
    requestWorkflowProposal(body, new AbortController().signal),
  ).rejects.toThrow('请分配模型')
  expect(fetchMock).toHaveBeenCalledOnce()
})

/** 验证终态可返回完整候选图与端口信息。 */
it('从终态接收完整候选图及具名端口', async () => {
  const answer = { reply: '按时间留出验证样本。', proposal }
  mockStream([`event: turn.done\ndata: ${JSON.stringify(answer)}\n\n`])
  await expect(
    requestWorkflowProposal(body, new AbortController().signal),
  ).resolves.toEqual(answer)
})

/** 验证异常结构的终态响应会被拒绝。 */
it.each([
  { name: '候选图缺失', answer: { reply: result.reply } },
  { name: '缺少回复', answer: { proposal } },
  {
    name: '算子缺少配置',
    answer: {
      ...result,
      proposal: { ...proposal, nodes: [{ id: 'input', operator: 'source' }] },
    },
  },
  {
    name: '连线缺少具名端口',
    answer: {
      ...result,
      proposal: { ...proposal, edges: [{ id: 'input-to-split' }] },
    },
  },
])('拒收格式异常的终态（$name）', async ({ answer }) => {
  mockStream([`event: turn.done\ndata: ${JSON.stringify(answer)}\n\n`])
  await expect(
    requestWorkflowProposal(body, new AbortController().signal),
  ).rejects.toThrow('工作流助手返回的建议格式异常')
})

/** 验证错误帧缺少追踪标识时返回通用提示。 */
it('收到缺少追踪标识的错误帧时显示通用失败提示', async () => {
  mockStream(['event: error\ndata: {"code":50301,"message":"请求失败"}\n\n'])
  await expect(
    requestWorkflowProposal(body, new AbortController().signal),
  ).rejects.toThrow('工作流助手生成建议失败，请重试')
})

/** 验证未收到完整终态时提示连接中断。 */
it('没有完整终态时提示连接中断', async () => {
  mockStream(['event: step\ndata: {"phase":"validating"}\n\n'])
  await expect(
    requestWorkflowProposal(body, new AbortController().signal),
  ).rejects.toThrow('连接中断')
})

/** 验证兼容读取普通 JSON 响应信封。 */
it('从同一个请求读取旧服务的 JSON 信封', async () => {
  const fetchMock = vi.fn().mockResolvedValue(
    Response.json({
      code: 0,
      message: 'ok',
      data: result,
      trace_id: 'trace',
    }),
  )
  vi.stubGlobal('fetch', fetchMock)
  await expect(
    requestWorkflowProposal(body, new AbortController().signal),
  ).resolves.toEqual(result)
  expect(fetchMock).toHaveBeenCalledOnce()
})
