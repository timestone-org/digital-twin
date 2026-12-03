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
        <DtIcon name="workflow" :size="17" aria-hidden="true" />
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

    <section class="copilot-review__preview" aria-label="建议预览">
      <header class="copilot-review__preview-head">
        <h3 class="copilot-review__heading">建议预览</h3>
        <span v-if="proposal?.changes.length"
          >{{ proposal.changes.length }} 项变更</span
        >
      </header>
      <p v-if="proposal === null" class="copilot-review__guide">
        算子、参数与连线的变更会在这里列出，确认后应用到画布。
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
          <li v-for="change in proposal.changes" :key="change.id">
            <span class="copilot-review__kind" :data-kind="change.kind">
              {{ labels[change.kind] }}
            </span>
            <strong>{{ change.label }}</strong>
            <p v-if="change.detail">{{ change.detail }}</p>
          </li>
        </ul>
        <p v-else class="copilot-review__guide">此建议没有可应用的画布变更。</p>
        <div v-if="proposal.checks?.length" class="copilot-review__checks">
          <h4>复核要点</h4>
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
  padding: 1rem;
}

.copilot-review__heading {
  margin: 0 0 0.75rem;
  font-size: var(--font-size-section);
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
  padding: 0.625rem 0.75rem;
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
  color: var(--text-secondary);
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

  span {
    font-size: var(--font-size-compact);
    color: var(--text-secondary);
  }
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
}

.copilot-review__summary {
  margin: 0 0 0.75rem;
  white-space: pre-wrap;
  color: var(--text-primary);
}

.copilot-review__changes {
  display: grid;
  margin: 0;
  padding: 0;
  list-style: none;

  li {
    display: grid;
    grid-template-columns: 3rem minmax(0, 1fr);
    align-items: start;
    column-gap: 0.75rem;
    padding-block: 0.625rem;
    border-top: 1px solid var(--border-subtle);
  }

  strong,
  p {
    grid-column: 2;
  }

  strong {
    color: var(--text-title);
  }

  p {
    margin: 0.125rem 0 0;
    font-size: var(--font-size-compact);
    color: var(--text-secondary);
  }
}

.copilot-review__kind {
  grid-row: 1 / span 2;
  width: fit-content;
  padding: 0.1rem 0.35rem;
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
  font-size: var(--font-size-caption);
  font-weight: 600;
  color: var(--text-secondary);

  &[data-kind='add'] {
    color: var(--state-success);
  }

  &[data-kind='remove'] {
    color: var(--state-danger);
  }

  &[data-kind='connect'] {
    color: var(--accent-on-surface);
  }
}

.copilot-review__checks {
  margin-top: 0.875rem;

  h4 {
    margin: 0;
    font-size: var(--font-size-compact);
    color: var(--text-title);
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
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);
}
@media (max-height: 820px) {
  .copilot-review__context,
  .copilot-review__preview {
    padding-block: 0.75rem;
  }

  .copilot-review__changes li {
    padding-block: 0.5rem;
  }
}
</style>
