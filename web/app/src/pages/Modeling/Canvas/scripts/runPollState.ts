/** @fileoverview 运行状态轮询控制，负责终态停表、退避重试与失效状态标记。 */
import type { ModelingRun } from '@dt/contracts'
import type { Ref, ShallowRef } from 'vue'
import { ref, shallowRef } from 'vue'

import { BizError, TransportError } from '@/api/client'
import * as modeling from '@/api/modeling'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import type { RacedFetch } from '@/composables/useRacedFetch'

const POLL_MS = 1000 // 默认轮询间隔毫秒数
const MAX_BACKOFF_MS = 10_000 // 连续失败退避上限毫秒数

const SETTLED = new Set(['succeeded', 'failed', 'cancelled']) // 已结束的运行状态集合
/**
 * 判断运行记录是否已进入终态且发布已完成。
 * @param run 运行记录对象
 */
export function isSettled(run: ModelingRun): boolean {
  return SETTLED.has(run.status) && run.publication_status !== 'pending'
}

/**
 * 判断异常是否属于不可通过重试恢复的终端错误。
 * @param caught 捕获的异常对象
 */
function isTerminalFailure(caught: unknown): boolean {
  if (!(caught instanceof BizError || caught instanceof TransportError))
    return false
  const { status } = caught
  return status >= 400 && status < 500 && status !== 408 && status !== 429
}

/** 运行轮询与节点预览加载的状态容器。 */
export interface PollState {
  generation: number
  /** 连续请求失败次数。 */
  failures: number
  /** 无法刷新最新状态时的提示原因。 */
  staleReason: Ref<string | null>
  run: ShallowRef<ModelingRun | null>
  timer: ShallowRef<ReturnType<typeof setTimeout> | null>
  polling: RacedFetch
  previewLoads: Map<string, RacedFetch>
  isDisposed: boolean
}

/**
 * 停止当前轮询并取消全部在途请求与预览加载。
 * @param state 轮询状态容器
 */
export function stopPolling(state: PollState): void {
  state.generation += 1
  state.failures = 0
  state.staleReason.value = null
  if (state.timer.value !== null) clearTimeout(state.timer.value)
  state.timer.value = null
  state.polling.cancel()
  for (const request of state.previewLoads.values()) request.cancel()
  state.previewLoads.clear()
}

/**
 * 按退避间隔调度下一次运行状态查询。
 * @param runId 运行记录编号
 * @param state 轮询状态容器
 */
export function schedule(runId: string, state: PollState): void {
  const delay = Math.min(
    POLL_MS * 2 ** Math.max(state.failures - 1, 0),
    MAX_BACKOFF_MS,
  )
  state.timer.value = setTimeout(() => void tick(runId, state), delay)
}

/**
 * 拉取一次运行状态并在未达终态且未失效时继续调度轮询。
 * @param runId 运行记录编号
 * @param state 轮询状态容器
 */
export async function tick(runId: string, state: PollState): Promise<void> {
  await state.polling.run((signal) => modeling.getModelingRun(runId, signal), {
    ok: (next) => {
      state.run.value = next
      state.failures = 0
      state.staleReason.value = null
    },
    fail: (caught) => {
      state.failures += 1
      if (isTerminalFailure(caught))
        state.staleReason.value = describeError(caught)
    },
    settled: () => {
      if (
        state.run.value?.id === runId &&
        !isSettled(state.run.value) &&
        state.staleReason.value === null
      )
        schedule(runId, state)
    },
  })
}

/** 创建初始运行轮询状态容器。 */
export function createPollState(): PollState {
  return {
    generation: 0,
    failures: 0,
    staleReason: ref<string | null>(null),
    run: shallowRef<ModelingRun | null>(null),
    timer: shallowRef<ReturnType<typeof setTimeout> | null>(null),
    polling: useRacedFetch(),
    previewLoads: new Map(),
    isDisposed: false,
  }
}
