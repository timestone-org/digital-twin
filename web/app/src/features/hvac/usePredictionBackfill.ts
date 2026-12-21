/**
 * @fileoverview 房间历史开机预测补全任务的共享状态与轮询逻辑。
 * 供「开机事件」页与「历史/线上预测对比」组件复用，避免重复维护轮询与完成回调。
 */
import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import type { StartupPredictionBackfill } from '@dt/contracts'
import { useToast } from '@dt/ui'

import * as hvac from '@/api/hvac'
import { describeError } from '@/composables/useAsyncList'
import { useBusyPolling } from '@/composables/useBusyPolling'
import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'
import { isBackfillActive } from './startupPredictionComparison'

const POLL_MS = 3000

export type PredictionKind = 'startup' | 'shutdown'

export interface PredictionBackfillOptions {
  /** 预测事件类型（默认开机）。 */
  kind?: () => PredictionKind
  /** 任务从运行中变为终态时调用，用于刷新列表或对比汇总。 */
  onCompleted?: (job: StartupPredictionBackfill) => void
}

interface BackfillRefs {
  kind: () => PredictionKind
  latest: Ref<StartupPredictionBackfill | null>
  submitting: Ref<boolean>
  error: Ref<string | null>
  read: RacedFetch
}

async function loadLatestJob(id: string, state: BackfillRefs): Promise<void> {
  if (id === '') {
    state.latest.value = null
    state.error.value = null
    return
  }
  const fetchList =
    state.kind() === 'shutdown'
      ? hvac.listShutdownPredictionBackfills
      : hvac.listStartupPredictionBackfills
  await state.read.run((signal) => fetchList(id, 1, signal), {
    ok: (items) => {
      state.latest.value = items[0] ?? null
      state.error.value = null
    },
    fail: (caught) => {
      state.error.value = describeError(caught)
    },
    settled: () => undefined,
  })
}

async function submitBackfillJob(
  id: string,
  shouldRecomputeBackfilled: boolean,
  state: BackfillRefs,
  toast: ReturnType<typeof useToast>,
): Promise<boolean> {
  if (id === '' || state.submitting.value) return false
  state.submitting.value = true
  state.error.value = null
  try {
    const triggerFn =
      state.kind() === 'shutdown'
        ? hvac.backfillShutdownPredictions
        : hvac.backfillStartupPredictions
    state.latest.value = await triggerFn(id, {
      should_recompute_backfilled: shouldRecomputeBackfilled,
    })
    toast.success(
      shouldRecomputeBackfilled
        ? '已排队重算历史补全预测（已保留真实记录）'
        : '已排队补全缺失的历史预测',
    )
    return true
  } catch (caught) {
    const message = describeError(caught)
    state.error.value = message
    toast.error(message)
    return false
  } finally {
    state.submitting.value = false
  }
}

function notifyFinished(
  job: StartupPredictionBackfill,
  toast: ReturnType<typeof useToast>,
  onCompleted?: (done: StartupPredictionBackfill) => void,
): void {
  if (job.status === 'succeeded') {
    const extra =
      job.unavailable_count > 0 ? `，不可预测 ${job.unavailable_count} 条` : ''
    toast.success(`历史预测补全完成：新增 ${job.predicted_count} 条${extra}`)
  } else if (job.status === 'failed') {
    toast.error(job.error || '历史预测补全失败')
  }
  onCompleted?.(job)
}

/** 管理单个房间的历史开关机预测补全任务：拉取最新状态、发起补全与自动轮询。 */
export function usePredictionBackfill(
  roomId: () => string,
  options: PredictionBackfillOptions = {},
) {
  const toast = useToast()
  const kind = options.kind ?? (() => 'startup')
  const state: BackfillRefs = {
    kind,
    latest: ref<StartupPredictionBackfill | null>(null),
    submitting: ref(false),
    error: ref<string | null>(null),
    read: useRacedFetch(),
  }
  const isActive = computed(() => isBackfillActive(state.latest.value))
  const load = (): Promise<void> => loadLatestJob(roomId(), state)
  const trigger = (shouldRecompute: boolean): Promise<boolean> =>
    submitBackfillJob(roomId(), shouldRecompute, state, toast)
  const polling = useBusyPolling(load, POLL_MS)

  watch(isActive, (running, wasRunning) => {
    polling.sync(running)
    if (wasRunning && !running && state.latest.value !== null) {
      notifyFinished(state.latest.value, toast, options.onCompleted)
    }
  })

  watch([roomId, kind], () => {
    polling.stop()
    state.read.cancel()
    state.latest.value = null
    state.error.value = null
  })

  onBeforeUnmount(() => {
    polling.stop()
    state.read.cancel()
  })

  return {
    latest: state.latest,
    isActive,
    submitting: state.submitting,
    error: state.error,
    load,
    trigger,
    setLatest: (job: StartupPredictionBackfill | null) => {
      state.latest.value = job
    },
  }
}
