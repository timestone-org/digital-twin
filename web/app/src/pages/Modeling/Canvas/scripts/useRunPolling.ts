/** @fileoverview 训练轮询、取消与节点结果读取；发布完成后停止轮询。 */
import type { ModelingNodeRun, ModelingRun } from '@dt/contracts'
import { useConfirm, useToast } from '@dt/ui'
import type { Ref } from 'vue'
import { onBeforeUnmount, ref } from 'vue'

import * as modeling from '@/api/modeling'
import { describeError } from '@/composables/useAsyncList'

import type { PollState } from './runPollState'
import {
  createPollState,
  isSettled,
  schedule,
  stopPolling,
  tick,
} from './runPollState'
import { loadPreview } from './runPreviews'

/** 消息提示实例类型。 */
type Toast = ReturnType<typeof useToast>

/** 二次确认实例类型。 */
type Confirm = ReturnType<typeof useConfirm>

// 取消训练二次确认配置
const CANCEL_CONFIRM = {
  title: '取消训练',
  message:
    '确定取消当前训练？已提交取消请求后将在当前算子执行完成时停止，本次训练不会产出模型版本。',
  confirmText: '取消训练',
  danger: true,
}

/**
 * 执行异步请求并在失败时弹出错误提示，返回结果或空。
 * @param task 待执行的异步请求任务
 * @param toast 消息提示实例
 */
async function attempt<T>(
  task: () => Promise<T>,
  toast: Toast,
): Promise<T | null> {
  try {
    return await task()
  } catch (caught) {
    toast.error(describeError(caught))
    return null
  }
}

/**
 * 判断运行记录当前是否允许发起取消请求。
 * @param run 运行记录对象
 */
function isCancellable(run: ModelingRun | null): run is ModelingRun {
  return run !== null && run.status !== 'cancelling' && !isSettled(run)
}

/**
 * 经二次确认后提交当前运行的取消请求并保持轮询直至进入终态。
 * @param state 运行轮询状态
 * @param isCancelling 取消请求在途状态引用
 * @param confirm 二次确认实例
 * @param toast 消息提示实例
 */
async function cancel(
  state: PollState,
  isCancelling: Ref<boolean>,
  confirm: Confirm,
  toast: Toast,
): Promise<void> {
  const current = state.run.value
  if (!isCancellable(current) || isCancelling.value || state.isDisposed) return
  const generation = state.generation
  const accepted = await confirm.ask(CANCEL_CONFIRM)
  if (!accepted || state.isDisposed || generation !== state.generation) return
  const active = state.run.value
  if (!isCancellable(active) || active.id !== current.id) return
  isCancelling.value = true
  try {
    const next = await attempt(
      () => modeling.cancelModelingRun(current.id),
      toast,
    )
    if (next !== null && generation === state.generation) {
      state.run.value = next
      toast.info('已提交取消请求，当前步骤执行完成后停止运行。')
    }
  } finally {
    if (generation === state.generation) isCancelling.value = false
  }
}

/**
 * 创建用于发起新一轮建模运行的函数。
 * @param state 运行轮询状态
 * @param isStarting 发起中状态引用
 * @param toast 消息提示实例
 * @param watchRun 开始观察指定运行的回调
 */
function createStarter(
  state: PollState,
  isStarting: Ref<boolean>,
  toast: Toast,
  watchRun: (run: ModelingRun) => void,
) {
  return async (
    pipelineId: string,
    isKeepingFrames = false,
    autoPublish = false,
  ) => {
    if (state.isDisposed) return null
    const generation = state.generation
    isStarting.value = true
    const started = await attempt(
      () =>
        autoPublish
          ? modeling.startModelingRun(
              pipelineId,
              'manual',
              isKeepingFrames,
              true,
            )
          : modeling.startModelingRun(pipelineId, 'manual', isKeepingFrames),
      toast,
    )
    if (generation !== state.generation) return null
    isStarting.value = false
    if (started !== null) watchRun(started)
    return started
  }
}

/** 管理建模运行的启动、轮询、取消与节点结果预览加载。 */
export function useRunPolling() {
  const state = createPollState()
  const previews = ref(new Map<string, ModelingNodeRun>())
  const previewErrors = ref(new Map<string, string>())
  const isStarting = ref(false)
  const isCancelling = ref(false)
  const toast = useToast()
  const confirm = useConfirm()

  /**
   * 切换当前观察的运行记录并在未结束时启动轮询。
   * @param next 目标建模运行记录
   */
  function watchRun(next: ModelingRun): void {
    if (state.isDisposed) return
    stop()
    state.run.value = next
    if (!isSettled(next)) schedule(next.id, state)
  }

  /** 停止轮询并清空当前缓存的节点结果预览及启动状态。 */
  function stop(): void {
    stopPolling(state)
    previews.value = new Map()
    previewErrors.value = new Map()
    isStarting.value = false
    isCancelling.value = false
  }

  onBeforeUnmount(() => {
    state.isDisposed = true
    stop()
  })

  return {
    run: state.run,
    previews,
    previewErrors,
    staleReason: state.staleReason,
    isStarting,
    isCancelling,
    watchRun,
    stop,
    loadPreview: (nodeId: string, isQuiet = false) =>
      loadPreview(
        nodeId,
        isQuiet,
        state,
        { previews, errors: previewErrors },
        toast,
      ),
    refresh: async () => {
      const current = state.run.value
      if (current === null || state.isDisposed) return
      if (state.timer.value !== null) clearTimeout(state.timer.value)
      state.timer.value = null
      await tick(current.id, state)
    },
    start: createStarter(state, isStarting, toast, watchRun),
    cancel: () => cancel(state, isCancelling, confirm, toast),
  }
}
