/** @fileoverview 房间开机事件抽取批次、组合覆盖度与重算触发状态管理。 */
import { onScopeDispose, computed, ref, type ComputedRef, type Ref } from 'vue'
import type {
  CombinationCoverage,
  SourceRange,
  StartupSourceCheck,
  StartupBatch,
  StartupRebuildResult,
} from '@dt/contracts'

import * as hvac from '@/api/hvac'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'
import type { EventKind } from './shutdownView'

/** 抽取批次与覆盖度对外暴露的状态及操作契约。 */
export interface StartupBatchesView {
  current: Ref<StartupBatch | null>
  coverage: Ref<CombinationCoverage[]>
  /** 当前批次结果是否已过期。 */
  isStale: Ref<boolean>
  /** 房间可用历史范围并集。 */
  sourceRange: Ref<SourceRange | null>
  sourceChecks: Ref<StartupSourceCheck[] | null>
  /** 是否存在已完成或运行中的批次。 */
  hasBatch: ComputedRef<boolean>
  isRunning: ComputedRef<boolean>
  loading: Ref<boolean>
  rebuilding: Ref<boolean>
  error: Ref<string | null>
  load: () => Promise<void>
  /** 触发重算并返回服务端确认结果，失败时返回 null。 */
  rebuild: (window: RebuildWindow) => Promise<StartupRebuildResult | null>
}

/** 抽取任务的时间范围参数，两端均留空表示全部可用历史。 */
export interface RebuildWindow {
  window_start?: string | undefined
  window_end?: string | undefined
}

/** 抽取批次状态管理器的内部状态集合。 */
interface BatchesState {
  roomId: () => string
  kind: () => EventKind
  current: Ref<StartupBatch | null>
  coverage: Ref<CombinationCoverage[]>
  isStale: Ref<boolean>
  sourceRange: Ref<SourceRange | null>
  sourceChecks: Ref<StartupSourceCheck[] | null>
  loading: Ref<boolean>
  rebuilding: Ref<boolean>
  error: Ref<string | null>
  raced: RacedFetch
  /** 当前状态所归属的房间 ID 与事件类型。 */
  loadedScope: string | null
}

/**
 * 创建指定房间的开关机抽取批次与覆盖度状态控制器。
 * @param roomId 获取当前选中房间 ID 的函数
 * @param kind 获取当前事件类型的函数（默认开机）
 */
export function useStartupBatches(
  roomId: () => string,
  kind: () => EventKind = () => 'startup',
): StartupBatchesView {
  const state: BatchesState = {
    roomId,
    kind,
    current: ref<StartupBatch | null>(null),
    coverage: ref<CombinationCoverage[]>([]),
    isStale: ref(false),
    sourceRange: ref<SourceRange | null>(null),
    sourceChecks: ref<StartupSourceCheck[] | null>(null),
    loading: ref(false),
    rebuilding: ref(false),
    error: ref<string | null>(null),
    raced: useRacedFetch(),
    loadedScope: null,
  }
  onScopeDispose(state.raced.cancel, true)
  return {
    current: state.current,
    coverage: state.coverage,
    isStale: state.isStale,
    sourceRange: state.sourceRange,
    sourceChecks: state.sourceChecks,
    loading: state.loading,
    rebuilding: state.rebuilding,
    error: state.error,
    hasBatch: computed(() => state.current.value !== null),
    isRunning: computed(() => state.current.value?.status === 'running'),
    load: () => load(state),
    rebuild: (window) => rebuild(state, window),
  }
}

/**
 * 清空当前缓存的批次与覆盖度数据。
 * @param state 批次状态
 */
function clear(state: BatchesState): void {
  state.current.value = null
  state.coverage.value = []
  state.isStale.value = false
  state.sourceRange.value = null
  state.sourceChecks.value = null
  state.loadedScope = null
}

/**
 * 加载当前房间的抽取批次与组合覆盖度；换房间或切换事件类型时先清空旧数据。
 * @param state 批次状态
 */
async function load(state: BatchesState): Promise<void> {
  const room = state.roomId()
  const activeKind = state.kind()
  if (room === '') {
    state.raced.cancel()
    state.loading.value = false
    clear(state)
    return
  }
  const scope = `${activeKind}:${room}`
  if (state.loadedScope !== scope) {
    clear(state)
    state.error.value = null
  }
  state.loading.value = true
  const fetcher =
    activeKind === 'shutdown' ? hvac.getShutdownBatches : hvac.getStartupBatches
  await state.raced.run((signal) => fetcher(room, { signal }), {
    ok: (found) => {
      state.current.value = found.current
      state.coverage.value = found.coverage
      state.isStale.value = found.is_stale
      state.sourceRange.value = found.source_range
      state.sourceChecks.value = found.source_checks ?? null
      state.error.value = null
      state.loadedScope = scope
    },
    fail: (caught) => {
      state.sourceRange.value = null
      state.sourceChecks.value = null
      state.error.value = describeError(caught)
    },
    settled: () => (state.loading.value = false),
  })
}

/**
 * 发起重新抽取任务并刷新当前批次状态。
 * @param state 批次状态
 * @param window 目标抽取时间范围
 */
async function rebuild(
  state: BatchesState,
  window: RebuildWindow,
): Promise<StartupRebuildResult | null> {
  state.rebuilding.value = true
  state.error.value = null
  try {
    const trigger =
      state.kind() === 'shutdown'
        ? hvac.rebuildShutdownBatches
        : hvac.rebuildStartupBatches
    const started = await trigger(state.roomId(), window)
    await load(state)
    return started
  } catch (caught) {
    state.error.value = describeError(caught)
    return null
  } finally {
    state.rebuilding.value = false
  }
}
