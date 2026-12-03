/** @fileoverview 管理逐步反馈、基准与指标的界面状态。 */
import type { ModelingGraph, ModelingRun } from '@dt/contracts'
import { ref, shallowRef } from 'vue'
import {
  terminalRun,
  useMeasuredWorkflowRun,
  type MeasuredWorkflowRun,
} from './useMeasuredWorkflowRun'
import type { WorkflowCopilotHost } from './workflowCopilotHost'
import type { WorkflowCopilotOptimizationView } from './workflowCopilotView'
import {
  compareOptimizationRuns,
  optimizationRunView,
  runLabel,
} from './workflowOptimizationView'
import { workflowMetrics } from './workflowRunComparison'
import { stableJson } from './workflowChanges'
import { proposalInput } from './workflowProposal'

export interface LoopDeps {
  source: () => WorkflowCopilotHost
  isOpen: () => boolean
  canRun: () => boolean
  editBlockReason: () => string
  isAnalyzing: () => boolean
  onAnalyze: (
    run: ModelingRun,
    baselineRunId: string | undefined,
    metric: string | undefined,
  ) => Promise<void>
  onRestore: (graph: ModelingGraph) => void
}

export function runReason(deps: LoopDeps, isRunning: boolean): string {
  if (!deps.canRun()) return '需要建模运行权限才能发起训练。'
  const editProblem = deps.editBlockReason()
  if (editProblem) return editProblem
  if (isRunning) return '本工作流已有运行正在进行。'
  if (deps.isAnalyzing()) return '请等待当前分析结束，或停止分析后再运行。'
  return deps.source().page.graph.graph.value.nodes.length
    ? ''
    : '先在画布添加算子，或应用建议后再运行。'
}

export function analysisReason(
  measured: MeasuredWorkflowRun | null,
  isReading: boolean,
  isAnalyzing: boolean,
): string {
  if (isAnalyzing) return '正在分析结果。'
  if (isReading) return '正在读取逐算子结果。'
  if (
    !measured ||
    !terminalRun(measured.run.status) ||
    measured.run.status !== measured.evidence.status
  ) {
    return '运行结束并读到结果后可生成下一版建议。'
  }
  return ''
}

export function readyToPin(
  run: MeasuredWorkflowRun | null,
): run is MeasuredWorkflowRun {
  return (
    run !== null &&
    run.run.status === run.evidence.status &&
    (run.evidence.status === 'succeeded' || run.evidence.status === 'failed')
  )
}

export function createLoopState(deps: LoopDeps) {
  const evidence = useMeasuredWorkflowRun(deps.source, deps.isOpen)
  const baseline = shallowRef<MeasuredWorkflowRun | null>(null)
  const selectedMetric = ref('')
  const pendingAnalysis = ref<string | null>(null)
  const startError = ref('')
  const isStarting = ref(false)
  return {
    evidence,
    baseline,
    selectedMetric,
    pendingAnalysis,
    startError,
    isStarting,
    generation: 0,
  }
}

export type LoopState = ReturnType<typeof createLoopState>

function choicesOf(state: LoopState) {
  const run = state.baseline.value ?? state.evidence.measured.value
  return run ? workflowMetrics(run.run, run.evidence) : []
}

export function metricOf(state: LoopState) {
  const choices = choicesOf(state)
  return (
    choices.find(({ id }) => id === state.selectedMetric.value) ?? choices[0]
  )
}

function permissionsOf(deps: LoopDeps, state: LoopState, isRunning: boolean) {
  const selected = state.evidence.selected.value
  const measured = state.evidence.measured.value
  return {
    canPinBaseline:
      readyToPin(measured) && state.baseline.value?.run.id !== measured.run.id,
    canRestoreBaseline: canRestore(deps, state, isRunning),
    canCancelRun: canCancel(deps, selected, isRunning),
  }
}

function canRestore(
  deps: LoopDeps,
  state: LoopState,
  isRunning: boolean,
): boolean {
  const baseline = state.baseline.value
  if (baseline === null || isRunning || state.isStarting.value) return false
  if (
    deps.editBlockReason() ||
    deps.isAnalyzing() ||
    deps.source().saving.isPreparingRun.value
  )
    return false
  const current = deps.source().page.graph.graph.value
  return (
    stableJson(proposalInput(current)) !==
    stableJson(proposalInput(baseline.run.graph))
  )
}

function canCancel(
  deps: LoopDeps,
  selected: LoopState['evidence']['selected']['value'],
  isRunning: boolean,
): boolean {
  if (!isRunning || selected === undefined || selected.status === 'cancelling')
    return false
  return (
    deps.canRun() && deps.source().page.runner.run.value?.id === selected.id
  )
}

export function render(
  deps: LoopDeps,
  state: LoopState,
): WorkflowCopilotOptimizationView {
  const host = deps.source()
  const selected = state.evidence.selected.value
  const measured = state.evidence.measured.value
  const baseline = state.baseline.value
  const isRunning = selected !== undefined && !terminalRun(selected.status)
  const isReading = state.evidence.isLoading.value
  return {
    ...permissionsOf(deps, state, isRunning),
    isRunning:
      isRunning || state.isStarting.value || host.saving.isPreparingRun.value,
    isLoadingResults: isReading,
    runBlockReason: runReason(deps, isRunning),
    analyzeBlockReason: analysisReason(measured, isReading, deps.isAnalyzing()),
    error: currentError(state, host),
    run: optimizationRunView(host, selected, measured),
    baseline: baseline
      ? {
          label: runLabel(baseline.run),
          isCurrent: baseline.run.id === selected?.id,
        }
      : null,
    metricChoices: choicesOf(state),
    metricId: metricOf(state)?.id ?? '',
    comparison: compareOptimizationRuns(baseline, measured, metricOf(state)),
  }
}

function currentError(state: LoopState, host: WorkflowCopilotHost): string {
  return (
    state.startError.value ||
    state.evidence.error.value ||
    host.page.runner.staleReason.value ||
    ''
  )
}
