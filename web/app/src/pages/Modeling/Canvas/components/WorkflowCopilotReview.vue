<script setup lang="ts">
/** @fileoverview 工作流助手的输入范围与画布变更说明。 */
import { DtCheckbox, DtIcon, DtNotice } from '@dt/ui'

import type {
  WorkflowCopilotChange,
  WorkflowCopilotContext,
  WorkflowCopilotProposal,
} from '../scripts/workflowCopilotView'

defineProps<{
  context: WorkflowCopilotContext
  proposal: WorkflowCopilotProposal | null
  isLoading: boolean
}>()

const emit = defineEmits<{ 'set-feedback': [value: boolean] }>()

const labels: Record<WorkflowCopilotChange['kind'], string> = {
  add: '新增',
  update: '修改',
  remove: '移除',
  connect: '连线',
}
</script>

<template>
  <aside class="copilot-review" aria-label="工作流上下文与建议">
    <section class="copilot-review__context" aria-label="当前上下文">
      <h3 class="copilot-review__heading">当前上下文</h3>
      <div class="copilot-review__graph">
        <DtIcon name="workflow" :size="16" aria-hidden="true" />
        <span>当前画布</span>
        <span class="copilot-review__counts">
          {{ context.nodeCount }} 个算子 · {{ context.edgeCount }} 条连线
        </span>
      </div>
      <div v-if="context.feedback" class="copilot-review__feedback">
        <div class="copilot-review__feedback-head">
          <strong>{{ context.feedback.label }}</strong>
          <DtCheckbox
            :model-value="context.includeFeedback"
            :disabled="isLoading"
            label="附加运行反馈"
            @update:model-value="emit('set-feedback', $event)"
          />
        </div>
        <p v-if="context.feedback.detail">{{ context.feedback.detail }}</p>
      </div>
      <p v-else class="copilot-review__guide">
        完成一次运行后，可引用算子反馈。
      </p>
    </section>

    <section class="copilot-review__preview" tabindex="0" aria-label="建议预览">
      <header class="copilot-review__preview-head">
        <h3 class="copilot-review__heading">建议预览</h3>
        <span
          v-if="proposal?.changes.length"
          class="copilot-review__change-count"
          >{{ proposal.changes.length }} 项变更</span
        >
      </header>
      <p v-if="proposal === null" class="copilot-review__guide">
        请核对算子、参数和连线的变更，确认后再应用到画布。
      </p>
      <template v-else>
        <p class="copilot-review__summary">{{ proposal.summary }}</p>
        <div
          v-if="proposal.problems.length > 0"
          class="copilot-review__problems"
        >
          <DtNotice intent="warning">应用前请核对</DtNotice>
          <ul>
            <li v-for="problem in new Set(proposal.problems)" :key="problem">
              {{ problem }}
            </li>
          </ul>
        </div>
        <ul v-if="proposal.changes.length > 0" class="copilot-review__changes">
          <li
            v-for="change in proposal.changes"
            :key="change.id"
            :data-kind="change.kind"
          >
            <span class="copilot-review__kind" :data-kind="change.kind">
              {{ labels[change.kind] }}
            </span>
            <strong>{{ change.label }}</strong>
            <p v-if="change.detail">{{ change.detail }}</p>
          </li>
        </ul>
        <p v-else class="copilot-review__guide">此建议没有可应用的画布变更。</p>
        <div v-if="proposal.checks?.length" class="copilot-review__checks">
          <h4>
            <DtIcon name="shield-check" :size="14" aria-hidden="true" />
            <span>复核要点</span>
          </h4>
          <ul>
            <li v-for="check in new Set(proposal.checks)" :key="check">
              {{ check }}
            </li>
          </ul>
        </div>
      </template>
    </section>
  </aside>
</template>

<style scoped lang="scss">
.copilot-review {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  min-width: 0;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  background: var(--surface-panel);
  overflow-wrap: anywhere;
}

.copilot-review__context,
.copilot-review__preview {
  min-width: 0;
  padding: 0.9375rem 1rem;
}

.copilot-review__heading {
  margin: 0 0 0.625rem;
  font-size: var(--font-size-body);
  font-weight: 600;
  color: var(--text-title);
}

.copilot-review__context {
  border-bottom: 1px solid var(--border-subtle);
}

.copilot-review__graph {
  display: flex;
  min-width: 0;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5625rem 0.75rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);

  > :first-child {
    flex-shrink: 0;
    color: var(--accent-on-surface);
  }
}

.copilot-review__counts {
  margin-inline-start: auto;
  padding: 0.0625rem 0.5rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-pill);
  background: var(--surface-panel);
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.copilot-review__feedback {
  display: grid;
  gap: 0.375rem;
  margin-top: 0.75rem;

  strong,
  p {
    margin: 0;
    font-size: var(--font-size-compact);
    color: var(--text-secondary);
  }
}

.copilot-review__feedback-head,
.copilot-review__preview-head {
  display: flex;
  min-width: 0;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.375rem 0.75rem;
}

.copilot-review__feedback-head strong {
  color: var(--text-primary);
}

.copilot-review__preview-head {
  margin-bottom: 0.75rem;

  .copilot-review__heading {
    margin: 0;
  }
}

.copilot-review__change-count {
  padding: 0.0625rem 0.5rem;
  border-radius: var(--radius-pill);
  background: rgba(var(--accent-primary-rgb), 0.12);
  color: var(--accent-on-surface);
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.copilot-review__guide {
  margin: 0.625rem 0 0;
  color: var(--text-secondary);
  line-height: var(--line-height-body);
}

.copilot-review__preview {
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;

  &:focus-visible {
    outline: 2px solid var(--border-focus);
    outline-offset: -2px;
  }
}

.copilot-review__summary {
  margin: 0 0 0.75rem;
  white-space: pre-wrap;
  color: var(--text-primary);
}

.copilot-review__changes {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin: 0;
  padding: 0;
  list-style: none;

  li {
    --ai-diff-rail: var(--border-default);

    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: start;
    column-gap: 0.625rem;
    padding: 0.5625rem 0.75rem;
    border: 1px solid var(--border-subtle);
    border-left: 3px solid var(--ai-diff-rail);
    border-radius: var(--radius-md);
    background: var(--surface-sunken);

    &[data-kind='add'] {
      --ai-diff-rail: var(--state-success);
    }

    &[data-kind='update'] {
      --ai-diff-rail: var(--state-warning);
    }

    &[data-kind='remove'] {
      --ai-diff-rail: var(--state-danger);
    }

    &[data-kind='connect'] {
      --ai-diff-rail: var(--accent-primary);
    }
  }

  strong,
  p {
    grid-column: 2;
  }

  strong {
    color: var(--text-title);
    font-size: var(--font-size-compact);
  }

  p {
    margin: 0.1875rem 0 0;
    font-size: var(--font-size-caption);
    color: var(--text-secondary);
  }
}

.copilot-review__kind {
  grid-row: 1 / span 2;
  width: fit-content;
  padding: 0.125rem 0.4375rem;
  border-radius: var(--radius-pill);
  background: var(--surface-raised);
  font-size: var(--font-size-caption);
  font-weight: 600;
  color: var(--text-secondary);

  &[data-kind='add'] {
    background: rgba(var(--state-success-rgb), 0.14);
    color: var(--state-success-on-surface);
  }

  &[data-kind='update'] {
    background: rgba(var(--state-warning-rgb), 0.15);
    color: var(--state-warning-on-surface);
  }

  &[data-kind='remove'] {
    background: rgba(var(--state-danger-rgb), 0.14);
    color: var(--state-danger-on-surface);
  }

  &[data-kind='connect'] {
    background: rgba(var(--accent-primary-rgb), 0.14);
    color: var(--accent-on-surface);
  }
}

.copilot-review__checks {
  margin-top: 0.875rem;
  padding: 0.625rem 0.75rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);

  h4 {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    margin: 0;
    font-size: var(--font-size-compact);
    color: var(--text-title);

    :deep(svg) {
      color: var(--accent-on-surface);
    }
  }
}

.copilot-review__checks,
.copilot-review__problems {
  ul {
    margin: 0.375rem 0 0;
    padding-inline-start: 1.125rem;
    color: var(--text-secondary);
    font-size: var(--font-size-compact);
  }
}

.copilot-review__problems {
  margin: 0.75rem 0;
  padding: 0.625rem 0.75rem;
  border: 1px solid rgba(var(--state-warning-rgb), 0.35);
  border-radius: var(--radius-md);
  background: rgba(var(--state-warning-rgb), 0.07);
}

@media (max-height: 820px) {
  .copilot-review__context,
  .copilot-review__preview {
    padding-block: 0.75rem;
  }
}
</style>
