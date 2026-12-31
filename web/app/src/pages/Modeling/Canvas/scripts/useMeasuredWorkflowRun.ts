/** @fileoverview 随当前训练记录变化加载运行详情与逐算子实测证据。 */
import type {
  ModelingRun,
  ModelingRunSummary,
  WorkflowRunEvidence,
} from '@dt/contracts'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { getModelingRun } from '@/api/modeling'
import { getWorkflowRunEvidence } from '@/api/modelingCopilot'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { feedbackRun, type WorkflowCopilotHost } from './workflowCopilotHost'

/** 配套关联的工作流运行详情与实测证据。 */
export interface MeasuredWorkflowRun {
  run: ModelingRun
  evidence: WorkflowRunEvidence
}

/**
 * 判断运行状态是否已进入终态。
 * @param status 运行状态
 */
export function terminalRun(status: ModelingRunSummary['status']): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled'
}

/**
 * 解析当前工作流用于展示与取证的目标运行记录。
 * @param host 工作流助手宿主上下文
 */
function visibleRun(host: WorkflowCopilotHost): ModelingRunSummary | undefined {
  const live = host.page.runner.run.value
  return live?.pipeline_id === host.pipelineId ? live : feedbackRun(host)
}

/**
 * 生成用于识别运行状态与节点活动变化的修订标识。
 * @param host 工作流助手宿主上下文
 * @param run 目标运行摘要
 */
function revisionOf(
  host: WorkflowCopilotHost,
  run: ModelingRunSummary,
): string {
  const live = host.page.runner.run.value
  const nodes = live?.id === run.id ? live.nodes : []
  return JSON.stringify([
    run.id,
    run.status,
    nodes.map(({ node_id, has_preview, status }) => [
      node_id,
      status,
      has_preview,
    ]),
  ])
}

/**
 * 并行获取并核对指定运行记录的详情与逐算子证据。
 * @param run 目标运行摘要
 * @param live 当前页面实时运行记录或空值
 * @param signal 请求取消信号
 */
async function measure(
  run: ModelingRunSummary,
  live: ModelingRun | null,
  signal: AbortSignal,
): Promise<MeasuredWorkflowRun> {
  const [frozen, evidence] = await Promise.all([
    live?.id === run.id ? live : getModelingRun(run.id, signal),
    getWorkflowRunEvidence(run.id, signal),
  ])
  if (
    evidence.run_id !== run.id ||
    frozen.id !== run.id ||
    evidence.pipeline_id !== run.pipeline_id ||
    frozen.pipeline_id !== run.pipeline_id
  ) {
    throw new Error('运行结果与当前工作流不一致。')
  }
  return { run: frozen, evidence }
}

/**
 * 随当前可见运行记录变化自动加载并暴露实测证据状态。
 * @param source 读取工作流助手宿主上下文的函数
 * @param isOpen 读取面板是否打开的函数
 */
export function useMeasuredWorkflowRun(
  source: () => WorkflowCopilotHost,
  isOpen: () => boolean,
) {
  const request = useRacedFetch()
  const selected = computed(() => visibleRun(source()))
  const loaded = shallowRef<MeasuredWorkflowRun | null>(null)
  const error = ref('')
  const isLoading = ref(false)
  const measured = computed(() =>
    loaded.value?.run.id === selected.value?.id ? loaded.value : null,
  )

  /** 取消在途证据请求并重置加载状态。 */
  function cancel(): void {
    request.cancel()
    isLoading.value = false
  }
  onBeforeUnmount(cancel)

  /** 重新加载当前目标运行的详情与实测证据。 */
  async function reload(): Promise<void> {
    const run = selected.value
    if (!isOpen() || run === undefined) return
    error.value = ''
    isLoading.value = true
    const live = source().page.runner.run.value
    await request.run((signal) => measure(run, live, signal), {
      ok: (result) => {
        loaded.value = result
      },
      fail: (caught) => {
        error.value = describeError(caught)
      },
      settled: () => {
        isLoading.value = false
      },
    })
  }

  watch(
    () => {
      const run = selected.value
      return isOpen() && run ? revisionOf(source(), run) : ''
    },
    (revision) => {
      if (revision) void reload()
      else cancel()
    },
    { immediate: true },
  )

  return { selected, measured, error, isLoading, reload }
}
