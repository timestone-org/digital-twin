<script setup lang="ts">
/**
 * @fileoverview 运行历史：选一次运行回看。
 *
 * ⚠ 选中一条历史运行会把画布切成**只读**，因为那时画布上显示的是当时冻结的
 * 那份图，改它没有意义也存不回去（MODELING_DESIGN §9.2）。
 */
import type { ModelingRunStatus, ModelingRunSummary } from '@dt/contracts'
import { DtButton, DtEmpty, DtNotice, DtSelect, DtTag } from '@dt/ui'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'

import { getModelingRun } from '@/api/modeling'
import { getWorkflowRunEvidence } from '@/api/modelingCopilot'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { formatDateTime } from '@/utils/datetime'
import { niceNumber } from '../scripts/numbers'
import {
  compareWorkflowRuns,
  workflowMetrics,
  type WorkflowMeasuredRun,
} from '../scripts/workflowRunComparison'

const props = defineProps<{
  runs: readonly ModelingRunSummary[]
  currentId: string | null
}>()

const emit = defineEmits<{ pick: [runId: string] }>()

const STATUS_LABELS: Record<ModelingRunStatus, string> = {
  pending: '排队中',
  running: '运行中',
  cancelling: '取消中',
  succeeded: '成功',
  failed: '失败',
  cancelled: '已取消',
}

const STATUS_INTENTS: Record<
  ModelingRunStatus,
  'neutral' | 'info' | 'success' | 'danger' | 'warning'
> = {
  pending: 'neutral',
  running: 'info',
  cancelling: 'warning',
  succeeded: 'success',
  failed: 'danger',
  cancelled: 'neutral',
}

/** 耗时。还没跑完时给空，不显示成 0 秒。 */
function duration(ms: number | null): string {
  if (ms === null) return ''
  if (ms < 1000) return `${ms} 毫秒`
  return `${(ms / 1000).toFixed(1)} 秒`
}

const isComparing = ref(false)
const baselineId = ref('')
const candidateId = ref('')
const metricId = ref('')
const isLoadingCompare = ref(false)
const compareError = ref('')
const baselineRun = shallowRef<WorkflowMeasuredRun | null>(null)
const candidateRun = shallowRef<WorkflowMeasuredRun | null>(null)
const compareFetch = useRacedFetch()

const succeededRuns = computed(() =>
  props.runs.filter((item) => item.status === 'succeeded'),
)
const runOptions = computed(() =>
  succeededRuns.value.map((item) => ({
    value: item.id,
    label: `${formatDateTime(item.started_at ?? item.created_at)} · ${item.id.slice(0, 8)}`,
  })),
)
const metricChoices = computed(() =>
  baselineRun.value
    ? workflowMetrics(baselineRun.value.run, baselineRun.value.evidence)
    : [],
)
const metricOptions = computed(() =>
  metricChoices.value.map((choice) => ({
    value: choice.id,
    label: choice.label,
  })),
)
const comparison = computed(() => {
  if (!baselineRun.value || !candidateRun.value || !metricId.value) return null
  return compareWorkflowRuns(
    baselineRun.value,
    candidateRun.value,
    metricId.value,
  )
})

async function fetchMeasured(
  runId: string,
  signal: AbortSignal,
): Promise<WorkflowMeasuredRun> {
  const [run, evidence] = await Promise.all([
    getModelingRun(runId, signal),
    getWorkflowRunEvidence(runId, signal),
  ])
  return { run, evidence }
}

function resetComparison(): void {
  compareFetch.cancel()
  isLoadingCompare.value = false
  compareError.value = ''
  baselineRun.value = null
  candidateRun.value = null
}

async function loadComparison(): Promise<void> {
  const base = baselineId.value
  const cand = candidateId.value
  if (!isComparing.value || !base || !cand || base === cand) {
    resetComparison()
    return
  }
  isLoadingCompare.value = true
  compareError.value = ''
  await compareFetch.run(
    async (signal) => ({
      base: await fetchMeasured(base, signal),
      cand: await fetchMeasured(cand, signal),
    }),
    {
      ok: ({ base: loadedBase, cand: loadedCand }) => {
        baselineRun.value = loadedBase
        candidateRun.value = loadedCand
        const choices = workflowMetrics(loadedBase.run, loadedBase.evidence)
        if (!choices.some((item) => item.id === metricId.value)) {
          metricId.value = choices[0]?.id ?? ''
        }
      },
      fail: (caught) => {
        compareError.value = describeError(caught)
      },
      settled: () => {
        isLoadingCompare.value = false
      },
    },
  )
}

function toggleCompare(): void {
  isComparing.value = !isComparing.value
  if (!isComparing.value) {
    resetComparison()
    return
  }
  const latest = succeededRuns.value[0]?.id ?? ''
  const previous = succeededRuns.value[1]?.id ?? ''
  if (!candidateId.value) candidateId.value = latest
  if (!baselineId.value) baselineId.value = previous
}

watch([isComparing, baselineId, candidateId], () => {
  if (!isComparing.value) {
    resetComparison()
    return
  }
  void loadComparison()
})
onBeforeUnmount(resetComparison)
</script>

<template>
  <div class="dt-ml-runs">
    <div v-if="succeededRuns.length >= 2" class="dt-ml-runs__bar">
      <DtButton
        size="xs"
        :variant="isComparing ? 'soft' : 'ghost'"
        aria-label="对比两次训练"
        @click="toggleCompare"
      >
        {{ isComparing ? '收起对比' : '对比两次训练' }}
      </DtButton>
    </div>
    <section v-if="isComparing" class="dt-ml-runs__compare">
      <DtSelect
        v-model="baselineId"
        size="sm"
        label="基准运行"
        :options="runOptions"
      />
      <DtSelect
        v-model="candidateId"
        size="sm"
        label="对比运行"
        :options="runOptions"
      />
      <DtSelect
        v-if="metricOptions.length > 0"
        v-model="metricId"
        size="sm"
        label="评估指标"
        :options="metricOptions"
      />
      <DtNotice v-if="compareError" intent="danger">{{
        compareError
      }}</DtNotice>
      <p v-else-if="isLoadingCompare" class="dt-ml-runs__meta">
        正在读取两次运行的评估证据…
      </p>
      <div v-else-if="comparison" class="dt-ml-runs__verdict">
        <p class="dt-ml-runs__diff">
          <span>基准：{{ niceNumber(comparison.baselineValue) }}</span>
          <span>→</span>
          <span>对比：{{ niceNumber(comparison.candidateValue) }}</span>
        </p>
        <p class="dt-ml-runs__meta">{{ comparison.message }}</p>
      </div>
    </section>
    <DtEmpty
      v-if="props.runs.length === 0"
      inline
      title="暂无训练记录"
      hint="完成算子配置和连线后，点击「开始训练」。"
    />
    <button
      v-for="run in props.runs"
      :key="run.id"
      type="button"
      class="dt-ml-runs__item"
      :class="{ 'dt-ml-runs__item--on': run.id === props.currentId }"
      @click="emit('pick', run.id)"
    >
      <span class="dt-ml-runs__head">
        <DtTag :intent="STATUS_INTENTS[run.status]" size="sm">
          {{ STATUS_LABELS[run.status] }}
        </DtTag>
        <span class="dt-ml-runs__when">
          {{ formatDateTime(run.started_at ?? run.created_at) }}
        </span>
      </span>
      <span class="dt-ml-runs__meta">
        <span v-if="run.row_count !== null">{{ run.row_count }} 行</span>
        <span v-if="duration(run.duration_ms)">
          {{ duration(run.duration_ms) }}
        </span>
        <span v-if="run.created_by_name">{{ run.created_by_name }}</span>
      </span>
      <span
        v-if="run.error_text"
        class="dt-ml-runs__error"
        :title="run.error_text"
      >
        {{ run.error_text }}
      </span>
    </button>
  </div>
</template>

<style scoped lang="scss">
.dt-ml-runs {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;

  &__item {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    padding: 0.5rem 0.625rem;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-sm);
    background: var(--surface-raised);
    text-align: left;
    cursor: pointer;

    &--on {
      border-color: var(--accent-primary);
    }
  }

  &__head {
    display: flex;
    gap: 0.5rem;
    align-items: center;
  }

  &__when {
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }

  &__meta {
    display: flex;
    gap: 0.75rem;
    color: var(--text-disabled);
    font-size: var(--ctl-hint-fs-sm);
  }

  &__error {
    overflow: hidden;
    color: var(--state-danger-on-surface);
    font-size: var(--ctl-hint-fs-sm);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__bar {
    display: flex;
    justify-content: flex-end;
  }

  &__compare {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.625rem;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-sm);
    background: var(--surface-sunken);
  }

  &__verdict {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  &__diff {
    display: flex;
    gap: 0.5rem;
    margin: 0;
    color: var(--text-title);
    font-family: var(--font-digit);
    font-size: var(--ctl-fs-sm);
    font-weight: 600;
  }
}
</style>
