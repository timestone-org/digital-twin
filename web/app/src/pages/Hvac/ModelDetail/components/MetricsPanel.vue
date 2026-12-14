<script setup lang="ts">
/**
 * @fileoverview 评估页签的整块内容：出处条、评估卡、折外总览、按组合与逐条。
 *
 * ⚠ 训练中继续显示上一次的评估——半份/空数据比旧数据危险（AC_MODEL_DESIGN §6）。
 * 组合过滤是全页唯一的一个，由父页面持有，这里只转发。
 */
import { computed, ref, watch } from 'vue'
import type { AcModel, ModelPrediction } from '@dt/contracts'
import { DtCard, DtNotice } from '@dt/ui'

import type { useAsyncList } from '@/composables/useAsyncList'
import { isModelBusy, toSetRows } from '@/features/hvac/modelView'
import { PERMISSION_CODES } from '@dt/contracts'
import PermGuard from '@/components/PermGuard.vue'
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

const hasBoundWorkflow = ref(false)
watch(
  () => props.model.id,
  () => {
    hasBoundWorkflow.value = false
  },
)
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
</template>
