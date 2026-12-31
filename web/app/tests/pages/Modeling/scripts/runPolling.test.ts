/** @fileoverview 运行轮询的启停、并发隔离、退避重试与节点预览缓存行为。 */
import type { ModelingNodeRun, ModelingRun } from '@dt/contracts'
import * as ui from '@dt/ui'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'

import { BizError } from '@/api/client'
import * as modeling from '@/api/modeling'
import { useRunPolling } from '@/pages/Modeling/Canvas/scripts/useRunPolling'

const STAMP = '2026-01-01T00:00:00.000Z' // 测试用固定 UTC 时间戳

/**
 * 构造测试用建模运行记录。
 * @param over 需要覆盖的运行字段
 */
function run(over: Partial<ModelingRun> = {}): ModelingRun {
  return {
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
    graph: { format_version: '1', nodes: [], edges: [] },
    nodes: [],
    ...over,
  }
}

/** 创建并挂载提示消息桩对象。 */
function toaster() {
  const toast = {
    info: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn(),
    clear: vi.fn(),
    toasts: { value: [] },
  }
  vi.spyOn(ui, 'useToast').mockReturnValue(toast as never)
  return toast
}

/** 二次确认弹窗请求参数。 */
interface AskRequest {
  title?: string
  message: string
  danger?: boolean
}

/**
 * 创建并注入返回预设结果的确认弹窗桩函数。
 * @param answer 预设的确认结果
 */
function asker(answer: boolean) {
  const ask = vi
    .fn<(request: AskRequest) => Promise<boolean>>()
    .mockResolvedValue(answer)
  vi.spyOn(ui, 'useConfirm').mockReturnValue({
    ask,
    pending: { value: null },
    resolve: vi.fn(),
  } as never)
  return ask
}

/** 挂载使用运行轮询组合函数的测试宿主组件。 */
function setup() {
  let runner!: ReturnType<typeof useRunPolling>
  const wrapper = mount(
    defineComponent({
      /** 初始化运行轮询实例并返回空渲染函数。 */
      setup() {
        runner = useRunPolling()
        return () => h('div')
      },
    }),
  )
  return { runner, wrapper }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** 验证运行监控轮询的启停、切换隔离与卸载清理行为。 */
describe('盯着一次运行', () => {
  /** 验证停止轮询后迟到的成功响应不会恢复状态或轮询。 */
  it('停表后同一运行的迟到成功回包不能恢复状态或轮询', async () => {
    let finish: ((value: ModelingRun) => void) | undefined
    const get = vi.spyOn(modeling, 'getModelingRun').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const { runner, wrapper } = setup()
    runner.watchRun(run())
    await vi.advanceTimersByTimeAsync(1000)
    runner.stop()
    runner.run.value = null
    finish?.(run())
    await vi.advanceTimersByTimeAsync(5000)
    expect(runner.run.value).toBeNull()
    expect(get).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  /** 验证切换运行后迟到的取消回执不会覆盖当前运行。 */
  it('切换运行后迟到取消回执不替换当前运行', async () => {
    asker(true)
    let finish: ((value: ModelingRun) => void) | undefined
    vi.spyOn(modeling, 'cancelModelingRun').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const { runner, wrapper } = setup()
    runner.watchRun(run())
    const cancelling = runner.cancel()
    await Promise.resolve()
    expect(finish).toBeDefined()
    runner.watchRun(run({ id: 'r2', status: 'succeeded' }))
    finish?.(run({ status: 'cancelled' }))
    await cancelling
    expect(runner.run.value?.id).toBe('r2')
    wrapper.unmount()
  })

  /** 验证取消训练前先弹出危险确认且拒绝确认时不提交取消请求。 */
  it('取消训练前先弹出危险确认，拒绝时不提交取消请求', async () => {
    const ask = asker(false)
    const cancelSpy = vi.spyOn(modeling, 'cancelModelingRun')
    const { runner, wrapper } = setup()
    runner.watchRun(run({ status: 'running' }))
    await runner.cancel()
    expect(ask).toHaveBeenCalledWith(
      expect.objectContaining({ title: '取消训练', danger: true }),
    )
    expect(cancelSpy).not.toHaveBeenCalled()
    expect(runner.isCancelling.value).toBe(false)
    wrapper.unmount()
  })

  /** 验证取消请求在途或状态已为 cancelling 时阻止重复发送取消请求。 */
  it('取消请求在途或状态为 cancelling 时不重复发送取消请求', async () => {
    const ask = asker(true)
    let finish: ((value: ModelingRun) => void) | undefined
    const cancelSpy = vi
      .spyOn(modeling, 'cancelModelingRun')
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      )
    const { runner, wrapper } = setup()
    runner.watchRun(run({ status: 'running' }))
    const first = runner.cancel()
    await Promise.resolve()
    expect(runner.isCancelling.value).toBe(true)
    expect(cancelSpy).toHaveBeenCalledTimes(1)

    await runner.cancel()
    expect(cancelSpy).toHaveBeenCalledTimes(1)
    expect(ask).toHaveBeenCalledTimes(1)

    finish?.(run({ status: 'cancelling' }))
    await first
    expect(runner.isCancelling.value).toBe(false)
    expect(runner.run.value?.status).toBe('cancelling')

    await runner.cancel()
    expect(cancelSpy).toHaveBeenCalledTimes(1)
    expect(ask).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  /** 验证自动发布未完成时持续轮询并在完成后停止。 */
  it('训练成功但自动发布仍在进行时继续轮询，发布完成后停止', async () => {
    const get = vi
      .spyOn(modeling, 'getModelingRun')
      .mockResolvedValueOnce(
        run({ status: 'succeeded', publication_status: 'pending' }),
      )
      .mockResolvedValue(
        run({ status: 'succeeded', publication_status: 'published' }),
      )
    const { runner, wrapper } = setup()
    runner.watchRun(run({ status: 'succeeded', publication_status: 'pending' }))
    await vi.advanceTimersByTimeAsync(3000)
    expect(get).toHaveBeenCalledTimes(2)
    expect(runner.run.value?.publication_status).toBe('published')
    wrapper.unmount()
  })

  /** 验证发起训练并发布时透传自动发布意图参数。 */
  it('训练并发布将自动发布意图提交给服务端', async () => {
    const start = vi
      .spyOn(modeling, 'startModelingRun')
      .mockResolvedValue(run())
    const { runner, wrapper } = setup()
    await runner.start('p1', false, true)
    expect(start).toHaveBeenCalledWith('p1', 'manual', false, true)
    wrapper.unmount()
  })

  /** 验证运行中状态会按间隔持续轮询。 */
  it('还在跑就一拍一拍地问', async () => {
    const get = vi
      .spyOn(modeling, 'getModelingRun')
      .mockResolvedValue(run({ status: 'running' }))
    const { runner } = setup()

    runner.watchRun(run({ status: 'running' }))
    await vi.advanceTimersByTimeAsync(1000)
    await vi.advanceTimersByTimeAsync(1000)

    expect(get).toHaveBeenCalledTimes(2)
  })

  /** 验证运行进入终态后停止继续轮询。 */
  it('跑完了就停表——不然一个开着的画布能整夜打请求', async () => {
    const get = vi
      .spyOn(modeling, 'getModelingRun')
      .mockResolvedValue(run({ status: 'succeeded' }))
    const { runner } = setup()

    runner.watchRun(run({ status: 'running' }))
    await vi.advanceTimersByTimeAsync(1000)
    await vi.advanceTimersByTimeAsync(5000)

    expect(get).toHaveBeenCalledTimes(1)
    expect(runner.run.value?.status).toBe('succeeded')
  })

  /** 验证初始即为终态的运行不会启动轮询。 */
  it('已经是终态的运行根本不开表', async () => {
    const get = vi.spyOn(modeling, 'getModelingRun')
    const { runner } = setup()

    runner.watchRun(run({ status: 'failed' }))
    await vi.advanceTimersByTimeAsync(5000)

    expect(get).not.toHaveBeenCalled()
  })

  /** 验证单次轮询失败后仍会安排后续重试。 */
  it('一次问失败不打断用户，下一拍接着试', async () => {
    const get = vi
      .spyOn(modeling, 'getModelingRun')
      .mockRejectedValueOnce(new Error('网络抖了一下'))
      .mockResolvedValue(run({ status: 'running' }))
    const { runner } = setup()

    runner.watchRun(run({ status: 'running' }))
    await vi.advanceTimersByTimeAsync(1000)
    await vi.advanceTimersByTimeAsync(1000)

    expect(get).toHaveBeenCalledTimes(2)
  })

  /** 验证切换监听目标后旧运行的迟到响应不会覆盖当前状态。 */
  it('换一次运行看之后，上一轮晚到的回包不许盖回去', async () => {
    const settles: ((value: ModelingRun) => void)[] = []
    vi.spyOn(modeling, 'getModelingRun').mockImplementation(
      () =>
        new Promise<ModelingRun>((done) => {
          settles.push(done)
        }),
    )
    const { runner } = setup()

    runner.watchRun(run({ id: 'r1', status: 'running' }))
    await vi.advanceTimersByTimeAsync(1000)
    runner.watchRun(run({ id: 'r2', status: 'failed' }))
    settles[0]?.(run({ id: 'r1', status: 'succeeded' }))
    await vi.advanceTimersByTimeAsync(0)

    expect(runner.run.value?.id).toBe('r2')
    expect(runner.run.value?.status).toBe('failed')
  })

  /** 验证卸载时在途请求失败后不再安排后续轮询。 */
  it('卸载时那一拍还在飞，它落地之后也不许再排下一拍', async () => {
    const fails: ((reason: Error) => void)[] = []
    const get = vi.spyOn(modeling, 'getModelingRun').mockImplementation(
      () =>
        new Promise<ModelingRun>((_ok, fail) => {
          fails.push(fail)
        }),
    )
    const { runner, wrapper } = setup()

    runner.watchRun(run({ status: 'running' }))
    await vi.advanceTimersByTimeAsync(1000)
    wrapper.unmount()
    fails[0]?.(new Error('已取消'))
    await vi.advanceTimersByTimeAsync(10_000)

    expect(get).toHaveBeenCalledTimes(1)
  })

  /** 验证组件卸载后停止轮询且不再发起请求。 */
  it('组件卸下时停表，卸载之后不再打请求', async () => {
    const get = vi
      .spyOn(modeling, 'getModelingRun')
      .mockResolvedValue(run({ status: 'running' }))
    const { runner, wrapper } = setup()

    runner.watchRun(run({ status: 'running' }))
    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(5000)

    expect(get).not.toHaveBeenCalled()
  })
})

/** 验证节点结果预览的缓存、并发读取与切换清理行为。 */
describe('节点结果', () => {
  /** 构造测试用节点运行结果。 */
  function nodeRun(): ModelingNodeRun {
    return {
      node_id: 'n1',
      operator: 'src',
      alias: '',
      ordinal: 0,
      status: 'succeeded',
      duration_ms: 12,
      has_preview: true,
      error_text: null,
      preview: { kind: 'frame' },
      is_preview_truncated: false,
      exported_ports: [],
      report: null,
      fitted: null,
    }
  }

  /** 验证同一节点的预览结果读取一次后命中缓存。 */
  it('拉过一次就缓存，同一个节点不重复拉', async () => {
    const get = vi
      .spyOn(modeling, 'getModelingNodeRun')
      .mockResolvedValue(nodeRun())
    const { runner } = setup()
    runner.watchRun(run({ status: 'succeeded' }))

    await runner.loadPreview('n1')
    await runner.loadPreview('n1')

    expect(get).toHaveBeenCalledTimes(1)
    expect(runner.previews.value.get('n1')?.preview).toEqual({ kind: 'frame' })
  })

  /** 验证未监听任何运行时拉取节点结果为空操作。 */
  it('还没有在看任何一次运行时，拉结果是个空操作', async () => {
    const get = vi.spyOn(modeling, 'getModelingNodeRun')
    const { runner } = setup()

    await runner.loadPreview('n1')

    expect(get).not.toHaveBeenCalled()
  })

  /** 验证切换运行后迟到的节点预览不会写入新运行缓存。 */
  it('切换运行后迟到节点预览不写入新运行缓存', async () => {
    let finish: ((value: ModelingNodeRun) => void) | undefined
    vi.spyOn(modeling, 'getModelingNodeRun').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const { runner, wrapper } = setup()
    runner.watchRun(run({ status: 'succeeded' }))
    const loading = runner.loadPreview('n1')
    runner.watchRun(run({ id: 'r2', status: 'succeeded' }))
    finish?.(nodeRun())
    await loading
    expect(runner.previews.value.size).toBe(0)
    wrapper.unmount()
  })

  /** 验证多节点并发读取预览且切换运行时全部中止不回填。 */
  it('不同节点预览并发读取，取消时逐一中止且不回填', async () => {
    const finishes: ((value: ModelingNodeRun) => void)[] = []
    const get = vi.spyOn(modeling, 'getModelingNodeRun').mockImplementation(
      () =>
        new Promise((resolve) => {
          finishes.push(resolve)
        }),
    )
    const { runner, wrapper } = setup()
    runner.watchRun(run({ status: 'succeeded' }))
    const first = runner.loadPreview('n1')
    const second = runner.loadPreview('n2')
    const signals = get.mock.calls.map((call) => call[2])
    expect(signals.map((signal) => signal?.aborted)).toEqual([false, false])
    runner.watchRun(run({ id: 'r2', status: 'succeeded' }))
    expect(signals.map((signal) => signal?.aborted)).toEqual([true, true])
    finishes[0]?.(nodeRun())
    finishes[1]?.({ ...nodeRun(), node_id: 'n2' })
    await Promise.all([first, second])
    expect(runner.previews.value.size).toBe(0)
    wrapper.unmount()
  })

  /** 验证切换运行后清空上一运行的预览缓存。 */
  it('换一次运行看，缓存跟着清掉', async () => {
    vi.spyOn(modeling, 'getModelingNodeRun').mockResolvedValue(nodeRun())
    const { runner } = setup()
    runner.watchRun(run({ id: 'r1', status: 'succeeded' }))
    await runner.loadPreview('n1')

    runner.watchRun(run({ id: 'r2', status: 'succeeded' }))

    expect(runner.previews.value.size).toBe(0)
  })
})

/** 验证运行轮询在状态切换、4xx 终止与连续失败退避下的边界行为。 */
describe('运行轮询的边角', () => {
  /** 验证旧运行的发布收尾响应不会覆盖新发起的训练。 */
  it('发布收尾那一拍不吞掉在飞的新一次训练', async () => {
    let finishStart: ((value: ModelingRun) => void) | undefined
    vi.spyOn(modeling, 'startModelingRun').mockImplementation(
      () =>
        new Promise((resolve) => {
          finishStart = resolve
        }),
    )
    vi.spyOn(modeling, 'getModelingRun').mockResolvedValue(
      run({ status: 'succeeded', publication_status: 'published' }),
    )
    const { runner, wrapper } = setup()
    runner.watchRun(run({ status: 'succeeded', publication_status: 'pending' }))
    const starting = runner.start('p1')
    await vi.advanceTimersByTimeAsync(1000)
    finishStart?.(run({ id: 'r2', status: 'running' }))
    await starting

    expect(runner.isStarting.value).toBe(false)
    expect(runner.run.value?.id).toBe('r2')
    wrapper.unmount()
  })

  /** 验证运行完成时刻仍在途的节点结果仍会写入缓存。 */
  it('运行刚跑完时在飞的节点结果照样落进缓存', async () => {
    let finish: ((value: ModelingNodeRun) => void) | undefined
    vi.spyOn(modeling, 'getModelingRun').mockResolvedValue(
      run({ status: 'succeeded' }),
    )
    vi.spyOn(modeling, 'getModelingNodeRun').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const { runner, wrapper } = setup()
    runner.watchRun(run({ status: 'running' }))
    const loading = runner.loadPreview('n1')
    await vi.advanceTimersByTimeAsync(1000)
    finish?.(nodeRunOf('n1'))
    await loading

    expect(runner.previews.value.has('n1')).toBe(true)
    wrapper.unmount()
  })

  /** 验证遇到 4xx 错误后停止轮询并记录陈旧原因。 */
  it('运行没了（4xx）就停表并标出界面停在旧状态', async () => {
    const get = vi
      .spyOn(modeling, 'getModelingRun')
      .mockRejectedValue(new BizError(40401, '运行不存在', 404, 't'))
    const { runner, wrapper } = setup()
    runner.watchRun(run({ status: 'running' }))
    await vi.advanceTimersByTimeAsync(1000)
    await vi.advanceTimersByTimeAsync(20_000)

    expect(get).toHaveBeenCalledTimes(1)
    expect(runner.staleReason.value).toContain('运行不存在')
    wrapper.unmount()
  })

  /** 验证连续请求失败时轮询间隔逐步退避。 */
  it('连着失败就逐次放慢，不是一秒一次打到天亮', async () => {
    const get = vi
      .spyOn(modeling, 'getModelingRun')
      .mockRejectedValue(new Error('网关超时'))
    const { runner, wrapper } = setup()
    runner.watchRun(run({ status: 'running' }))
    await vi.advanceTimersByTimeAsync(1000)
    await vi.advanceTimersByTimeAsync(1000)
    await vi.advanceTimersByTimeAsync(1000)

    expect(get).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })
})

/** 验证节点结果后台预取失败与用户主动重试的交互契约。 */
describe('节点结果的后台预取', () => {
  /** 验证后台预取失败静默记录原因且不重复拉取。 */
  it('预取失败不弹红条，记下原因，也不跟着每拍重拉', async () => {
    const toast = toaster()
    const get = vi
      .spyOn(modeling, 'getModelingNodeRun')
      .mockRejectedValue(new BizError(50300, '对象存储抖了', 503, 't'))
    const { runner, wrapper } = setup()
    runner.watchRun(run({ status: 'succeeded' }))

    await runner.loadPreview('n1', true)
    await runner.loadPreview('n1', true)

    expect(get).toHaveBeenCalledTimes(1)
    expect(toast.error).not.toHaveBeenCalled()
    expect(runner.previewErrors.value.get('n1')).toContain('对象存储抖了')
    wrapper.unmount()
  })

  /** 验证用户主动打开节点结果时忽略预取失败记录并重新拉取。 */
  it('用户亲手点开时不受预取失败影响，照样重拉', async () => {
    const toast = toaster()
    const get = vi
      .spyOn(modeling, 'getModelingNodeRun')
      .mockRejectedValueOnce(new Error('对象存储抖了'))
      .mockResolvedValue(nodeRunOf('n1'))
    const { runner, wrapper } = setup()
    runner.watchRun(run({ status: 'succeeded' }))

    await runner.loadPreview('n1', true)
    await runner.loadPreview('n1')

    expect(get).toHaveBeenCalledTimes(2)
    expect(runner.previews.value.has('n1')).toBe(true)
    expect(runner.previewErrors.value.has('n1')).toBe(false)
    expect(toast.error).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

/**
 * 按节点标识构造测试用节点运行结果。
 * @param nodeId 节点标识
 */
function nodeRunOf(nodeId: string): ModelingNodeRun {
  return {
    node_id: nodeId,
    operator: 'src',
    alias: '',
    ordinal: 0,
    status: 'succeeded',
    duration_ms: 12,
    has_preview: true,
    error_text: null,
    preview: { kind: 'frame' },
    is_preview_truncated: false,
    exported_ports: [],
    report: null,
    fitted: null,
  }
}
