<script setup lang="ts">
/** @fileoverview 固定基准、比较评估指标与恢复基准草稿。 */
import type { DtSelectOption, DtTableColumn } from '@dt/contracts'
import { DtButton, DtCard, DtNotice, DtSelect, DtTable } from '@dt/ui'
import { computed, ref, useId } from 'vue'

import type { WorkflowCopilotOptimizationView } from '../scripts/workflowCopilotView'

const props = defineProps<{ view: WorkflowCopilotOptimizationView }>()

const emit = defineEmits<{
  'set-baseline': []
  'restore-baseline': []
  'select-metric': [id: string]
}>()

const columns: readonly DtTableColumn[] = [
  { key: 'label', label: '指标' },
  { key: 'baseline', label: '基准', align: 'right' },
  { key: 'candidate', label: '本轮', align: 'right' },
]
const metrics = computed(() =>
  (props.view.comparison?.metrics ?? []).map((metric) => ({
    id: metric.label,
    ...metric,
  })),
)
const metricOptions = computed<readonly DtSelectOption[]>(() =>
  (props.view.metricChoices ?? []).map(({ id, label }) => ({
    value: id,
    label,
  })),
)
const canPin = computed(
  () =>
    !props.view.isRunning &&
    !props.view.isLoadingResults &&
    props.view.canPinBaseline,
)
const isOpen = ref(false)
const detailsId = useId()
const hasDetails = computed(() =>
  Boolean(
    props.view.comparison ||
    props.view.canRestoreBaseline ||
    metricOptions.value.length,
  ),
)
</script>

<template>
  <section
    v-if="view.baseline || canPin || hasDetails"
    class="copilot-comparison"
    aria-label="基准与指标对比"
  >
    <div class="copilot-comparison__head">
      <h3>基准与指标</h3>
      <div class="copilot-comparison__actions">
        <DtButton
          v-if="canPin && !view.baseline?.isCurrent"
          size="xs"
          variant="outline"
          intent="neutral"
          @click="emit('set-baseline')"
        >
          设本轮为基准
        </DtButton>
        <DtButton
          v-if="hasDetails"
          size="xs"
          variant="ghost"
          intent="neutral"
          :aria-controls="detailsId"
          :aria-expanded="isOpen"
          :icon-right="isOpen ? 'chevron-up' : 'chevron-down'"
          @click="isOpen = !isOpen"
        >
          对比详情
        </DtButton>
      </div>
    </div>
    <p v-if="view.baseline" class="copilot-comparison__baseline">
      {{ view.baseline.isCurrent ? '本轮为基准' : view.baseline.label }}
    </p>
    <p
      v-if="view.comparison && !isOpen"
      class="copilot-comparison__result"
      :data-tone="view.comparison.tone"
    >
      <strong>{{ view.comparison.title }}</strong>
      <span
        v-if="view.comparison.metrics?.[0]"
        class="copilot-comparison__values"
      >
        {{ view.comparison.metrics[0].baseline }} →
        {{ view.comparison.metrics[0].candidate }}
      </span>
    </p>
    <p
      v-else-if="!hasDetails && canPin && !view.baseline"
      class="copilot-comparison__baseline"
    >
      固定基准后，可用下一轮结果验证改动。
    </p>
    <div :id="detailsId" :hidden="!isOpen" class="copilot-comparison__details">
      <template v-if="isOpen">
        <DtSelect
          v-if="metricOptions.length"
          label="对比指标"
          size="sm"
          :model-value="view.metricId ?? ''"
          :options="metricOptions"
          :disabled="view.isRunning"
          @update:model-value="emit('select-metric', $event)"
        />
        <DtNotice
          v-if="view.comparison"
          :intent="
            view.comparison.tone === 'neutral' ? 'info' : view.comparison.tone
          "
        >
          <strong>{{ view.comparison.title }}</strong>
          {{ view.comparison.detail }}
        </DtNotice>
        <DtCard v-if="metrics.length" padding="none" class="overflow-hidden">
          <DtTable :columns="columns" :rows="metrics" min-width="0">
            <template #cell-label="{ row }">{{ row.label }}</template>
            <template #cell-baseline="{ row }">{{ row.baseline }}</template>
            <template #cell-candidate="{ row }">{{ row.candidate }}</template>
          </DtTable>
        </DtCard>
        <DtButton
          v-if="view.canRestoreBaseline && !view.isRunning"
          size="xs"
          variant="outline"
          intent="neutral"
          icon="undo"
          @click="emit('restore-baseline')"
        >
          恢复基准草稿
        </DtButton>
      </template>
    </div>
  </section>
</template>

<style scoped lang="scss">
.copilot-comparison {
  display: grid;
  min-width: 0;
  justify-items: stretch;
  gap: 0.5rem;
  padding: 0.75rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);
  overflow-wrap: anywhere;
}

.copilot-comparison__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.375rem;

  h3 {
    margin: 0;
    color: var(--text-title);
    font-size: var(--font-size-section);
  }
}

.copilot-comparison__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
}

.copilot-comparison__details:not([hidden]) {
  display: grid;
  gap: 0.5rem;

  > button {
    justify-self: start;
  }
}

.copilot-comparison__result {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.125rem 0.5rem;
  margin: 0;
  color: var(--text-primary);
  font-size: var(--font-size-compact);

  &[data-tone='success'] {
    color: var(--state-success);
  }

  &[data-tone='warning'] {
    color: var(--state-warning);
  }

  &[data-tone='danger'] {
    color: var(--state-danger);
  }
}

.copilot-comparison__values {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.copilot-comparison__baseline {
  margin: 0;
  color: var(--text-secondary);
  font-size: var(--font-size-compact);
}
</style>
