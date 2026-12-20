<script setup lang="ts">
/** @fileoverview 工作流助手对话框，采纳操作交由画布处理。 */
import { DtButton, DtModal, DtSegmented, DtTag } from '@dt/ui'
import { computed, ref, watch } from 'vue'

import AiCoreIcon from '@/components/ai/AiCoreIcon.vue'
import type { AiMood } from '@/features/ai/aiMood'
import type {
  WorkflowCopilotContext,
  WorkflowCopilotMessage,
  WorkflowCopilotOptimizationView,
  WorkflowCopilotPhase,
  WorkflowCopilotProposal,
} from '../scripts/workflowCopilotView'
import WorkflowCopilotConversation from './WorkflowCopilotConversation.vue'
import WorkflowCopilotOptimization from './WorkflowCopilotOptimization.vue'
import WorkflowCopilotReview from './WorkflowCopilotReview.vue'

const props = defineProps<{
  open: boolean
  messages: readonly WorkflowCopilotMessage[]
  phase: WorkflowCopilotPhase | null
  error: string
  context: WorkflowCopilotContext
  proposal: WorkflowCopilotProposal | null
  isApplyDisabled: boolean
  applyBlockReason?: string | undefined
  requestBlockReason?: string | undefined
  optimization?: WorkflowCopilotOptimizationView | undefined
}>()

const emit = defineEmits<{
  close: []
  submit: [prompt: string]
  'set-feedback': [value: boolean]
  apply: []
  cancel: []
  reset: []
  'run-workflow': []
  'cancel-run': []
  'set-baseline': []
  'restore-baseline': []
  'select-metric': [id: string]
  'retry-results': []
  'analyze-run': []
  'select-step': [id: string]
}>()

const draft = ref('')
const isLoading = computed(() => props.phase !== null)
const copilotMood = computed<AiMood>(() => {
  if (props.phase === null) return 'idle'
  if (props.phase === 'validating') return 'working'
  return 'thinking'
})
const phaseBadge = computed(() => {
  if (props.phase === null) return ''
  if (props.phase === 'validating') return '校验中'
  if (props.phase === 'reading_context') return '读取上下文'
  return '思考中'
})
// 侧栏视图切换选项
const REVIEW_VIEWS = [
  { value: 'run', label: '运行与结果' },
  { value: 'proposal', label: '画布与建议' },
]
const view = ref('proposal')
watch(
  () => props.open && props.optimization !== undefined,
  (showOptimization) => {
    if (!showOptimization) return
    view.value =
      props.proposal === null && props.context.nodeCount > 0
        ? 'run'
        : 'proposal'
  },
  { immediate: true },
)
watch(
  () => props.proposal,
  (next) => {
    if (next !== null) view.value = 'proposal'
  },
)

/** 切换到运行视图并发起工作流运行。 */
function run(): void {
  view.value = 'run'
  emit('run-workflow')
}
const panelStyle = { height: 'min(45rem, calc(100dvh - 3rem))' }
const cannotApply = computed(
  () =>
    props.isApplyDisabled ||
    isLoading.value ||
    props.proposal === null ||
    props.proposal.changes.length === 0,
)

/** 由宿主提交建议，保留同一处禁用判断。 */
function apply(): void {
  if (cannotApply.value) return
  if (props.optimization) view.value = 'run'
  emit('apply')
}
</script>

<template>
  <DtModal
    :model-value="open"
    title="工作流助手"
    description="用现有算子搭建分析流程，结合运行反馈审阅改进建议。"
    width="min(68rem, 94vw)"
    :panel-style="panelStyle"
    :close-on-backdrop="false"
    @update:model-value="emit('close')"
  >
    <template #header="{ close }">
      <header class="workflow-copilot__head">
        <span class="workflow-copilot__badge" aria-hidden="true">
          <AiCoreIcon :size="26" :mood="copilotMood" />
        </span>
        <div class="workflow-copilot__titles">
          <h2 class="workflow-copilot__title">工作流助手</h2>
          <p class="workflow-copilot__desc">
            用现有算子搭建分析流程，结合运行反馈审阅改进建议。
          </p>
        </div>
        <DtTag v-if="phaseBadge" intent="info" size="sm">
          {{ phaseBadge }}
        </DtTag>
        <DtButton
          variant="ghost"
          intent="neutral"
          size="sm"
          icon="close"
          aria-label="关闭"
          @click="close"
        />
      </header>
    </template>

    <div class="workflow-copilot">
      <WorkflowCopilotConversation
        v-model:draft="draft"
        :messages="messages"
        :error="error"
        :phase="phase"
        :feedback-available="
          context.feedback !== null && context.includeFeedback
        "
        :request-block-reason="requestBlockReason"
        @submit="emit('submit', $event)"
        @cancel="emit('cancel')"
        @reset="emit('reset')"
      />
      <div
        class="workflow-copilot__review"
        :class="{ 'workflow-copilot__review--with-views': optimization }"
      >
        <DtSegmented
          v-if="optimization"
          v-model="view"
          :options="REVIEW_VIEWS"
          aria-label="工作流侧栏"
          block
        />
        <WorkflowCopilotOptimization
          v-if="optimization && view === 'run'"
          :view="optimization"
          @run-workflow="run"
          @cancel-run="emit('cancel-run')"
          @set-baseline="emit('set-baseline')"
          @restore-baseline="emit('restore-baseline')"
          @select-metric="emit('select-metric', $event)"
          @retry-results="emit('retry-results')"
          @analyze-run="emit('analyze-run')"
          @select-step="emit('select-step', $event)"
        />
        <WorkflowCopilotReview
          v-else
          :context="context"
          :proposal="proposal"
          :is-loading="isLoading"
          @set-feedback="emit('set-feedback', $event)"
        />
      </div>
    </div>

    <template #footer>
      <div class="workflow-copilot__footer">
        <p v-if="isLoading && proposal !== null" role="status">
          正在校验画布建议…
        </p>
        <p
          v-else-if="applyBlockReason"
          class="workflow-copilot__blocked"
          role="status"
        >
          {{ applyBlockReason }}
        </p>
        <p v-else-if="proposal !== null">
          应用后更新画布草稿（{{ proposal.changes.length }}
          项变更），可在画布中撤销。
        </p>
        <DtButton
          class="workflow-copilot__apply"
          icon="check"
          :disabled="cannotApply"
          @click="apply"
        >
          应用到画布
        </DtButton>
      </div>
    </template>
  </DtModal>
</template>

<style scoped lang="scss">
.workflow-copilot__head {
  position: relative;
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 0.75rem;
  padding: 0.875rem 1.25rem;
  background:
    radial-gradient(
      90% 140% at 12% 0%,
      rgba(var(--accent-primary-rgb), 0.12),
      transparent 65%
    ),
    var(--surface-raised);
}

.workflow-copilot__head::after {
  content: '';
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 1px;
  background: linear-gradient(
    90deg,
    transparent,
    rgba(var(--accent-primary-rgb), 0.52),
    rgba(var(--accent-secondary-rgb), 0.32),
    transparent
  );
}

.workflow-copilot__badge {
  display: grid;
  place-items: center;
  width: 2.25rem;
  height: 2.25rem;
  flex-shrink: 0;
  border: 1px solid rgba(var(--accent-primary-rgb), 0.28);
  border-radius: var(--radius-md);
  background: rgba(var(--accent-primary-rgb), 0.1);
}

.workflow-copilot__titles {
  flex: 1;
  min-width: 0;
}

.workflow-copilot__title {
  margin: 0;
  color: var(--text-title);
  font-family: var(--font-display);
  font-size: var(--font-size-dialog);
  font-weight: 600;
  line-height: var(--line-height-heading);
}

.workflow-copilot__desc {
  margin: 0.125rem 0 0;
  color: var(--text-secondary);
  font-size: var(--font-size-compact);
}

.workflow-copilot {
  display: grid;
  grid-template-columns: minmax(0, 3fr) minmax(18rem, 2fr);
  gap: 1rem;
  height: 100%;
  min-height: 0;
}

.workflow-copilot__review {
  display: grid;
  min-width: 0;
  min-height: 0;
  grid-template-rows: minmax(0, 1fr);

  &--with-views {
    grid-template-rows: auto minmax(0, 1fr);
    gap: 0.5rem;
  }
}

.workflow-copilot__footer {
  display: flex;
  width: 100%;
  min-width: 0;
  align-items: center;
  gap: 1rem;

  p {
    min-width: 0;
    margin: 0;
    overflow-wrap: anywhere;
    font-size: var(--font-size-compact);
    color: var(--text-secondary);
  }

  .workflow-copilot__blocked {
    color: var(--state-warning-on-surface);
  }
}

.workflow-copilot__apply {
  flex-shrink: 0;
  margin-inline-start: auto;
}
</style>
