<script setup lang="ts">
/** @fileoverview 工作流算子的聚合指标与对应取值。 */
import type { WorkflowCopilotRunStep } from '../scripts/workflowCopilotView'

defineProps<{ metrics: WorkflowCopilotRunStep['metrics'] }>()
</script>

<template>
  <dl class="copilot-step-metrics">
    <div v-for="metric in metrics" :key="metric.id ?? metric.label">
      <dt>{{ metric.label }}</dt>
      <dd>{{ metric.value }}</dd>
    </div>
  </dl>
</template>

<style scoped lang="scss">
.copilot-step-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(7rem, 1fr));
  gap: 0.375rem 0.75rem;
  margin: 0.375rem 0;
  font-variant-numeric: tabular-nums;

  dt,
  dd {
    margin: 0;
  }

  dd {
    color: var(--text-title);
  }
}
</style>
