/**
 * @fileoverview 校验回合循环在取消、重复失败、回执持久化与异常载荷下的控制契约。
 */
import { describe, expect, it, vi } from 'vitest'

import { runLoop, type LoopBody, type LoopSink } from '@/features/ai/turnLoop'
import { ToolReceiptUnavailableError } from '@/features/ai/toolReceipts'

/**
 * 编码单条 SSE 事件帧文本。
 * @param name 事件名称
 * @param body 事件载荷对象
 */
function frame(name: string, body: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(body)}\n\n`
}

// 包含两次写绑定工具调用的测试请求帧
const REQUEST = frame('client_tool.request', {
  calls: [
    { call_id: 'w1', name: 'dashboard.write_binding', arguments: {} },
    { call_id: 'w2', name: 'dashboard.write_binding', arguments: {} },
  ],
})

/** 创建用于记录回合事件的模拟输出接收器。 */
function sinkOf() {
  return {
    onDelta: vi.fn<LoopSink['onDelta']>(),
    onStep: vi.fn<LoopSink['onStep']>(),
    onToolsRun: vi.fn<LoopSink['onToolsRun']>(),
    onDone: vi.fn<LoopSink['onDone']>(),
    onError: vi.fn<LoopSink['onError']>(),
    onNote: vi.fn<LoopSink['onNote']>(),
  }
}

/**
 * 创建绑有取消控制器的回合循环基础输入。
 * @param controller 控制回合取消的控制器
 */
function inputOf(controller: AbortController) {
  return {
    sessionId: 'test-session',
    userText: '配置测试画布',
    envelope: vi.fn((): LoopBody => ({})),
    signal: controller.signal,
    dispatch: vi.fn<() => Promise<unknown>>(() =>
      Promise.resolve({ saved: true }),
    ),
    nudge: vi.fn(() => ({ note: '继续', text: '自动继续' })),
    maxRounds: 3,
  }
}

/** 验证相同失败参数更换调用标识与键顺序时不会重复执行并记录拒绝回执。 */
it('相同失败参数即使更换调用ID和键顺序也不重复执行，拒绝回执落库后停止', async () => {
  let round = 0
  const advance = vi.fn(async function* () {
    await Promise.resolve()
    round += 1
    yield frame('client_tool.request', {
      calls: [
        {
          call_id: `call-${String(round)}`,
          name: 'dashboard.read_values',
          arguments:
            round === 1 ? { node_id: '', limit: 2 } : { limit: 2, node_id: '' },
        },
      ],
    })
  })
  const input = inputOf(new AbortController())
  input.dispatch.mockRejectedValue(new Error('参数错误'))
  const saveReceipts = vi.fn(async () => {
    await Promise.resolve()
  })
  const sink = sinkOf()
  await runLoop({ ...input, advance, saveReceipts }, sink)
  expect(input.dispatch).toHaveBeenCalledOnce()
  expect(advance).toHaveBeenCalledTimes(2)
  expect(saveReceipts).toHaveBeenLastCalledWith('test-session', [
    expect.objectContaining({
      call_id: 'call-2',
      output: expect.objectContaining({ execution: 'not_started' }),
    }),
  ])
  expect(sink.onError).toHaveBeenCalledWith(expect.stringContaining('相同参数'))
})

/** 验证重复失败后其余工作面操作标为未开始且不对 MCP 伪造回执。 */
it('重复失败后其余工作面操作标为未开始，MCP 不会收到伪造回执', async () => {
  const input = inputOf(new AbortController())
  let requests = 0
  /** 产出首轮与次轮包含重复失败调用的工具请求流。 */
  const advance = async function* () {
    await Promise.resolve()
    requests += 1
    yield frame('client_tool.request', {
      calls:
        requests === 1
          ? [{ call_id: 'first', name: 'test.read', arguments: {} }]
          : [
              { call_id: 'again', name: 'test.read', arguments: {} },
              { call_id: 'later', name: 'test.other', arguments: {} },
              { call_id: 'protected', name: 'mcp.demo.update', arguments: {} },
            ],
    })
  }
  const saveReceipts = vi.fn(() => Promise.resolve())
  input.dispatch.mockRejectedValue(new Error('参数错误'))
  await runLoop({ ...input, advance, saveReceipts }, sinkOf())
  expect(input.dispatch).toHaveBeenCalledOnce()
  expect(saveReceipts).toHaveBeenLastCalledWith('test-session', [
    expect.objectContaining({
      call_id: 'again',
      output: expect.objectContaining({
        code: 'repeated_failed_call',
        execution: 'not_started',
      }),
    }),
    expect.objectContaining({
      call_id: 'later',
      output: expect.objectContaining({
        code: 'batch_stopped_after_repeat',
        execution: 'not_started',
      }),
    }),
  ])
})

/** 测试回合在不同阶段取消及异常情况下的停止行为。 */
describe('回合取消', () => {
  /** 验证缺少独立回执协议或确认桥时仍沿用推进请求回填结果。 */
  it.each([false, true])(
    '没有独立回执协议或MCP确认桥时仍按原协议回填：%s',
    async (isMcp) => {
      let round = 0
      const bodies: LoopBody[] = []
      const advance = vi.fn(async function* (_id: string, body: LoopBody) {
        bodies.push(body)
        await Promise.resolve()
        round += 1
        yield round === 3
          ? frame('turn.done', { reply: '已核对失败' })
          : frame('client_tool.request', {
              calls: [
                {
                  call_id: `receipt-${String(round)}`,
                  name: isMcp ? 'mcp.demo.update' : 'dashboard.read_values',
                  arguments: {},
                },
              ],
            })
      })
      const input = inputOf(new AbortController())
      input.dispatch.mockRejectedValue(new Error('实际失败'))
      const saveReceipts = isMcp
        ? vi.fn(async () => {
            await Promise.resolve()
          })
        : undefined
      const sink = sinkOf()
      await runLoop(
        { ...input, advance, saveReceipts, nudge: () => null },
        sink,
      )
      expect(input.dispatch).toHaveBeenCalledTimes(2)
      expect(bodies[2]?.tool_results).toEqual([
        { call_id: 'receipt-2', error: '实际失败' },
      ])
      expect(sink.onDone).toHaveBeenCalledWith('已核对失败')
    },
  )
  /** 验证参数修正后继续执行且成功读取不被视为失败重试。 */
  it('参数修正后仍能继续，成功的相同读取不被当成失败重试', async () => {
    let round = 0
    const advance = vi.fn(async function* () {
      await Promise.resolve()
      round += 1
      yield round === 4
        ? frame('turn.done', { reply: '已读回' })
        : frame('client_tool.request', {
            calls: [
              {
                call_id: `read-${String(round)}`,
                name: 'dashboard.read_values',
                arguments: {
                  node_id: round === 1 ? 'bad' : 'good',
                  fields: ['value', 0],
                },
              },
            ],
          })
    })
    const input = inputOf(new AbortController())
    input.dispatch
      .mockRejectedValueOnce(new Error('目标错误'))
      .mockResolvedValue({ value: 42 })
    const sink = sinkOf()
    await runLoop(
      {
        ...input,
        advance,
        maxRounds: 5,
        nudge: () => null,
        saveReceipts: async () => {
          await Promise.resolve()
        },
      },
      sink,
    )
    expect(input.dispatch).toHaveBeenCalledTimes(3)
    expect(sink.onDone).toHaveBeenCalledWith('已读回')
    expect(sink.onError).not.toHaveBeenCalled()
  })
  /** 验证预取消时跳过收流、读取工作面和工具派发。 */
  it('预取消不收流、读工作面或派发工具', async () => {
    const controller = new AbortController()
    controller.abort()
    const advance = vi.fn(async function* () {
      await Promise.resolve()
      yield REQUEST
    })
    const input = inputOf(controller)
    const sink = sinkOf()
    await runLoop({ ...input, advance }, sink)
    expect(advance).not.toHaveBeenCalled()
    expect(input.envelope).not.toHaveBeenCalled()
    expect(input.dispatch).not.toHaveBeenCalled()
    expect(input.nudge).not.toHaveBeenCalled()
    expect(sink.onError).not.toHaveBeenCalled()
  })

  /** 验证收流期间取消后不再处理后续工具调用帧。 */
  it('收流期间取消不处理取消后收到的工具帧', async () => {
    const controller = new AbortController()
    const advance = vi.fn(async function* () {
      await Promise.resolve()
      yield frame('message.delta', { channel: 'text', text: '开始配置' })
      controller.abort()
      yield REQUEST
    })
    const input = inputOf(controller)
    const sink = sinkOf()
    await runLoop({ ...input, advance }, sink)
    expect(sink.onDelta).toHaveBeenCalledWith('text', '开始配置')
    expect(input.dispatch).not.toHaveBeenCalled()
    expect(advance).toHaveBeenCalledOnce()
    expect(input.nudge).not.toHaveBeenCalled()
  })

  /** 验证首个工具执行期间取消时保留成功回执并停止后续工具与续推。 */
  it('第一工具执行期间取消保留其成功回执，停止第二工具与续推', async () => {
    const controller = new AbortController()
    const advance = vi.fn(async function* () {
      await Promise.resolve()
      yield REQUEST
    })
    const input = inputOf(controller)
    input.dispatch.mockImplementation(async () => {
      await Promise.resolve()
      controller.abort()
      return { saved: true }
    })
    const sink = sinkOf()
    await runLoop({ ...input, advance }, sink)
    expect(input.dispatch).toHaveBeenCalledOnce()
    expect(sink.onToolsRun).toHaveBeenCalledWith([
      expect.objectContaining({
        name: 'dashboard.write_binding',
        state: 'succeeded',
        output: '{"saved":true}',
      }),
    ])
    expect(advance).toHaveBeenCalledOnce()
    expect(input.envelope).toHaveBeenCalledOnce()
    expect(input.nudge).not.toHaveBeenCalled()
    expect(sink.onError).not.toHaveBeenCalled()
  })

  /** 验证同流块步骤回调触发取消后跳过后续工具帧。 */
  it('同一流块内步骤回调触发取消时不处理后续工具帧', async () => {
    const controller = new AbortController()
    const advance = vi.fn(async function* () {
      await Promise.resolve()
      yield frame('step', { name: 'read', state: 'succeeded' }) + REQUEST
    })
    const input = inputOf(controller)
    const sink = sinkOf()
    sink.onStep.mockImplementation(() => controller.abort())
    await runLoop({ ...input, advance }, sink)
    expect(sink.onStep).toHaveBeenCalledOnce()
    expect(input.dispatch).not.toHaveBeenCalled()
    expect(advance).toHaveBeenCalledOnce()
  })

  /** 验证工具失败期间取消时保留失败回执并停止后续工具与续推。 */
  it('工具失败期间取消保留失败回执，停止其余工具与续推', async () => {
    const controller = new AbortController()
    const advance = vi.fn(async function* () {
      await Promise.resolve()
      yield REQUEST
    })
    const input = inputOf(controller)
    input.dispatch.mockImplementation(async () => {
      await Promise.resolve()
      controller.abort()
      throw new Error('配置冲突')
    })
    const sink = sinkOf()
    await runLoop({ ...input, advance }, sink)
    expect(input.dispatch).toHaveBeenCalledOnce()
    expect(sink.onToolsRun).toHaveBeenCalledWith([
      expect.objectContaining({ state: 'failed', error: '配置冲突' }),
    ])
    expect(advance).toHaveBeenCalledOnce()
    expect(input.nudge).not.toHaveBeenCalled()
  })

  /** 验证收到完成帧后取消时保留答复且不再触发计划催促。 */
  it('已收到完成帧时取消保留答复且不自动催计划', async () => {
    const controller = new AbortController()
    const advance = vi.fn(async function* () {
      await Promise.resolve()
      yield frame('turn.done', { reply: '当前步骤已完成' })
    })
    const input = inputOf(controller)
    const sink = sinkOf()
    sink.onDone.mockImplementation(() => controller.abort())
    await runLoop({ ...input, advance }, sink)
    expect(sink.onDone).toHaveBeenCalledWith('当前步骤已完成')
    expect(input.nudge).not.toHaveBeenCalled()
    expect(sink.onNote).not.toHaveBeenCalled()
    expect(advance).toHaveBeenCalledOnce()
  })

  /** 验证流因取消抛出中止异常时静默正常停止。 */
  it('流因取消抛出异常时正常停止', async () => {
    const controller = new AbortController()
    const advance = vi.fn(async function* () {
      await Promise.resolve()
      yield frame('message.delta', { text: '开始配置' })
      controller.abort()
      throw new DOMException('已取消', 'AbortError')
    })
    const input = inputOf(controller)
    const sink = sinkOf()
    await expect(runLoop({ ...input, advance }, sink)).resolves.toBeUndefined()
    expect(input.dispatch).not.toHaveBeenCalled()
    expect(sink.onError).not.toHaveBeenCalled()
  })

  /** 验证非取消导致的网络异常仍向外抛出。 */
  it('未取消的网络异常仍交给调用方处理', async () => {
    const controller = new AbortController()
    const advance = vi.fn(async function* () {
      await Promise.resolve()
      yield frame('message.delta', { text: '开始配置' })
      throw new Error('offline')
    })
    await expect(
      runLoop({ ...inputOf(controller), advance }, sinkOf()),
    ).rejects.toThrow('offline')
  })
})

/** 测试已执行工具回执单独持久化时的保存与错误上报行为。 */
describe('实际回执单独保存', () => {
  /** 验证取消后仅保存已执行工具的回执且不再续推。 */
  it('取消后仅保存实际执行的第一项，不再advance', async () => {
    const controller = new AbortController()
    const input = inputOf(controller)
    input.dispatch.mockImplementation(async () => {
      await Promise.resolve()
      controller.abort()
      return { is_saved: false }
    })
    const advance = vi.fn(async function* () {
      await Promise.resolve()
      yield REQUEST
    })
    const saveReceipts = vi.fn(async () => {
      await Promise.resolve()
    })
    const sink = sinkOf()
    await runLoop({ ...input, advance, saveReceipts }, sink)
    expect(saveReceipts).toHaveBeenCalledWith('test-session', [
      { call_id: 'w1', output: { is_saved: false } },
    ])
    expect(input.dispatch).toHaveBeenCalledOnce()
    expect(advance).toHaveBeenCalledOnce()
  })

  /** 验证回执持久化失败时即使已取消也如实报错。 */
  it('回执保存失败如实报告，取消也不能掩盖未持久化', async () => {
    const controller = new AbortController()
    const input = inputOf(controller)
    input.dispatch.mockImplementation(async () => {
      await Promise.resolve()
      controller.abort()
      throw new Error('保存失败')
    })
    const advance = vi.fn(async function* () {
      await Promise.resolve()
      yield REQUEST
    })
    const saveReceipts = vi.fn(async () => {
      await Promise.resolve()
      throw new Error('离线')
    })
    const sink = sinkOf()
    await runLoop({ ...input, advance, saveReceipts }, sink)
    expect(saveReceipts).toHaveBeenCalledWith('test-session', [
      { call_id: 'w1', error: '保存失败' },
    ])
    expect(sink.onError).toHaveBeenCalledWith(
      expect.stringContaining('执行结果未保存到历史'),
    )
    expect(advance).toHaveBeenCalledOnce()
  })
})

/** 测试正常回合中回执持久化先于下一轮推进的顺序约束。 */
describe('正常回合回执先于续推', () => {
  /** 验证工具回执先于下一轮推进请求完成持久化。 */
  it('真实回执持久化后才推进', async () => {
    const controller = new AbortController()
    const input = inputOf(controller)
    const order: string[] = []
    let rounds = 0
    const advance = vi.fn(async function* () {
      await Promise.resolve()
      order.push('advance')
      rounds += 1
      yield rounds === 1 ? REQUEST : frame('turn.done', { reply: '已修改草稿' })
    })
    const saveReceipts = vi.fn(async () => {
      await Promise.resolve()
      order.push('receipts')
    })
    await runLoop(
      { ...input, advance, saveReceipts, nudge: () => null },
      sinkOf(),
    )
    expect(order).toEqual(['advance', 'receipts', 'advance'])
    expect(saveReceipts).toHaveBeenCalledOnce()
    expect(input.dispatch).toHaveBeenCalledTimes(2)
  })
  /** 验证批次中出现未知回执状态时先保存已执行结果并停止续推。 */
  it('一批中回执状态未知时先保存已执行结果，停止后续工具和续推', async () => {
    const input = inputOf(new AbortController())
    const advance = vi.fn(async function* () {
      await Promise.resolve()
      yield frame('client_tool.request', {
        calls: [
          { call_id: 'w1', name: 'dashboard.write_binding', arguments: {} },
          { call_id: 'w2', name: 'mcp.test.write', arguments: {} },
          { call_id: 'w3', name: 'dashboard.write_binding', arguments: {} },
        ],
      })
    })
    input.dispatch
      .mockResolvedValueOnce({ saved: true })
      .mockRejectedValueOnce(new ToolReceiptUnavailableError('执行状态未确认'))
    const saveReceipts = vi.fn().mockResolvedValue(undefined)
    const sink = sinkOf()
    await runLoop({ ...input, advance, saveReceipts }, sink)
    expect(input.dispatch).toHaveBeenCalledTimes(2)
    expect(saveReceipts).toHaveBeenCalledExactlyOnceWith('test-session', [
      { call_id: 'w1', output: { saved: true } },
    ])
    expect(advance).toHaveBeenCalledOnce()
    expect(input.nudge).not.toHaveBeenCalled()
    expect(sink.onError).toHaveBeenCalledWith('执行状态未确认')
  })
})

/** 测试无法识别的工具调用载荷防御行为。 */
describe('认不出的工具调用', () => {
  /** 验证残缺或非法工具调用载荷会报错停止且不发起续推。 */
  it.each([
    [{ calls: [{ foo: 1 }] }],
    [{ calls: 'x' }],
    [{ calls: [{ call_id: 'w1', name: 'a' }, { call_id: 'w2' }] }],
  ])('%j 停下并说清楚，不拿空/残缺回执去续推', async (body) => {
    const controller = new AbortController()
    const advance = vi.fn(async function* () {
      await Promise.resolve()
      yield frame('client_tool.request', body)
    })
    const input = inputOf(controller)
    const sink = sinkOf()
    await runLoop({ ...input, advance }, sink)
    expect(advance).toHaveBeenCalledOnce()
    expect(input.dispatch).not.toHaveBeenCalled()
    expect(sink.onError).toHaveBeenCalledOnce()
    expect(sink.onError.mock.calls[0]?.[0]).toContain('无法识别')
  })
})
