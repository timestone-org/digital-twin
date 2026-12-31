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

/** 优化闭环状态机所需的宿主读取、权限判断与回调依赖。 */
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

/**
 * 返回当前阻止发起新一轮优化运行的原因，允许运行则返回空串。
 * @param deps 优化闭环外部依赖
 * @param isRunning 当前工作流是否存在进行中的运行
 */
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

/**
 * 返回当前阻止触发结果分析的原因，允许分析则返回空串。
 * @param measured 当前已测运行及其证据
 * @param isReading 是否正在读取步骤结果
 * @param isAnalyzing 是否正在执行分析
 */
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

/**
 * 判断运行结果是否已就绪且可固定为优化基准。
 * @param run 待检查的已测运行对象
 */
export function readyToPin(
  run: MeasuredWorkflowRun | null,
): run is MeasuredWorkflowRun {
  return (
    run !== null &&
    run.run.status === run.evidence.status &&
    (run.evidence.status === 'succeeded' || run.evidence.status === 'failed')
  )
}

/**
 * 初始化工作流优化闭环的响应式状态集合。
 * @param deps 优化闭环外部依赖
 */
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

/** 工作流优化闭环的内部状态对象类型。 */
export type LoopState = ReturnType<typeof createLoopState>

/**
 * 获取当前可用于优化对比的候选指标列表。
 * @param state 优化闭环内部状态
 */
function choicesOf(state: LoopState) {
  const run = state.baseline.value ?? state.evidence.measured.value
  return run ? workflowMetrics(run.run, run.evidence) : []
}

/**
 * 返回当前选中的优化对比指标，未选中时回退到首项。
 * @param state 优化闭环内部状态
 */
export function metricOf(state: LoopState) {
  const choices = choicesOf(state)
  return (
    choices.find(({ id }) => id === state.selectedMetric.value) ?? choices[0]
  )
}

/**
 * 计算当前状态下基准固定、图恢复与取消运行的操作权限。
 * @param deps 优化闭环外部依赖
 * @param state 优化闭环内部状态
 * @param isRunning 当前是否存在进行中的运行
 */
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

/**
 * 判断当前是否允许将画布恢复到已固定的基准图。
 * @param deps 优化闭环外部依赖
 * @param state 优化闭环内部状态
 * @param isRunning 当前是否存在进行中的运行
 */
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

/**
 * 判断当前是否允许取消正在进行的优化运行。
 * @param deps 优化闭环外部依赖
 * @param selected 当前选中的运行摘要
 * @param isRunning 当前是否存在进行中的运行
 */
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

/**
 * 生成优化闭环面板渲染所需的完整视图数据。
 * @param deps 优化闭环外部依赖
 * @param state 优化闭环内部状态
 */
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

/**
 * 按优先级提取当前需要展示的运行或读取错误信息。
 * @param state 优化闭环内部状态
 * @param host 工作流助手宿主状态
 */
function currentError(state: LoopState, host: WorkflowCopilotHost): string {
  return (
    state.startError.value ||
    state.evidence.error.value ||
    host.page.runner.staleReason.value ||
    ''
  )
}
