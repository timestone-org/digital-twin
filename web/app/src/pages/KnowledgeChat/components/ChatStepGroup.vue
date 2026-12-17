<script setup lang="ts">
/**
 * @fileoverview 知识库对话的折叠过程胶囊：把多步 Agent 检索调用收成一行柔和摘要，
 * 点击后展开每一步的自然语言详情，失败或等待交互时自动展开。
 */
import { computed, ref, watch } from 'vue'
import { DtIcon, DtSpinner } from '@dt/ui'

import AiToolCard from '@/components/ai/AiToolCard.vue'
import type { RunnerStep } from '@/features/ai/turnRunner'
import { humanizeStep, summarizeStepGroup } from '../scripts/chatStepGroups'

const props = defineProps<{ steps: readonly RunnerStep[] }>()

const hasFailure = computed(() =>
  props.steps.some((step) => step.state === 'failed'),
)
const isRunning = computed(() =>
  props.steps.some(
    (step) => step.state === 'running' || step.state === 'awaiting_client',
  ),
)
const isOpen = ref(hasFailure.value)

watch(hasFailure, (failed) => {
  if (failed) isOpen.value = true
})

const summary = computed(() => summarizeStepGroup(props.steps))
const displaySteps = computed(() => props.steps.map(humanizeStep))
</script>

<template>
  <li class="chat-step-group" data-test="chat-step-group">
    <button
      type="button"
      class="chat-step-group__toggle"
      :class="{
        'chat-step-group__toggle--failed': hasFailure,
        'chat-step-group__toggle--running': isRunning,
      }"
      :aria-expanded="isOpen"
      data-test="chat-step-group-toggle"
      @click="isOpen = !isOpen"
    >
      <DtSpinner v-if="isRunning" :size="12" label="执行中" />
      <DtIcon
        v-else-if="hasFailure"
        name="alert-circle"
        :size="13"
        class="chat-step-group__icon--failed"
      />
      <DtIcon
        v-else
        name="check"
        :size="13"
        class="chat-step-group__icon--ok"
      />
      <span class="chat-step-group__label">{{ summary }}</span>
      <DtIcon
        :name="isOpen ? 'chevron-down' : 'chevron-right'"
        :size="13"
        class="chat-step-group__chevron"
      />
    </button>

    <ul
      v-if="isOpen"
      class="chat-step-group__list"
      data-test="chat-step-group-list"
    >
      <AiToolCard
        v-for="(step, idx) in displaySteps"
        :key="`${step.kind}-${idx}-${step.title}`"
        :step="step"
      />
    </ul>
  </li>
</template>

<style scoped lang="scss">
.chat-step-group {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  list-style: none;
}

.chat-step-group__toggle {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 0.375rem;
  max-width: 100%;
  padding: 0.3125rem 0.6875rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-pill);
  background: var(--surface-panel);
  color: var(--text-secondary);
  font: inherit;
  font-size: var(--font-size-caption);
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    background 0.15s ease,
    color 0.15s ease;

  &:hover {
    border-color: var(--border-hover);
    background: var(--surface-raised);
    color: var(--text-primary);
  }

  &--failed {
    border-color: rgba(var(--state-danger-rgb), 0.38);
    color: var(--state-danger-on-surface);
  }

  &--running {
    border-color: rgba(var(--accent-primary-rgb), 0.38);
    color: var(--accent-on-surface);
  }
}

.chat-step-group__icon--ok {
  flex-shrink: 0;
  color: var(--state-success-on-surface);
}

.chat-step-group__icon--failed {
  flex-shrink: 0;
  color: var(--state-danger-on-surface);
}

.chat-step-group__label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-step-group__chevron {
  flex-shrink: 0;
  color: var(--text-disabled);
}

.chat-step-group__list {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  margin: 0;
  padding: 0 0 0 0.75rem;
  border-left: 2px solid var(--border-subtle);
  list-style: none;
}
</style>
