/** @fileoverview 台账公式重算任务的启动、进度跟踪与终态回执处理。 */

import { onBeforeUnmount, ref, watch, type Ref } from 'vue'
import type { DatasetRecomputeJob } from '@dt/contracts'
import type { useToast } from '@dt/ui'

import * as dataset from '@/api/dataset'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'
import { recomputeReceipt } from './recordView'
import type { RecordsView } from './useRecords'

export const RECOMPUTE_POLL_MS = 1500 // 重算进度查询间隔（毫秒）

/** 重算任务状态与启动控制接口。 */
export interface RecomputeTask {
  /** 当前是否存在运行中的重算任务。 */
  running: Ref<boolean>
  start: () => Promise<void>
}

/** 重算任务生命周期回调集合。 */
export interface RecomputeHooks {
  /** 启动重算失败时的回调。 */
  onStartFailed: (message: string) => void
  /** 重算任务进入终态时的回调。 */
  onFinished: (job: DatasetRecomputeJob) => Promise<void>
}

/** 重算任务控制器内部上下文。 */
interface Ctx {
  tableId: () => string
  hooks: RecomputeHooks
  running: Ref<boolean>
  raced: RacedFetch
  timer: ReturnType<typeof setTimeout> | null
  disposed: boolean
}

/**
 * 停止重算进度定时查询。
 * @param ctx 任务上下文
 */
function stopPolling(ctx: Ctx): void {
  if (ctx.timer !== null) clearTimeout(ctx.timer)
  ctx.timer = null
}

/**
 * 在任务仍在运行时安排下一次进度查询。
 * @param ctx 任务上下文
 */
function schedule(ctx: Ctx): void {
  stopPolling(ctx)
  if (ctx.disposed || !ctx.running.value) return
  ctx.timer = setTimeout(() => {
    void poll(ctx)
  }, RECOMPUTE_POLL_MS)
}

/**
 * 查询一次重算任务进度并在终态时触发回调。
 * @param ctx 任务上下文
 */
async function poll(ctx: Ctx): Promise<void> {
  stopPolling(ctx)
  const seen: { job: DatasetRecomputeJob | null; isOver: boolean } = {
    job: null,
    isOver: false,
  }
  await ctx.raced.run(
    (signal) => dataset.getDatasetRecompute(ctx.tableId(), signal),
    {
      ok: (job) => {
        seen.isOver = job === null || job.status !== 'running'
        seen.job = job
      },
      fail: () => undefined,
      settled: () => undefined,
    },
  )
  if (ctx.disposed) return
  if (!seen.isOver) {
    schedule(ctx)
    return
  }
  ctx.running.value = false
  if (seen.job !== null) await ctx.hooks.onFinished(seen.job)
}

/**
 * 恢复跟踪当前台账已有的运行中重算任务。
 * @param ctx 任务上下文
 */
async function resume(ctx: Ctx): Promise<void> {
  await ctx.raced.run(
    (signal) => dataset.getDatasetRecompute(ctx.tableId(), signal),
    {
      ok: (job) => {
        ctx.running.value = job?.status === 'running'
      },
      fail: () => undefined,
      settled: () => schedule(ctx),
    },
  )
}

/**
 * 发起新的台账重算任务并开始进度跟踪。
 * @param ctx 任务上下文
 */
async function start(ctx: Ctx): Promise<void> {
  if (ctx.running.value) return
  const originId = ctx.tableId()
  ctx.raced.cancel()
  stopPolling(ctx)
  ctx.running.value = true
  try {
    await dataset.startDatasetRecompute(originId)
  } catch (caught) {
    if (ctx.tableId() !== originId) return
    ctx.running.value = false
    if (!ctx.disposed) ctx.hooks.onStartFailed(describeError(caught))
    return
  }
  if (ctx.disposed || ctx.tableId() !== originId) return
  schedule(ctx)
}

/**
 * 展示重算任务终态提示、更新过期状态并刷新当前页数据。
 * @param job 终态重算任务
 * @param deps 消息提示与数据视图依赖
 */
export async function reportRecompute(
  job: DatasetRecomputeJob,
  deps: { toast: ReturnType<typeof useToast>; records: RecordsView },
): Promise<void> {
  if (job.status === 'failed') deps.toast.error(job.message)
  else {
    const receipt = recomputeReceipt(job)
    if (receipt.isPartial) deps.toast.warning(receipt.text)
    else {
      deps.toast.success(receipt.text)
      deps.records.isStale.value = false
    }
  }
  await deps.records.refresh()
}

/**
 * 创建指定台账的公式重算任务控制器。
 * @param tableId 获取目标台账 ID 的函数
 * @param hooks 启动失败与终态回调
 */
export function useRecompute(
  tableId: () => string,
  hooks: RecomputeHooks,
): RecomputeTask {
  const ctx: Ctx = {
    tableId,
    hooks,
    running: ref(false),
    raced: useRacedFetch(),
    timer: null,
    disposed: false,
  }
  watch(
    tableId,
    (id) => {
      ctx.raced.cancel()
      stopPolling(ctx)
      ctx.running.value = false
      if (id !== '') void resume(ctx)
    },
    { immediate: true },
  )
  onBeforeUnmount(() => {
    ctx.disposed = true
    ctx.raced.cancel()
    stopPolling(ctx)
  })
  return { running: ctx.running, start: () => start(ctx) }
}
