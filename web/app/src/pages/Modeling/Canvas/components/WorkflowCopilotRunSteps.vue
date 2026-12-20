<script setup lang="ts">
/** @fileoverview 按执行顺序查看工作流各算子的状态和聚合指标。 */
import { DtButton, DtIcon, DtTag } from '@dt/ui'
import { ref, useId } from 'vue'

import type { WorkflowCopilotRunStep } from '../scripts/workflowCopilotView'
import WorkflowCopilotStepMetrics from './WorkflowCopilotStepMetrics.vue'

defineProps<{ steps: readonly WorkflowCopilotRunStep[] }>()

const emit = defineEmits<{ 'select-step': [id: string] }>()
const expanded = ref<string | null>(null)
const listId = useId()

/**
 * 切换指定算子的展开状态。
 * @param id 算子步骤标识
 */
function toggle(id: string): void {
  expanded.value = expanded.value === id ? null : id
}
</script>

<template>
  <section class="copilot-steps" aria-label="算子结果">
    <header class="copilot-steps__header">
      <h3>算子结果</h3>
      <span>{{ steps.length }} 步</span>
    </header>
    <ol class="copilot-steps__list">
      <li v-for="(step, position) in steps" :key="step.id">
        <DtButton
          class="copilot-steps__button"
          variant="ghost"
          intent="neutral"
          size="sm"
          block
          :aria-label="`第 ${position + 1} 步 ${step.label}，${step.status}`"
          :aria-expanded="expanded === step.id"
          :aria-controls="`${listId}-${position}`"
          @click="toggle(step.id)"
        >
          <span class="copilot-steps__order">{{ position + 1 }}</span>
          <span class="copilot-steps__name">{{ step.label }}</span>
          <DtTag :intent="step.tone">{{ step.status }}</DtTag>
          <DtIcon
            :name="expanded === step.id ? 'chevron-down' : 'chevron-right'"
            :size="14"
            aria-hidden="true"
          />
        </DtButton>
        <div
          :id="`${listId}-${position}`"
          :hidden="expanded !== step.id"
          class="copilot-steps__detail"
        >
          <template v-if="expanded === step.id">
            <p class="copilot-steps__meta">
              <span>{{ step.operator }}</span>
              <span v-if="step.duration">耗时 {{ step.duration }}</span>
            </p>
            <p v-if="step.detail">{{ step.detail }}</p>
            <WorkflowCopilotStepMetrics
              v-if="step.metrics.length"
              :metrics="step.metrics"
            />
            <p v-else-if="!step.detail">此步骤暂无可用的结果指标。</p>
            <DtButton
              v-if="step.canOpen"
              size="xs"
              variant="outline"
              intent="neutral"
              @click="emit('select-step', step.id)"
            >
              查看完整结果
            </DtButton>
          </template>
        </div>
      </li>
    </ol>
    <p v-if="!steps.length" class="copilot-steps__empty">本轮暂无算子结果。</p>
  </section>
</template>

<style scoped lang="scss">
.copilot-steps__header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.75rem;
  padding-block: 0.5rem;

  h3 {
    margin: 0;
    color: var(--text-title);
    font-size: var(--font-size-section);
  }

  span {
    color: var(--text-secondary);
    font-size: var(--font-size-compact);
  }
}

.copilot-steps__list {
  margin: 0;
  padding: 0;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);
  list-style: none;

  li + li {
    border-top: 1px solid var(--border-subtle);
  }
}

.copilot-steps__button {
  min-width: 0;
  justify-content: flex-start;
  gap: 0.5rem;
  padding: 0.25rem 0.625rem;
  color: var(--text-title);
  text-align: start;

  :deep(.dt-btn__label) {
    display: flex;
    width: 100%;
    min-width: 0;
    align-items: center;
    gap: 0.5rem;
  }
}

.copilot-steps__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.copilot-steps__order {
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}

.copilot-steps__detail {
  margin: 0 0.625rem 0.5rem;
  padding: 0.5rem 0.625rem;
  border-inline-start: 2px solid var(--border-subtle);
  color: var(--text-secondary);
  font-size: var(--font-size-compact);
  overflow-wrap: anywhere;

  p {
    margin: 0 0 0.375rem;
  }

  p:last-child {
    margin: 0;
  }

  p.copilot-steps__meta {
    display: flex;
    flex-wrap: wrap;
    gap: 0.125rem 0.5rem;
    font-size: var(--font-size-caption);
  }
}

.copilot-steps__empty {
  margin: 0.25rem 0;
  color: var(--text-secondary);
  font-size: var(--font-size-compact);
}
</style>
