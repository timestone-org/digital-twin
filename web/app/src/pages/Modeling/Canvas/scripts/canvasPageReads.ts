/** @fileoverview 建模画布的页面加载、运行历史读取与回放恢复。 */
import type {
  ModelingGraph,
  ModelingOperator,
  ModelingRunSummary,
} from '@dt/contracts'
import type { useToast } from '@dt/ui'
import type { Ref, ShallowRef } from 'vue'

import * as modeling from '@/api/modeling'
import { describeError } from '@/composables/useAsyncList'
import type { RacedFetch } from '@/composables/useRacedFetch'

import type { useCanvasSelection } from './useCanvasSelection'
import type { useModelingGraph } from './useModelingGraph'
import type { usePipelineDoc } from './usePipelineDoc'
import type { useRunPolling } from './useRunPolling'

const RUN_PAGE_SIZE = 50 // 运行历史单页读取条数

/**
 * 读取指定流水线的运行历史列表；失败时返回空列表与错误描述。
 * @param pipelineId 流水线标识
 * @param signal 请求取消信号
 */
async function fetchRuns(
  pipelineId: string,
  signal: AbortSignal,
): Promise<{ items: readonly ModelingRunSummary[]; error: string | null }> {
  try {
    const page = await modeling.listModelingRuns(
      pipelineId,
      { size: RUN_PAGE_SIZE },
      signal,
    )
    return { items: page.items, error: null }
  } catch (caught) {
    return { items: [], error: describeError(caught) }
  }
}

/** 建模画布页面共享状态集合。 */
export interface PageState {
  doc: ReturnType<typeof usePipelineDoc>
  graph: ReturnType<typeof useModelingGraph>
  selection: ReturnType<typeof useCanvasSelection>
  runner: ReturnType<typeof useRunPolling>
  operators: ShallowRef<readonly ModelingOperator[]>
  runs: Ref<readonly ModelingRunSummary[]>
  isReplaying: Ref<boolean>
  isOpening: Ref<boolean>
  toast: ReturnType<typeof useToast>
  loading: RacedFetch
  replaying: RacedFetch
  history: RacedFetch
  isDisposed: boolean
}

/**
 * 刷新指定流水线的运行历史列表。
 * @param state 画布页面状态
 * @param pipelineId 流水线标识
 */
export async function loadCanvasRuns(
  state: PageState,
  pipelineId: string,
): Promise<void> {
  if (state.isDisposed) return
  await state.history.run((signal) => fetchRuns(pipelineId, signal), {
    ok: (history) => {
      state.runs.value = history.items
      if (history.error !== null) state.toast.error(history.error)
    },
    fail: (caught) => state.toast.error(describeError(caught)),
    settled: () => undefined,
  })
}

/**
 * 加载画布算子目录、流水线文档与运行历史。
 * @param state 画布页面状态
 * @param pipelineId 流水线标识
 * @param shouldValidate 加载完成后是否触发图校验
 */
export async function openCanvasPage(
  state: PageState,
  pipelineId: string,
  shouldValidate = true,
): Promise<boolean> {
  if (state.isDisposed) return false
  state.isOpening.value = true
  state.history.cancel()
  backToEditing(state, null)
  let isLoaded = false
  await state.loading.run(
    (signal) =>
      Promise.all([
        modeling.listModelingOperators(signal).catch(() => []),
        state.doc.load(pipelineId),
        fetchRuns(pipelineId, signal),
      ]),
    {
      ok: ([catalog, loaded, history]) => {
        if (loaded === null) return
        state.operators.value = catalog
        state.runs.value = history.items
        if (history.error !== null) state.toast.error(history.error)
        state.graph.reset(loaded.graph)
        isLoaded = true
        if (shouldValidate) void state.doc.validate(loaded.graph, true)
      },
      fail: (caught) => state.toast.error(describeError(caught)),
      settled: () => {
        state.isOpening.value = false
      },
    },
  )
  return isLoaded
}

/**
 * 打开指定工作流页面，并按需回放目标或最近一次运行。
 * @param page 画布页面状态与打开/回放动作
 * @param pipelineId 流水线标识引用
 * @param wanted 待回放的运行标识
 */
export async function openCanvasRoute(
  page: PageState & {
    open: (id: string) => Promise<boolean>
    replay: (runId: string) => Promise<void>
  },
  pipelineId: Readonly<Ref<string>>,
  wanted: unknown,
): Promise<void> {
  const id = pipelineId.value
  if (!(await page.open(id)) || pipelineId.value !== id) return
  if (typeof wanted === 'string' && wanted !== '') await page.replay(wanted)
  else await restoreLatestRun(page, id)
}

/**
 * 在编辑已有工作流时恢复最近一次运行上下文。
 * @param state 画布页面状态
 * @param pipelineId 流水线标识
 */
export async function restoreLatestRun(
  state: PageState,
  pipelineId: string,
): Promise<void> {
  const latest = state.runs.value[0]
  if (
    !latest ||
    !state.graph.graph.value.nodes.length ||
    state.isReplaying.value ||
    state.runner.run.value
  )
    return
  await state.replaying.run(
    (signal) => modeling.getModelingRun(latest.id, signal),
    {
      ok: (run) => {
        if (
          !state.isDisposed &&
          state.doc.pipeline.value?.id === pipelineId &&
          run.pipeline_id === pipelineId &&
          !state.runner.isStarting.value &&
          !state.runner.run.value &&
          !state.isReplaying.value
        )
          state.runner.watchRun(run)
      },
      fail: () => undefined,
      settled: () => undefined,
    },
  )
}

/**
 * 回放指定运行记录的画布快照与状态。
 * @param state 画布页面状态
 * @param runId 运行记录标识
 */
export async function replayCanvasRun(
  state: PageState,
  runId: string,
): Promise<void> {
  const pipelineId = state.doc.pipeline.value?.id
  if (state.isDisposed || pipelineId === undefined) return
  await state.replaying.run(
    (signal) => modeling.getModelingRun(runId, signal),
    {
      ok: (picked) => {
        if (
          picked.pipeline_id !== pipelineId ||
          state.doc.pipeline.value?.id !== pipelineId
        ) {
          state.toast.warning('这次运行不属于当前流水线')
          return
        }
        state.selection.clear()
        state.isReplaying.value = true
        state.doc.clearCheck()
        state.graph.reset(picked.graph)
        state.runner.watchRun(picked)
      },
      fail: (caught) => state.toast.error(describeError(caught)),
      settled: () => undefined,
    },
  )
}

/**
 * 退出回放并恢复到当前图编辑状态。
 * @param state 画布页面状态
 * @param current 当前编辑图数据
 */
export function backToEditing(
  state: PageState,
  current: ModelingGraph | null,
): void {
  state.replaying.cancel()
  state.runner.stop()
  state.runner.run.value = null
  state.isReplaying.value = false
  state.selection.clear()
  state.graph.reset(current)
}
