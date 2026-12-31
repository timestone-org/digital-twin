/** @fileoverview 批量定时的保留与统一策略、逐项修订和读取取消保护。 */
import type { ModelingSchedule } from '@dt/contracts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BizError, TransportError } from '@/api/client'
import * as workflow from '@/api/modelingWorkflow'
import {
  disablePipelineSchedule,
  enablePipelineSchedule,
} from '@/pages/Modeling/Pipelines/scripts/pipelineBatchSchedule'
import type { PipelineBatchScheduleDraft } from '@/pages/Modeling/Pipelines/scripts/pipelineBatchSchedule'
import {
  ModelingBatchRejected,
  ModelingBatchSkipped,
  ModelingBatchStopped,
} from '@/pages/Modeling/scripts/modelingBatch'
import type { ModelingBatchContext } from '@/pages/Modeling/scripts/modelingBatch'

// 默认批量定时策略草稿
const DEFAULT: PipelineBatchScheduleDraft = {
  strategy: 'preserve',
  intervalMinutes: 1440,
  autoPublish: false,
}
/**
 * 构造测试用定时训练配置对象。
 * @param changes 需要覆盖的定时配置字段
 */
function schedule(changes: Partial<ModelingSchedule> = {}): ModelingSchedule {
  return {
    pipeline_id: 'p1',
    is_enabled: false,
    interval_minutes: 30,
    auto_publish: true,
    next_run_at: null,
    last_run_at: null,
    last_run_id: null,
    last_error: null,
    revision: 6,
    updated_at: null,
    ...changes,
  }
}
/**
 * 构造支持取消控制的批量任务执行上下文。
 * @param controller 用于中止任务的信号控制器
 */
function context(controller = new AbortController()): ModelingBatchContext {
  /** 确认当前批次仍处于活动状态，已中止时抛出停止异常。 */
  function ensureActive(): void {
    if (controller.signal.aborted) throw new ModelingBatchStopped('读取已取消')
  }
  return {
    confirm: () => Promise.resolve(true),
    /**
     * 在活动状态检查与取消信号保护下执行异步读取任务。
     * @param load 接收取消信号的读取函数
     */
    async read<TResult>(
      load: (signal: AbortSignal) => Promise<TResult>,
    ): Promise<TResult> {
      ensureActive()
      const value = await load(controller.signal)
      ensureActive()
      return value
    },
    ensureActive,
    isActive: () => !controller.signal.aborted,
  }
}
beforeEach(() => {
  vi.spyOn(workflow, 'getModelingSchedule').mockResolvedValue(schedule())
  vi.spyOn(workflow, 'saveModelingSchedule').mockResolvedValue(
    schedule({ revision: 7 }),
  )
})
afterEach(() => vi.restoreAllMocks())
/** 验证默认策略保留已有周期和自动发布并沿用读取到的修订号。 */
it('默认保留已有周期和自动发布，使用该项读取的修订号', async () => {
  await enablePipelineSchedule('p1', DEFAULT, context(), true)
  expect(workflow.getModelingSchedule).toHaveBeenCalledWith(
    'p1',
    expect.any(AbortSignal),
  )
  expect(workflow.saveModelingSchedule).toHaveBeenCalledWith('p1', {
    is_enabled: true,
    interval_minutes: 30,
    auto_publish: true,
    expected_revision: 6,
  })
})
/** 验证仅未配置项采用默认周期且不默认启用自动发布。 */
it('只有未配置项采用下方默认值，不默认启用自动发布', async () => {
  vi.mocked(workflow.getModelingSchedule).mockResolvedValue(
    schedule({ revision: 0, interval_minutes: 60, auto_publish: false }),
  )
  await enablePipelineSchedule('p1', DEFAULT, context(), false)
  expect(workflow.saveModelingSchedule).toHaveBeenCalledWith('p1', {
    is_enabled: true,
    interval_minutes: 1440,
    auto_publish: false,
    expected_revision: 0,
  })
})
/** 验证仅在明确选择统一策略时覆盖工作流已有定时配置。 */
it('明确统一策略才覆盖已有配置', async () => {
  await enablePipelineSchedule(
    'p1',
    { strategy: 'replace', intervalMinutes: 60, autoPublish: false },
    context(),
    false,
  )
  expect(workflow.saveModelingSchedule).toHaveBeenCalledWith('p1', {
    is_enabled: true,
    interval_minutes: 60,
    auto_publish: false,
    expected_revision: 6,
  })
})
/** 验证目标已启用且配置与策略一致时跳过写入以保留下次执行时间。 */
it.each(['preserve', 'replace'] as const)(
  '已启用且%s设置一致时跳过，保留下次执行时间',
  async (strategy) => {
    vi.mocked(workflow.getModelingSchedule).mockResolvedValue(
      schedule({ is_enabled: true, next_run_at: '2026-11-05T00:00:00Z' }),
    )
    await expect(
      enablePipelineSchedule(
        'p1',
        { strategy, intervalMinutes: 30, autoPublish: true },
        context(),
        true,
      ),
    ).rejects.toBeInstanceOf(ModelingBatchSkipped)
    expect(workflow.saveModelingSchedule).not.toHaveBeenCalled()
  },
)
/** 验证无发布权限时拒绝操作而不强行关闭已有自动发布。 */
it('无发布权限不会把已有自动发布强清为false', async () => {
  await expect(
    enablePipelineSchedule('p1', DEFAULT, context(), false),
  ).rejects.toBeInstanceOf(ModelingBatchRejected)
  expect(workflow.saveModelingSchedule).not.toHaveBeenCalled()
})
/** 验证无发布权限时同样禁止通过统一策略开启自动发布。 */
it('无发布权限也不能通过统一策略开启自动发布', async () => {
  await expect(
    enablePipelineSchedule(
      'p1',
      { ...DEFAULT, strategy: 'replace', autoPublish: true },
      context(),
      false,
    ),
  ).rejects.toBeInstanceOf(ModelingBatchRejected)
  expect(workflow.saveModelingSchedule).not.toHaveBeenCalled()
})
/** 验证关闭定时规则时保留原周期与自动发布而不重置为默认值。 */
it('关闭规则保留每项周期及自动发布，不重置成默认值', async () => {
  vi.mocked(workflow.getModelingSchedule).mockResolvedValue(
    schedule({ is_enabled: true, interval_minutes: 120, revision: 11 }),
  )
  await disablePipelineSchedule('p1', context())
  expect(workflow.saveModelingSchedule).toHaveBeenCalledWith('p1', {
    is_enabled: false,
    interval_minutes: 120,
    auto_publish: true,
    expected_revision: 11,
  })
})
/** 验证已关闭且未配置的规则直接跳过而不创建空记录。 */
it('已关闭规则正常跳过，不创建空规则', async () => {
  vi.mocked(workflow.getModelingSchedule).mockResolvedValue(
    schedule({ revision: 0 }),
  )
  await expect(disablePipelineSchedule('p1', context())).rejects.toBeInstanceOf(
    ModelingBatchSkipped,
  )
  expect(workflow.saveModelingSchedule).not.toHaveBeenCalled()
})
/** 验证修订号冲突会直接向上抛出，不覆盖也不自动重试。 */
it('修订冲突向调用方报告且不覆盖、不自动重试', async () => {
  const conflict = new BizError(41445, '规则已变更', 409, 'trace')
  vi.mocked(workflow.saveModelingSchedule).mockRejectedValue(conflict)
  await expect(
    enablePipelineSchedule('p1', DEFAULT, context(), true),
  ).rejects.toBe(conflict)
  expect(workflow.getModelingSchedule).toHaveBeenCalledOnce()
  expect(workflow.saveModelingSchedule).toHaveBeenCalledOnce()
})
/** 验证读取当前定时配置失败时不发起任何写入请求。 */
it('读取失败不发送写请求', async () => {
  const failure = new TransportError(503, '读取不可用')
  vi.mocked(workflow.getModelingSchedule).mockRejectedValue(failure)
  await expect(disablePipelineSchedule('p1', context())).rejects.toBe(failure)
  expect(workflow.saveModelingSchedule).not.toHaveBeenCalled()
})
/** 验证读取返回前取消批次时会中止后续更新写入。 */
it('GET返回前取消批次时不发PUT', async () => {
  let complete: ((value: ModelingSchedule) => void) | undefined
  vi.mocked(workflow.getModelingSchedule).mockImplementation(
    () =>
      new Promise<ModelingSchedule>((resolve) => {
        complete = resolve
      }),
  )
  const controller = new AbortController()
  const pending = enablePipelineSchedule(
    'p1',
    DEFAULT,
    context(controller),
    true,
  )
  controller.abort()
  complete?.(schedule())
  await expect(pending).rejects.toBeInstanceOf(ModelingBatchStopped)
  expect(workflow.saveModelingSchedule).not.toHaveBeenCalled()
})
