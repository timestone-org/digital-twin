/** @fileoverview 验证知识库对话回合门面的工具调度、反问回填与帧解析行为。 */
import { afterEach, describe, expect, it } from 'vitest'
import { ASSISTANT_ASK_TOOL, type KnowledgeChatAdvanceIn } from '@dt/contracts'

import { __resetAskHandler, setAskHandler } from '@/features/ai/askBridge'
import type { RunnerStep } from '@/features/ai/turnLoop'
import {
  MAX_ROUNDS,
  runKnowledgeTurn,
  type KnowledgeRunnerSink,
} from '@/features/knowledgeChat/turnRunner'

/**
 * 构造 SSE 事件帧文本。
 * @param name 事件名称
 * @param body 事件载荷对象
 */
function frame(name: string, body: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(body)}\n\n`
}

const DONE = frame('turn.done', { reply: '上限 65 ℃ [1]' }) // 回合结束事件帧。

/**
 * 构造反问工具请求事件帧。
 * @param callId 工具调用标识
 */
function askFrame(callId = 'q1'): string {
  return frame('client_tool.request', {
    calls: [
      {
        call_id: callId,
        name: ASSISTANT_ASK_TOOL,
        arguments: {
          question: '哪台锅炉？',
          options: [
            { value: 'k1', label: '1 号' },
            { value: 'k2', label: '2 号' },
          ],
        },
      },
    ],
  })
}

/**
 * 创建按预设脚本逐轮返回事件帧的推进器及请求记录器。
 * @param script 每轮返回的事件帧列表
 */
function advanceOf(script: string[][]): {
  advance: (
    sessionId: string,
    body: KnowledgeChatAdvanceIn,
  ) => AsyncGenerator<string>
  bodies: KnowledgeChatAdvanceIn[]
} {
  const bodies: KnowledgeChatAdvanceIn[] = []
  /**
   * 按轮次输出预设事件帧并记录请求体。
   * @param _sessionId 会话标识
   * @param body 当前轮次推进请求体
   */
  async function* advance(
    _sessionId: string,
    body: KnowledgeChatAdvanceIn,
  ): AsyncGenerator<string> {
    const round = bodies.length
    bodies.push(body)
    for (const chunk of script[round] ?? []) {
      await Promise.resolve()
      yield chunk
    }
  }
  return { advance, bodies }
}

/** 创建用于收集回合回调结果的接收器。 */
function sinkOf(): {
  sink: KnowledgeRunnerSink
  replies: string[]
  errors: string[]
  steps: RunnerStep[]
} {
  const replies: string[] = []
  const errors: string[] = []
  const steps: RunnerStep[] = []
  return {
    replies,
    errors,
    steps,
    sink: {
      onDelta: () => undefined,
      onStep: (step) => steps.push(step),
      onToolsRun: (ran) => steps.push(...ran),
      onDone: (reply) => replies.push(reply),
      onError: (message) => errors.push(message),
      onNote: () => undefined,
    },
  }
}

afterEach(() => {
  __resetAskHandler()
  window.history.replaceState(null, '', '/')
})

/** 验证知识库对话回合门面的核心契约。 */
describe('知识库对话的回合门面', () => {
  /** 验证请求信封仅包含知识库允许的工具与字段。 */
  it('信封只携带工具能力，保留知识库专用请求形状', async () => {
    const { advance, bodies } = advanceOf([[DONE]])
    const { sink, replies } = sinkOf()

    await runKnowledgeTurn(
      { advance, sessionId: 's1', userText: '上限多少' },
      sink,
    )

    expect(replies).toEqual(['上限 65 ℃ [1]'])
    expect(bodies[0]).toEqual({
      client_tools: [
        ASSISTANT_ASK_TOOL,
        'collect.search_points',
        'collect.watch_point',
        'collect.query_history',
        'diagram.render',
        'chart.render',
      ],
      user_text: '上限多少',
    })
    expect(bodies[0]).not.toHaveProperty('surface_kind')
    expect(bodies[0]).not.toHaveProperty('user_images')
  })

  /** 验证请求体不包含页面路径或 URL 信息。 */
  it('请求不携带页面或 URL 信息', async () => {
    window.history.replaceState(
      null,
      '',
      '/ai/knowledge/chat?token=private#item',
    )
    const { advance, bodies } = advanceOf([[DONE]])
    await runKnowledgeTurn(
      { advance, sessionId: 's1', userText: '查规程' },
      sinkOf().sink,
    )
    expect(bodies[0]).not.toHaveProperty('surface_context')
    expect(JSON.stringify(bodies[0])).not.toContain('private')
  })

  /** 验证反问工具等待用户响应后携回执继续推进。 */
  it('反问：停下来等人，用户选了就带着回执再推进一次', async () => {
    const { advance, bodies } = advanceOf([[askFrame()], [DONE]])
    const { sink, replies } = sinkOf()
    setAskHandler(() =>
      Promise.resolve({ picked: ['k1'], free_text: null, is_cancelled: false }),
    )

    await runKnowledgeTurn(
      { advance, sessionId: 's1', userText: '上限多少', effort: 'medium' },
      sink,
    )

    expect(replies).toEqual(['上限 65 ℃ [1]'])
    expect(bodies.map((body) => body.reasoning_effort)).toEqual([
      'medium',
      'medium',
    ])
    expect(bodies[1]?.tool_results).toEqual([
      {
        call_id: 'q1',
        output: { picked: ['k1'], free_text: null, is_cancelled: false },
      },
    ])
    expect(bodies[1]).not.toHaveProperty('user_text')
  })

  /** 验证未知客户端工具调用会返回明确错误回执。 */
  it('这一页没有工作面：模型要一个别的客户端工具时如实回失败', async () => {
    const { advance, bodies } = advanceOf([
      [
        frame('client_tool.request', {
          calls: [{ call_id: 'c1', name: 'dashboard.save', arguments: {} }],
        }),
      ],
      [DONE],
    ])
    const { sink } = sinkOf()

    await runKnowledgeTurn(
      { advance, sessionId: 's1', userText: '存一下' },
      sink,
    )

    const result = bodies[1]?.tool_results?.[0]
    expect(result?.call_id).toBe('c1')
    expect(result?.error).toContain('dashboard.save')
  })

  /** 验证模型结束回复后不再自动发起后续轮次。 */
  it('模型收了嘴就结束，不代用户催', async () => {
    const { advance, bodies } = advanceOf([[DONE]])
    const { sink } = sinkOf()

    await runKnowledgeTurn({ advance, sessionId: 's1', userText: '嗯' }, sink)

    expect(bodies).toHaveLength(1)
  })

  /** 验证往返次数达到上限时终止并报告错误。 */
  it('往返到顶就停下并如实说', async () => {
    setAskHandler(() =>
      Promise.resolve({ picked: [], free_text: null, is_cancelled: true }),
    )
    const script = Array.from({ length: MAX_ROUNDS + 1 }, (_, i) => [
      askFrame(`q${i}`),
    ])
    const { advance } = advanceOf(script)
    const { sink, errors } = sinkOf()

    await runKnowledgeTurn(
      { advance, sessionId: 's1', userText: '一直问' },
      sink,
    )

    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain(String(MAX_ROUNDS))
  })

  /** 验证会话自动起名事件帧回调传递给页面。 */
  it('自动起名那一帧摊开交给页面', async () => {
    const titled = frame('session_titled', {
      title: '冷却水运行参数',
      row_version: 2,
    })
    const { advance } = advanceOf([[titled, DONE]])
    const { sink } = sinkOf()
    const seen: Array<[string, number]> = []
    await runKnowledgeTurn(
      {
        advance,
        sessionId: 's1',
        userText: '冷凝器上限',
        onTitled: (title, version) => seen.push([title, version]),
      },
      sink,
    )
    expect(seen).toEqual([['冷却水运行参数', 2]])
  })

  /** 验证空标题事件帧不会触发标题更新回调。 */
  it('标题为空的那一帧一律不改清单', async () => {
    const { advance } = advanceOf([
      [frame('session_titled', { title: '', row_version: 3 }), DONE],
    ])
    const { sink } = sinkOf()
    const seen: string[] = []
    await runKnowledgeTurn(
      {
        advance,
        sessionId: 's1',
        userText: '问一句',
        onTitled: (title) => seen.push(title),
      },
      sink,
    )
    expect(seen).toEqual([])
  })

  /** 验证非数字行版本回退为 0。 */
  it('行版本不是数字时退成 0，不写断言', async () => {
    const { advance } = advanceOf([
      [frame('session_titled', { title: '有标题', row_version: '2' }), DONE],
    ])
    const { sink } = sinkOf()
    const seen: number[] = []
    await runKnowledgeTurn(
      {
        advance,
        sessionId: 's1',
        userText: '问一句',
        onTitled: (_title, version) => seen.push(version),
      },
      sink,
    )
    expect(seen).toEqual([0])
  })
})

/** 验证引用事件帧的解析与过滤行为。 */
describe('引用那一帧', () => {
  const CITED = {
    marker: '①',
    chunk_id: 'c1',
    document_id: 'd1',
    document_title: '冷却水操作规程.pdf',
    base_name: '手册库',
    heading_path: '二、运行参数',
    where: '第 3 页',
    page: 3,
    page_end: null,
    text: '出口温度不得高于 65 ℃',
    figures: [],
  }

  /** 验证有效引用列表透传给回调。 */
  it('摊开交给页面', async () => {
    const { advance } = advanceOf([
      [frame('citations', { items: [CITED] }), DONE],
    ])
    const { sink, replies } = sinkOf()
    const cited: unknown[][] = []

    await runKnowledgeTurn(
      {
        advance,
        sessionId: 's1',
        userText: '上限多少',
        onCited: (items) => cited.push([...items]),
      },
      sink,
    )

    expect(replies).toEqual(['上限 65 ℃ [1]'])
    expect(cited).toEqual([[CITED]])
  })

  /** 验证缺少必需字段的引用条目会被过滤。 */
  it('少一格必需字段的那条不要', async () => {
    const { advance } = advanceOf([
      [
        frame('citations', {
          items: [CITED, { marker: '②', chunk_id: 'c2' }],
        }),
        DONE,
      ],
    ])
    const { sink } = sinkOf()
    const cited: unknown[][] = []

    await runKnowledgeTurn(
      {
        advance,
        sessionId: 's1',
        userText: '上限多少',
        onCited: (items) => cited.push([...items]),
      },
      sink,
    )

    expect(cited).toEqual([[CITED]])
  })

  /** 验证非数组引用载荷被忽略。 */
  it('items 不是数组就当没有这一帧', async () => {
    const { advance } = advanceOf([
      [frame('citations', { items: '一堆' }), DONE],
    ])
    const { sink } = sinkOf()
    const cited: unknown[][] = []

    await runKnowledgeTurn(
      {
        advance,
        sessionId: 's1',
        userText: '上限多少',
        onCited: (items) => cited.push([...items]),
      },
      sink,
    )

    expect(cited).toEqual([])
  })

  /** 验证无有效引用条目时不触发引用回调。 */
  it('一条都不合格时不叫回调', async () => {
    const { advance } = advanceOf([
      [frame('citations', { items: [{ marker: '②' }] }), DONE],
    ])
    const { sink } = sinkOf()
    const cited: unknown[][] = []

    await runKnowledgeTurn(
      {
        advance,
        sessionId: 's1',
        userText: '上限多少',
        onCited: (items) => cited.push([...items]),
      },
      sink,
    )

    expect(cited).toEqual([])
  })
})
