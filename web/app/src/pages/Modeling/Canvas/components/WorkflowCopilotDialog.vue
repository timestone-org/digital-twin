<script setup lang="ts">
/** @fileoverview 工作流助手对话框，采纳操作交由画布处理。 */
import { DtButton, DtModal, DtSegmented } from '@dt/ui'
import { computed, ref, watch } from 'vue'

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
          应用后更新画布草稿，可在画布中撤销。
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
    color: var(--state-warning);
  }
}

.workflow-copilot__apply {
  flex-shrink: 0;
  margin-inline-start: auto;
}
</style>
