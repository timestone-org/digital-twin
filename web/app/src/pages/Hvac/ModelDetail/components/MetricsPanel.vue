<script setup lang="ts">
/** @fileoverview 模型评估页签内容区，展示工作流评估结果、历史折外总览、组合评估与预测明细。 */
import { computed, ref, watch } from 'vue'
import type { AcModel, DtSegmentedOption, ModelPrediction } from '@dt/contracts'
import { DtCard, DtNotice, DtSegmented } from '@dt/ui'

import type { useAsyncList } from '@/composables/useAsyncList'
import {
  hasShutdown,
  hasStartup,
  isModelBusy,
  toSetRows,
} from '@/features/hvac/modelView'
import { PERMISSION_CODES } from '@dt/contracts'
import PermGuard from '@/components/PermGuard.vue'
import StartupPredictionComparison from '@/features/hvac/StartupPredictionComparison.vue'
import type { PredictionKind } from '@/features/hvac/usePredictionBackfill'
import WorkflowEvaluation from '@/features/hvac/WorkflowEvaluation.vue'
import MetricsSummary from './MetricsSummary.vue'
import OutOfFoldCard from './OutOfFoldCard.vue'
import PredictionTable from './PredictionTable.vue'
import ProvenanceStrip from './ProvenanceStrip.vue'
import SetMetricsTable from './SetMetricsTable.vue'
import type { useOutOfFold } from '../scripts/useOutOfFold'

const props = defineProps<{
  model: AcModel
  outOfFold: ReturnType<typeof useOutOfFold>
  predictions: ReturnType<typeof useAsyncList<ModelPrediction>>
  filter: string
}>()
const emit = defineEmits<{ 'update:filter': [value: string] }>()

const COMPARISON_OPTIONS: readonly DtSegmentedOption[] = [
  { value: 'startup', label: '开机预测对比' },
  { value: 'shutdown', label: '关机预测对比' },
]
const hasBoundWorkflow = ref(false)
const showsStartup = computed(() => hasStartup(props.model.prediction_mode))
const showsShutdown = computed(() => hasShutdown(props.model.prediction_mode))
const comparisonKind = ref<PredictionKind>('startup')
watch(
  () => props.model.id,
  () => {
    hasBoundWorkflow.value = false
  },
)
watch(
  [showsStartup, showsShutdown],
  ([startup, shutdown]) => {
    if (startup && !shutdown) comparisonKind.value = 'startup'
    else if (!startup && shutdown) comparisonKind.value = 'shutdown'
  },
  { immediate: true },
)
function onComparisonChange(value: string): void {
  if (value === 'startup' || value === 'shutdown') comparisonKind.value = value
}
const setRows = computed(() =>
  props.model.metrics ? toSetRows(props.model.metrics.by_set) : [],
)
</script>

<template>
  <PermGuard
    :codes="[PERMISSION_CODES.modelingView]"
    :explain="Boolean(model.training_pipeline_id)"
    ><WorkflowEvaluation
      :key="model.id"
      detail
      :model="model"
      @evaluated="hasBoundWorkflow = $event"
  /></PermGuard>
  <DtNotice v-if="!model.trained_at && !isModelBusy(model)" intent="info"
    >暂无成功的训练记录。</DtNotice
  >
  <details
    v-if="
      model.metrics &&
      !model.training_pipeline_id &&
      !model.workflow_run_id &&
      !hasBoundWorkflow
    "
    :key="model.id"
    open
    class="space-y-3"
  >
    <summary class="cursor-pointer text-sm font-semibold">
      历史开机折外评估
    </summary>
    <ProvenanceStrip :model="model" />

    <MetricsSummary
      v-if="model.metrics"
      :overall="model.metrics.overall"
      :sample="model.sample_count"
    />
    <DtNotice v-else-if="!isModelBusy(model)" intent="info">
      暂无成功的训练记录。
    </DtNotice>

    <template v-if="model.metrics">
      <OutOfFoldCard
        :out-of-fold="outOfFold"
        :sets="model.serving_sets"
        :filter="filter"
        @update:filter="emit('update:filter', $event)"
      />

      <DtCard v-if="setRows.length > 0" class="min-w-0">
        <h2 class="mb-2 text-sm font-semibold text-text-primary">
          服务组合评估
          <span class="ml-1 text-xs font-normal text-text-secondary">
            选择组合后，概览图和预测明细将同步筛选。
          </span>
        </h2>
        <SetMetricsTable
          :rows="setRows"
          :selected="filter"
          @select="emit('update:filter', $event)"
        />
      </DtCard>

      <DtCard class="min-w-0">
        <h2 class="mb-2 text-sm font-semibold text-text-primary">
          折外预测明细
          <span class="ml-1 text-xs font-normal text-text-secondary">
            折号表示该样本参与验证的轮次。
          </span>
        </h2>
        <PredictionTable
          :rows="predictions.items.value"
          :loading="predictions.loading.value"
          :error="predictions.error.value"
          :pager="predictions.pager.value"
          @update:page="predictions.goToPage($event)"
          @update:size="predictions.setSize($event)"
          @retry="predictions.reload()"
        />
      </DtCard>
    </template>
  </details>
  <div v-if="showsStartup || showsShutdown" class="flex flex-col gap-3">
    <div v-if="showsStartup && showsShutdown" class="self-start">
      <DtSegmented
        size="sm"
        :model-value="comparisonKind"
        :options="COMPARISON_OPTIONS"
        aria-label="历史预测对比类型"
        @update:model-value="onComparisonChange"
      />
    </div>
    <StartupPredictionComparison
      :kind="comparisonKind"
      :room-id="model.room.id"
      :serving-sets="model.serving_sets"
    />
  </div>
</template>
