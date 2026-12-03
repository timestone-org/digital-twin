/** @fileoverview 随同一训练记录的节点活动读取逐算子摘要。 */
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

export interface MeasuredWorkflowRun {
  run: ModelingRun
  evidence: WorkflowRunEvidence
}

export function terminalRun(status: ModelingRunSummary['status']): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled'
}

function visibleRun(host: WorkflowCopilotHost): ModelingRunSummary | undefined {
  const live = host.page.runner.run.value
  return live?.pipeline_id === host.pipelineId ? live : feedbackRun(host)
}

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

  function cancel(): void {
    request.cancel()
    isLoading.value = false
  }
  onBeforeUnmount(cancel)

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
