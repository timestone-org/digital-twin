/** @fileoverview 发起用户确认的每轮验证并触发只读分析。 */
import { computed, onBeforeUnmount, watch } from 'vue'
import { describeError } from '@/composables/useAsyncList'
import { terminalRun } from './useMeasuredWorkflowRun'
import {
  analysisReason,
  createLoopState,
  type LoopDeps,
  type LoopState,
  metricOf,
  readyToPin,
  render,
  runReason,
} from './workflowOptimizationState'

/**
 * 发起新一轮工作流验证运行并在就绪后登记自动分析目标。
 * @param deps 优化流程外部依赖
 * @param state 优化流程内部状态
 */
async function launchRound(deps: LoopDeps, state: LoopState): Promise<void> {
  const selected = state.evidence.selected.value
  if (
    state.isStarting.value ||
    runReason(deps, selected !== undefined && !terminalRun(selected.status))
  )
    return
  state.startError.value = ''
  state.isStarting.value = true
  const generation = state.generation
  try {
    const run = await deps.source().saving.run(false)
    if (generation !== state.generation) return
    if (run === null) {
      state.startError.value =
        '未确认本次运行，请先查看训练历史或保存、校验提示。'
    } else if (deps.isOpen() && run.pipeline_id === deps.source().pipelineId) {
      state.pendingAnalysis.value = run.id
    }
  } catch (caught) {
    if (generation === state.generation)
      state.startError.value = describeError(caught)
  } finally {
    state.isStarting.value = false
  }
}

/**
 * 对当前已测运行触发分析并在缺少基准时将其固定为基准。
 * @param deps 优化流程外部依赖
 * @param state 优化流程内部状态
 */
async function analyze(deps: LoopDeps, state: LoopState): Promise<void> {
  const measured = state.evidence.measured.value
  if (
    measured === null ||
    analysisReason(measured, state.evidence.isLoading.value, deps.isAnalyzing())
  )
    return
  if (state.baseline.value === null && readyToPin(measured))
    state.baseline.value = measured
  state.pendingAnalysis.value = null
  await deps.onAnalyze(
    measured.run,
    state.baseline.value?.run.id,
    metricOf(state)?.label,
  )
}

/**
 * 监听面板开关与运行结果状态，在条件满足时触发分析。
 * @param deps 优化流程外部依赖
 * @param state 优化流程内部状态
 */
function connectAnalysis(deps: LoopDeps, state: LoopState): void {
  watch(deps.isOpen, (isOpen) => {
    if (!isOpen) stopAutoAnalysis(state)
  })
  watch(
    [
      deps.isOpen,
      state.pendingAnalysis,
      state.evidence.measured,
      state.evidence.isLoading,
      deps.isAnalyzing,
    ],
    ([isOpen, pending, measured, isLoading, isAnalyzing]) => {
      if (
        !isOpen ||
        pending === null ||
        measured?.run.id !== pending ||
        analysisReason(measured, isLoading, isAnalyzing)
      )
        return
      if (measured.evidence.status === 'cancelled')
        state.pendingAnalysis.value = null
      else void analyze(deps, state)
    },
  )
}

/**
 * 取消待执行的自动分析并推进代次以作废旧请求。
 * @param state 优化流程内部状态
 */
function stopAutoAnalysis(state: LoopState): void {
  state.generation += 1
  state.pendingAnalysis.value = null
}

/**
 * 管理工作流优化中的验证运行、基准维护与自动分析触发。
 * @param deps 优化流程外部依赖
 */
export function useWorkflowOptimization(deps: LoopDeps) {
  const state = createLoopState(deps)
  const view = computed(() => render(deps, state))
  connectAnalysis(deps, state)
  onBeforeUnmount(() => stopAutoAnalysis(state))

  /** 将当前满足条件的已测运行固定为后续对比基准。 */
  function pinBaseline(): void {
    const measured = state.evidence.measured.value
    if (readyToPin(measured)) state.baseline.value = measured
  }

  return {
    view,
    baseline: state.baseline,
    measured: state.evidence.measured,
    launch: () => launchRound(deps, state),
    analyze: () => analyze(deps, state),
    retryResults: state.evidence.reload,
    pinBaseline,
    selectMetric: (id: string) => {
      state.selectedMetric.value = id
    },
    cancelRun: async () => {
      if (!view.value.canCancelRun) return
      stopAutoAnalysis(state)
      await deps.source().page.runner.cancel()
    },
    restoreBaseline: () => {
      if (view.value.canRestoreBaseline && state.baseline.value)
        deps.onRestore(state.baseline.value.run.graph)
    },
    reset: () => {
      state.baseline.value = null
      state.selectedMetric.value = ''
      stopAutoAnalysis(state)
      state.startError.value = ''
    },
  }
}
