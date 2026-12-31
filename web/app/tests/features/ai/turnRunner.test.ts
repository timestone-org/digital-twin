/**
 * @fileoverview 校验前端回合运行器的流式推进、工作面工具执行、计划续推与提问批次契约。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import {
  ASSISTANT_ASK_TOOL,
  ASSISTANT_MCP_CONFIRM_TOOL,
  type AssistantPlan,
} from '@dt/contracts'
import type { AdvanceBody } from '@/api/assistant'
import {
  ASK_MUST_BE_ALONE,
  MAX_PLAN_NUDGES,
  MAX_ROUNDS,
  PLAN_CONTINUE_TEXT,
  runTurn,
  type RunnerSink,
  type RunnerStep,
} from '@/features/ai/turnRunner'
import { __resetAskHandler, setAskHandler } from '@/features/ai/askBridge'
import { __resetSurfaces, setSurface } from '@/features/ai/surfaces'
import AiToolCard from '@/components/ai/AiToolCard.vue'
import { outputPreview } from '@/features/ai/stepPreview'

/**
 * 编码单条 SSE 事件帧文本。
 * @param name 事件名称
 * @param body 事件载荷对象
 */
function frame(name: string, body: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(body)}\n\n`
}

// 预置的模型步骤成功事件帧
const STEP = frame('step', {
  kind: 'model',
  name: 'model',
  state: 'succeeded',
  title: '想了想',
  error: null,
})

/** 测试中收集的回合输出事件记录。 */
interface Recorded {
  steps: RunnerStep[]
  replies: string[]
  errors: string[]
  ran: RunnerStep[]
  said: string[]
  thought: string[]
  plans: AssistantPlan[]
  notes: string[]
}

/** 创建记录所有回合事件的模拟接收器与观测对象。 */
function sinkOf(): { sink: RunnerSink; seen: Recorded } {
  const seen: Recorded = {
    steps: [],
    replies: [],
    errors: [],
    ran: [],
    said: [],
    thought: [],
    plans: [],
    notes: [],
  }
  return {
    seen,
    sink: {
      onDelta: (channel, text) =>
        (channel === 'reasoning' ? seen.thought : seen.said).push(text),
      onStep: (step) => seen.steps.push(step),
      onToolsRun: (steps) => seen.ran.push(...steps),
      onDone: (reply) => seen.replies.push(reply),
      onError: (message) => seen.errors.push(message),
      onPlan: (plan) => seen.plans.push(plan),
      onNote: (text) => seen.notes.push(text),
    },
  }
}

/**
 * 创建按预设脚本逐轮输出事件帧的模拟推进函数并记录请求体。
 * @param script 每轮推进对应的分块帧序列
 */
function advanceOf(script: string[][]): {
  advance: (sessionId: string, body: AdvanceBody) => AsyncGenerator<string>
  bodies: AdvanceBody[]
} {
  const bodies: AdvanceBody[] = []
  /**
   * 模拟单轮异步事件流推进。
   * @param _sessionId 会话标识
   * @param body 本轮请求体
   */
  async function* advance(
    _sessionId: string,
    body: AdvanceBody,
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

/**
 * 构造回合运行器的基础输入参数。
 * @param advance 模拟推进函数
 */
function inputOf(advance: ReturnType<typeof advanceOf>['advance']) {
  return {
    advance,
    sessionId: 's1',
    surfaceKind: 'dashboard-editor' as const,
    surfaceLabel: '大屏编辑器',
    userText: '帮我绑点',
  }
}

afterEach(() => {
  __resetSurfaces()
  __resetAskHandler()
  window.history.replaceState(null, '', '/')
})

/** 验证上下文用量帧交给订阅者且不干扰正常完成。 */
it('上下文帧交给订阅者且不改变正常回合完成', async () => {
  const usage = {
    used_tokens: 8192,
    max_tokens: 32768,
    percent: 25,
    is_estimated: true,
    state: 'compressed',
    compression_count: 1,
  }
  const { advance } = advanceOf([
    [frame('context', usage), frame('turn.done', { reply: '完成' })],
  ])
  const { sink, seen } = sinkOf()
  const onContext = vi.fn()
  await runTurn(inputOf(advance), { ...sink, onContext })
  expect(onContext).toHaveBeenCalledExactlyOnceWith(usage)
  expect(seen.replies).toEqual(['完成'])
})

/** 验证格式异常的上下文帧被忽略且不中断答复。 */
it('畸形上下文帧不会伪造用量或中断答复', async () => {
  const { advance } = advanceOf([
    [frame('context', { percent: 99 }), frame('turn.done', { reply: '完成' })],
  ])
  const { sink, seen } = sinkOf()
  const onContext = vi.fn()
  await runTurn(inputOf(advance), { ...sink, onContext })
  expect(onContext).not.toHaveBeenCalled()
  expect(seen.replies).toEqual(['完成'])
})

/** 验证每轮请求上报去除查询参数与片段后的页面路径。 */
it('每轮上报当前路径且不包含查询参数和片段', async () => {
  window.history.replaceState(
    null,
    '',
    '/ai/dashboards/d/edit?token=private#part',
  )
  const { advance, bodies } = advanceOf([
    [frame('turn.done', { reply: '已读页面' })],
  ])
  const { sink } = sinkOf()
  await runTurn(inputOf(advance), sink)
  expect(bodies[0]?.surface_context).toEqual({
    page: { path: '/ai/dashboards/d/edit', label: '大屏编辑器' },
  })
  expect(JSON.stringify(bodies[0])).not.toContain('private')
})

/** 验证页面切换后旧面板发起的请求不会获取新页面工具。 */
it('旧面板在切页后发送请求时不会取得新页面工具', async () => {
  const originSurface = {
    kind: 'dashboard-editor' as const,
    label: '旧大屏',
    snapshot: () => ({}),
    tools: [],
    run: vi.fn(),
  }
  setSurface({ ...originSurface, label: '新大屏' })
  const { advance, bodies } = advanceOf([
    [frame('turn.done', { reply: '完成' })],
  ])
  const { sink } = sinkOf()
  await expect(
    runTurn({ ...inputOf(advance), originSurface }, sink),
  ).rejects.toThrow('页面已切换')
  expect(bodies).toEqual([])
})

/** 验证同类页面切换后旧回合工具不会在新工作面上执行。 */
it('切换同类页面后不会把旧回合工具执行到新工作面', async () => {
  const oldRun = vi.fn().mockResolvedValue({ ok: true })
  const newRun = vi.fn().mockResolvedValue({ ok: true })
  /**
   * 构造带指定执行回调的模拟编辑器工作面。
   * @param run 工具执行回调
   */
  const makeSurface = (run: typeof oldRun) => ({
    kind: 'dashboard-editor' as const,
    label: '大屏编辑器',
    snapshot: () => ({}),
    tools: ['dashboard.save'],
    run,
  })
  setSurface(makeSurface(oldRun))
  /** 模拟推进过程中切换工作面并返回工具请求帧。 */
  async function* advance(): AsyncGenerator<string> {
    await Promise.resolve()
    setSurface(makeSurface(newRun))
    yield frame('client_tool.request', {
      calls: [{ call_id: 'stale', name: 'dashboard.save', arguments: {} }],
    })
  }
  const { sink } = sinkOf()
  await expect(runTurn(inputOf(advance), sink)).rejects.toThrow('页面已切换')
  expect(newRun).not.toHaveBeenCalled()
  expect(oldRun).not.toHaveBeenCalled()
})

// 预置的提问工具调用参数
const ASK_ARGS = {
  question: '要覆盖这 12 条绑定吗？',
  options: [
    { value: 'yes', label: '覆盖' },
    { value: 'no', label: '留着' },
  ],
}

/**
 * 构造测试用的提问工具调用对象。
 * @param callId 调用标识
 */
function askCall(callId = 'q1'): Record<string, unknown> {
  return { call_id: callId, name: ASSISTANT_ASK_TOOL, arguments: ASK_ARGS }
}

/**
 * 注册支持写绑定工具的模拟大屏工作面。
 * @param run 工具执行回调
 */
function writingSurface(run = vi.fn().mockResolvedValue({ ok: true })) {
  setSurface({
    kind: 'dashboard-editor',
    label: '大屏编辑器',
    snapshot: () => ({}),
    tools: ['dashboard.write_binding'],
    run,
  })
  return run
}

/** 测试回合循环的推进、工具回填、错误处理与轮数上限。 */
describe('回合循环', () => {
  /** 验证每次推进请求均声明可信 MCP 写确认能力。 */
  it('每次推进都声明可信MCP写确认能力', async () => {
    const { advance, bodies } = advanceOf([
      [frame('turn.done', { reply: '好了' })],
    ])
    const { sink } = sinkOf()
    await runTurn(inputOf(advance), sink)
    expect(bodies[0]?.client_tools).toContain('mcp.confirm_write')
  })

  /** 验证单轮问答正常交付步骤与最终答复。 */
  it('一问一答就结束', async () => {
    const { advance } = advanceOf([
      [STEP, frame('turn.done', { reply: '好了' })],
    ])
    const { sink, seen } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(seen.steps.map((one) => one.title)).toEqual(['想了想'])
    expect(seen.replies).toEqual(['好了'])
  })

  /** 验证跨分块切分的事件帧仍能完整处理。 */
  it('被切碎的帧也一步不少', async () => {
    const whole = STEP + frame('turn.done', { reply: '好了' })
    const { advance } = advanceOf([[...whole]])
    const { sink, seen } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(seen.steps).toHaveLength(1)
    expect(seen.replies).toEqual(['好了'])
  })

  /** 验证客户端工具在当前工作面执行并将结果回填至下一轮。 */
  it('客户端工具在当前工作面上跑，结果回填给下一轮', async () => {
    const run = vi.fn().mockResolvedValue({ ok: true })
    setSurface({
      kind: 'dashboard-editor',
      label: '大屏编辑器',
      snapshot: () => ({}),
      tools: ['dashboard.write_binding'],
      run,
    })
    const { advance, bodies } = advanceOf([
      [
        frame('client_tool.request', {
          calls: [
            {
              call_id: 'w1',
              name: 'dashboard.write_binding',
              arguments: { node_id: 'n1' },
            },
          ],
        }),
      ],
      [frame('turn.done', { reply: '绑好了' })],
    ])
    const { sink, seen } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(run).toHaveBeenCalledOnce()
    expect(bodies).toHaveLength(2)
    expect(bodies[1]?.tool_results).toEqual([
      { call_id: 'w1', output: { ok: true } },
    ])
    expect(seen.replies).toEqual(['绑好了'])
  })

  /** 验证客户端工具步骤记录完整的入参与产出预览。 */
  it('客户端工具那一步带上它的入参与产出', async () => {
    setSurface({
      kind: 'dashboard-editor',
      label: '大屏编辑器',
      snapshot: () => ({}),
      tools: ['dashboard.write_binding'],
      run: vi.fn().mockResolvedValue({ ok: true }),
    })
    const { advance } = advanceOf([
      [
        frame('client_tool.request', {
          calls: [
            {
              call_id: 'w1',
              name: 'dashboard.write_binding',
              arguments: { node_id: 'n1' },
            },
          ],
        }),
      ],
      [frame('turn.done', { reply: '绑好了' })],
    ])
    const { sink, seen } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(seen.ran[0]?.input).toEqual({ node_id: 'n1' })
    expect(seen.ran[0]?.output).toBe('{"ok":true}')
  })

  /** 验证完整客户端列表生成可读展示且回执与原始预览保持不变。 */
  it('完整客户端列表先生成可读展示，回执与原始预览分别保持不变', async () => {
    const raw = {
      items: Array.from({ length: 20 }, (_, at) => ({
        id: `point-${at + 1}`,
        name: `${at + 1}号循环泵温度`,
        description: '现场采集点位，用于查询当前设备状态与测量信息'.repeat(3),
      })),
      metadata: { page: 1, total: 80, has_more: true, next_page: 2 },
      warnings: ['只返回第一页，继续查询需保持筛选条件'],
    }
    expect(JSON.stringify(raw).length).toBeGreaterThan(1_500)
    setSurface({
      kind: 'dashboard-editor',
      label: '大屏编辑器',
      snapshot: () => ({}),
      tools: ['dashboard.list_nodes'],
      run: vi.fn().mockResolvedValue(raw),
    })
    const { advance, bodies } = advanceOf([
      [
        frame('client_tool.request', {
          calls: [
            { call_id: 'r1', name: 'dashboard.list_nodes', arguments: {} },
          ],
        }),
      ],
      [frame('turn.done', { reply: '找到了' })],
    ])
    const saveReceipts = vi.fn(async () => {
      await Promise.resolve()
    })
    const { sink, seen } = sinkOf()
    await runTurn({ ...inputOf(advance), saveReceipts }, sink)
    const step = seen.ran[0]
    expect(step).toBeDefined()
    if (step === undefined) throw new Error('缺少客户端步骤')
    const wrapper = mount(AiToolCard, { props: { step } })
    expect(wrapper.text()).toContain('返回 20 条结果')
    await wrapper.get('.ai-step__head').trigger('click')
    expect(wrapper.find('table').exists()).toBe(true)
    expect(wrapper.findAll('th')).toHaveLength(3)
    expect(wrapper.findAll('tbody tr').length).toBeGreaterThan(0)
    expect(
      wrapper
        .findAll('tbody tr')
        .every((row) => row.findAll('td').length === 3),
    ).toBe(true)
    expect(wrapper.text()).toContain('metadata.next_page: 2')
    expect(wrapper.text()).toContain('只返回第一页，继续查询需保持筛选条件')
    expect(wrapper.text().indexOf('metadata.next_page')).toBeLessThan(
      wrapper.text().indexOf('point-1'),
    )
    expect(wrapper.text()).not.toContain('"items"')
    expect(step.output).toBe(outputPreview(raw))
    expect(bodies[1]?.tool_results).toEqual([{ call_id: 'r1', output: raw }])
    expect(saveReceipts).toHaveBeenCalledWith('s1', [
      { call_id: 'r1', output: raw },
    ])
  })

  /** 验证图片产出归入 image 字段而不混入文本产出。 */
  it('截图进 image 那一格，不混进文本产出', async () => {
    const shot = 'data:image/png;base64,iVBORw0KGgo='
    setSurface({
      kind: 'dashboard-editor',
      label: '大屏编辑器',
      snapshot: () => ({}),
      tools: ['dashboard.capture'],
      run: vi.fn().mockResolvedValue(shot),
    })
    const { advance } = advanceOf([
      [
        frame('client_tool.request', {
          calls: [{ call_id: 'c1', name: 'dashboard.capture', arguments: {} }],
        }),
      ],
      [frame('turn.done', { reply: '看完了' })],
    ])
    const { sink, seen } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(seen.ran[0]?.image).toBe(shot)
    expect(seen.ran[0]?.output).toBeUndefined()
  })

  /** 验证服务端步骤事件中的入参与产出完整传递至接收器。 */
  it('服务端那一步的入参与产出照单读出来', async () => {
    const { advance } = advanceOf([
      [
        frame('step', {
          kind: 'server_tool',
          name: 'points.search',
          state: 'succeeded',
          title: '查了点位',
          error: null,
          input: { q: '温度' },
          output: '命中 3 条',
        }),
        frame('turn.done', { reply: '好了' }),
      ],
    ])
    const { sink, seen } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(seen.steps[0]?.input).toEqual({ q: '温度' })
    expect(seen.steps[0]?.output).toBe('命中 3 条')
  })

  /** 验证首轮推进携带用户输入而工具回填轮不重复携带。 */
  it('第一次带发话，回填那次不带', async () => {
    setSurface({
      kind: 'dashboard-editor',
      label: '大屏编辑器',
      snapshot: () => ({}),
      tools: ['dashboard.read_canvas'],
      run: vi.fn().mockResolvedValue(null),
    })
    const { advance, bodies } = advanceOf([
      [
        frame('client_tool.request', {
          calls: [
            { call_id: 'r1', name: 'dashboard.read_canvas', arguments: {} },
          ],
        }),
      ],
      [frame('turn.done', { reply: '看完了' })],
    ])
    const { sink } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(bodies[0]?.user_text).toBe('帮我绑点')
    expect(bodies[1]?.user_text).toBeUndefined()
  })

  /** 验证客户端工具执行失败时仍将错误信息回填给下一轮。 */
  it('工具失败也把结果送回去，并说清失败了', async () => {
    setSurface({
      kind: 'dashboard-editor',
      label: '大屏编辑器',
      snapshot: () => ({}),
      tools: ['dashboard.write_binding'],
      run: vi.fn().mockRejectedValue(new Error('这个槽不存在')),
    })
    const { advance, bodies } = advanceOf([
      [
        frame('client_tool.request', {
          calls: [
            { call_id: 'w1', name: 'dashboard.write_binding', arguments: {} },
          ],
        }),
      ],
      [frame('turn.done', { reply: '换一个' })],
    ])
    const { sink } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(bodies[1]?.tool_results).toEqual([
      { call_id: 'w1', error: '这个槽不存在' },
    ])
  })

  /** 验证未实现工具作为错误回填而非直接抛出异常。 */
  it('这一页没实现的工具也回一条失败，不是把异常抛给调用方', async () => {
    setSurface({
      kind: 'dashboard-editor',
      label: '大屏编辑器',
      snapshot: () => ({}),
      tools: [],
      run: vi.fn(),
    })
    const { advance, bodies } = advanceOf([
      [
        frame('client_tool.request', {
          calls: [
            { call_id: 'w1', name: 'dashboard.write_binding', arguments: {} },
          ],
        }),
      ],
      [frame('turn.done', { reply: '那我换一个' })],
    ])
    const { sink, seen } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(bodies[1]?.tool_results?.[0]?.error).toContain(
      'dashboard.write_binding',
    )
    expect(seen.errors).toEqual([])
  })

  /** 验证回合错误帧记录错误信息并立即终止循环。 */
  it('回合内失败落成一条错，并且就此停住', async () => {
    const { advance, bodies } = advanceOf([
      [frame('error', { code: 52202, message: '模型暂时不可用' })],
      [frame('turn.done', { reply: '不该走到这' })],
    ])
    const { sink, seen } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(seen.errors).toEqual(['模型暂时不可用'])
    expect(bodies).toHaveLength(1)
  })

  /** 验证超过最大轮数时停止循环并报告上限错误。 */
  it('来回不完就停下并说出来', async () => {
    setSurface({
      kind: 'dashboard-editor',
      label: '大屏编辑器',
      snapshot: () => ({}),
      tools: ['dashboard.read_canvas'],
      run: vi.fn().mockResolvedValue(null),
    })
    const forever = [
      frame('client_tool.request', {
        calls: [
          { call_id: 'r1', name: 'dashboard.read_canvas', arguments: {} },
        ],
      }),
    ]
    const { advance } = advanceOf(
      Array.from({ length: MAX_ROUNDS + 2 }, () => forever),
    )
    const { sink, seen } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(seen.errors).toHaveLength(1)
    expect(seen.errors[0]).toContain(String(MAX_ROUNDS))
  })

  /** 验证格式非法的工具调用条目被忽略。 */
  it('形状不对的待办直接跳过，不当成一次调用', async () => {
    const { advance } = advanceOf([
      [
        frame('client_tool.request', {
          calls: [{ name: '' }, 'not-an-object'],
        }),
        frame('turn.done', { reply: '没事了' }),
      ],
    ])
    const { sink, seen } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(seen.ran).toEqual([])
    expect(seen.replies).toEqual(['没事了'])
  })

  /** 验证思考内容与正文增量按各自通道分别回调。 */
  it('模型的话与它想的过程分两路交出去', async () => {
    const { advance } = advanceOf([
      [
        frame('message.delta', { channel: 'reasoning', text: '先查点位' }),
        frame('message.delta', { channel: 'text', text: '好的' }),
        frame('message.delta', { channel: 'text', text: '，我来绑' }),
        frame('turn.done', { reply: '好的，我来绑' }),
      ],
    ])
    const { sink, seen } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(seen.thought).toEqual(['先查点位'])
    expect(seen.said.join('')).toBe('好的，我来绑')
  })

  /** 验证每轮推进均携带最新工作面上下文快照。 */
  it('每一轮都带上这一屏此刻的样子', async () => {
    let selected = 'n1'
    setSurface({
      kind: 'dashboard-editor',
      label: '大屏编辑器',
      snapshot: () => ({ selected_id: selected }),
      tools: ['dashboard.read_canvas'],
      run: vi.fn().mockImplementation(() => {
        selected = 'n2'
        return Promise.resolve(null)
      }),
    })
    const { advance, bodies } = advanceOf([
      [
        frame('client_tool.request', {
          calls: [
            { call_id: 'r1', name: 'dashboard.read_canvas', arguments: {} },
          ],
        }),
      ],
      [frame('turn.done', { reply: '看完了' })],
    ])
    const { sink } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(bodies[0]?.surface_context).toMatchObject({
      selected_id: 'n1',
      page: { path: '/', label: '大屏编辑器' },
    })
    expect(bodies[1]?.surface_context).toMatchObject({
      selected_id: 'n2',
      page: { path: '/', label: '大屏编辑器' },
    })
  })

  /** 验证客户端工具执行结果被记录为区分成败的步骤。 */
  it('客户端工具跑完记成步骤，成败分得开', async () => {
    setSurface({
      kind: 'dashboard-editor',
      label: '大屏编辑器',
      snapshot: () => ({}),
      tools: ['dashboard.write_binding'],
      run: vi.fn().mockRejectedValue(new Error('这个槽不存在')),
    })
    const { advance } = advanceOf([
      [
        frame('client_tool.request', {
          calls: [
            { call_id: 'w1', name: 'dashboard.write_binding', arguments: {} },
          ],
        }),
      ],
      [frame('turn.done', { reply: '换一个' })],
    ])
    const { sink, seen } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(seen.ran).toHaveLength(1)
    expect(seen.ran[0]?.state).toBe('failed')
    expect(seen.ran[0]?.error).toBe('这个槽不存在')
  })
})

/** 测试计划帧解析、自动继续催促与客户端能力上报。 */
describe('计划', () => {
  const activePlan = {
    title: '绑完整屏',
    state: 'active',
    items: [
      { title: '读画布', status: 'done', note: '' },
      { title: '绑温度槽', status: 'in_progress', note: '' },
    ],
  }
  const donePlan = {
    ...activePlan,
    state: 'done',
    items: [{ title: '读画布', status: 'done', note: '' }],
  }

  /** 验证合法的计划帧完整传递给接收器。 */
  it('plan 帧整份交给 sink', async () => {
    const { advance } = advanceOf([
      [
        frame('plan', { plan: activePlan }),
        frame('turn.done', { reply: '立好了' }),
      ],
      [frame('turn.done', { reply: '继续中' })],
    ])
    const { sink, seen } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(seen.plans).toHaveLength(1)
    expect(seen.plans[0]?.items.map((one) => one.status)).toEqual([
      'done',
      'in_progress',
    ])
  })

  /** 验证回合结束而计划未完成时自动发起续推催促。 */
  it('回合结束而计划未完时代用户催一句', async () => {
    const { advance, bodies } = advanceOf([
      [
        frame('plan', { plan: activePlan }),
        frame('turn.done', { reply: '先到这' }),
      ],
      [
        frame('plan', { plan: donePlan }),
        frame('turn.done', { reply: '做完了' }),
      ],
    ])
    const { sink, seen } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(bodies).toHaveLength(2)
    expect(bodies[1]?.user_text).toBe(PLAN_CONTINUE_TEXT)
    expect(seen.notes).toEqual(['计划中仍有未完成的步骤，正在继续执行。'])
  })

  /** 验证自动继续达上限后停止并说明剩余未完成项。 */
  it('催有上限，到顶就停并报告剩余项与继续方式', async () => {
    const stall = [
      frame('plan', {
        plan: {
          ...activePlan,
          items: [
            ...activePlan.items,
            { title: '核对绑定', status: 'pending', note: '' },
            { title: '可选装饰', status: 'skipped', note: '' },
            { title: '不可用点位', status: 'failed', note: '' },
          ],
        },
      }),
      frame('turn.done', { reply: '再想想' }),
    ]
    const { advance, bodies } = advanceOf(
      Array.from({ length: MAX_PLAN_NUDGES + 2 }, () => stall),
    )
    const { sink, seen } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(bodies).toHaveLength(1 + MAX_PLAN_NUDGES)
    expect(seen.notes.at(-1)).toBe(
      '自动继续已达 3 次上限，任务尚未完成，已停下。剩余：绑温度槽、核对绑定。说一句「继续」可接着处理。',
    )
  })

  /** 验证计划已完成时不再自动催促。 */
  it('计划完结时不催', async () => {
    const { advance, bodies } = advanceOf([
      [
        frame('plan', { plan: donePlan }),
        frame('turn.done', { reply: '做完了' }),
      ],
    ])
    const { sink, seen } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(bodies).toHaveLength(1)
    expect(seen.notes).toEqual([])
  })

  /** 验证格式异常的计划帧被跳过。 */
  it('坏形状的 plan 帧被跳过而不是渲染成空清单', async () => {
    const { advance } = advanceOf([
      [
        frame('plan', { plan: { items: '不是列表' } }),
        frame('turn.done', { reply: '好' }),
      ],
    ])
    const { sink, seen } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(seen.plans).toEqual([])
  })

  /** 验证每轮推进均上报当前页面支持的客户端工具清单。 */
  it('每一轮都自报这一页实现了哪些工具', async () => {
    setSurface({
      kind: 'dashboard-editor',
      label: '大屏编辑器',
      snapshot: () => ({}),
      tools: ['dashboard.read_canvas'],
      run: () => Promise.resolve(null),
    })
    const { advance, bodies } = advanceOf([
      [frame('turn.done', { reply: '好' })],
    ])
    const { sink } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(bodies[0]?.client_tools).toEqual([
      ASSISTANT_ASK_TOOL,
      ASSISTANT_MCP_CONFIRM_TOOL,
      'dashboard.read_canvas',
    ])
  })

  /** 验证页面声明的能力标记随客户端工具清单一同上报。 */
  it('上报页面明确支持的返回格式，能力标记不能作为客户端工具执行', async () => {
    const capability = 'capability.dashboard.read_values.v2'
    setSurface({
      kind: 'twin-editor',
      label: '孪生编辑器',
      tools: ['dashboard.read_values'],
      capabilities: [capability],
      snapshot: () => ({}),
      run: () => Promise.resolve({}),
    })
    const { advance, bodies } = advanceOf([
      [frame('turn.done', { reply: '好' })],
    ])
    const { sink } = sinkOf()
    await runTurn(inputOf(advance), sink)
    expect(bodies[0]?.client_tools).toContain(capability)
  })

  /** 验证未注册工作面时仍上报内建提问与写确认工具。 */
  it('没有工作面时也照样报提问：它不归任何一页', async () => {
    const { advance, bodies } = advanceOf([
      [frame('turn.done', { reply: '好' })],
    ])
    const { sink } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(bodies[0]?.client_tools).toEqual([
      ASSISTANT_ASK_TOOL,
      ASSISTANT_MCP_CONFIRM_TOOL,
    ])
  })
})

/** 测试内建提问工具的派发与取消回执契约。 */
describe('提问这个内建工具', () => {
  /** 验证无工作面时仍可派发提问并将回答回填给下一轮。 */
  it('没有工作面也派发得出去，答案回填给下一轮', async () => {
    setAskHandler(() =>
      Promise.resolve({
        picked: ['yes'],
        free_text: null,
        is_cancelled: false,
      }),
    )
    const { advance, bodies } = advanceOf([
      [frame('client_tool.request', { calls: [askCall()] })],
      [frame('turn.done', { reply: '那就覆盖' })],
    ])
    const { sink, seen } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(bodies[1]?.tool_results).toEqual([
      {
        call_id: 'q1',
        output: { picked: ['yes'], free_text: null, is_cancelled: false },
      },
    ])
    expect(seen.ran).toEqual([])
    expect(seen.replies).toEqual(['那就覆盖'])
  })

  /** 验证用户取消提问按正常回执返回而非错误。 */
  it('取消是正常回执，不是失败', async () => {
    setAskHandler(() =>
      Promise.resolve({ picked: [], free_text: null, is_cancelled: true }),
    )
    const { advance, bodies } = advanceOf([
      [frame('client_tool.request', { calls: [askCall()] })],
      [frame('turn.done', { reply: '好' })],
    ])
    const { sink } = sinkOf()
    await runTurn(inputOf(advance), sink)

    const result = bodies[1]?.tool_results?.[0]
    expect(result?.error).toBeUndefined()
    expect(result?.output).toMatchObject({ is_cancelled: true })
  })
})

/** 测试提问工具与其他调用混批时的拦截契约。 */
describe('提问必须单独成一批', () => {
  /** 验证提问工具与其他调用同批时拒绝执行同批其余调用。 */
  it('混在同一批里时，别的调用一个都不跑', async () => {
    const run = writingSurface()
    setAskHandler(() =>
      Promise.resolve({ picked: ['no'], free_text: null, is_cancelled: false }),
    )
    const { advance, bodies } = advanceOf([
      [
        frame('client_tool.request', {
          calls: [
            askCall(),
            {
              call_id: 'w1',
              name: 'dashboard.write_binding',
              arguments: { node_id: 'n1' },
            },
            {
              call_id: 'w2',
              name: 'dashboard.write_binding',
              arguments: { node_id: 'n2' },
            },
          ],
        }),
      ],
      [frame('turn.done', { reply: '那就留着' })],
    ])
    const { sink } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(run).not.toHaveBeenCalled()
    expect(bodies[1]?.tool_results).toEqual([
      {
        call_id: 'q1',
        output: { picked: ['no'], free_text: null, is_cancelled: false },
      },
      { call_id: 'w1', error: ASK_MUST_BE_ALONE },
      { call_id: 'w2', error: ASK_MUST_BE_ALONE },
    ])
  })

  /** 验证提问工具位于批次末尾时同样拦截前置调用。 */
  it('ask 排在后面时同样拦得住', async () => {
    const run = writingSurface()
    setAskHandler(() =>
      Promise.resolve({ picked: ['no'], free_text: null, is_cancelled: false }),
    )
    const { advance, bodies } = advanceOf([
      [
        frame('client_tool.request', {
          calls: [
            {
              call_id: 'w1',
              name: 'dashboard.write_binding',
              arguments: { node_id: 'n1' },
            },
            askCall(),
          ],
        }),
      ],
      [frame('turn.done', { reply: '好' })],
    ])
    const { sink, seen } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(run).not.toHaveBeenCalled()
    expect(bodies[1]?.tool_results?.[0]).toEqual({
      call_id: 'w1',
      error: ASK_MUST_BE_ALONE,
    })
    expect(seen.ran.map((one) => one.state)).toEqual(['failed'])
  })

  /** 验证不含提问工具的批次正常执行全部调用。 */
  it('没有 ask 的一批照旧全跑', async () => {
    const run = writingSurface()
    const { advance } = advanceOf([
      [
        frame('client_tool.request', {
          calls: [
            {
              call_id: 'w1',
              name: 'dashboard.write_binding',
              arguments: {},
            },
            {
              call_id: 'w2',
              name: 'dashboard.write_binding',
              arguments: {},
            },
          ],
        }),
      ],
      [frame('turn.done', { reply: '好' })],
    ])
    const { sink } = sinkOf()
    await runTurn(inputOf(advance), sink)

    expect(run).toHaveBeenCalledTimes(2)
  })
})
