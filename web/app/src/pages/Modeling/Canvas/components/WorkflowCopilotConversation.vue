<script setup lang="ts">
/** @fileoverview 工作流对话的消息、起步问题与输入区。 */
import { DtButton, DtIcon, DtNotice, DtTextarea } from '@dt/ui'
import { computed, nextTick, ref, watch } from 'vue'
import type {
  WorkflowCopilotMessage,
  WorkflowCopilotPhase,
} from '../scripts/workflowCopilotView'

const props = defineProps<{
  messages: readonly WorkflowCopilotMessage[]
  error: string
  phase: WorkflowCopilotPhase | null
  feedbackAvailable: boolean
  requestBlockReason?: string | undefined
}>()

const emit = defineEmits<{
  submit: [prompt: string]
  cancel: []
  reset: []
}>()

const MAX_PROMPT_LENGTH = 2000
const BOTTOM_DISTANCE = 48
const PHASE_LABELS: Record<WorkflowCopilotPhase, string> = {
  submitting: '正在等待工作流助手…',
  reading_context: '正在读取工作流上下文…',
  waiting_for_model: '正在等待模型答复…',
  validating: '正在检查模型建议…',
}
const STARTERS = [
  {
    label: '从分析目标搭建',
    text: '请帮我从分析目标搭建工作流。先确认数据源、要回答的问题和评价标准，再推荐适用的算子与连线。',
  },
  {
    label: '检查现有工作流',
    text: '请检查当前工作流，指出算子参数、连线或评估顺序中需要补齐的地方。',
  },
]
const FEEDBACK_STARTER = {
  label: '结合运行反馈优化',
  text: '请结合所选运行的算子反馈找出最值得改的一步，说明依据和下一次运行的比较指标。',
}

const draft = defineModel<string>('draft', { required: true })
const composer = ref<HTMLFormElement | null>(null)
const transcript = ref<HTMLDivElement | null>(null)
const isFollowing = ref(true)
const requestMessage = computed(() => props.requestBlockReason?.trim() ?? '')
const isLoading = computed(() => props.phase !== null)
const canSubmit = computed(
  () =>
    !isLoading.value &&
    requestMessage.value.length === 0 &&
    draft.value.trim().length > 0 &&
    draft.value.length <= MAX_PROMPT_LENGTH,
)
const starters = computed(() =>
  props.feedbackAvailable ? [...STARTERS, FEEDBACK_STARTER] : STARTERS,
)

/** 保持读到最新一条的用户跟随新消息。 */
function followLatest(): void {
  const area = transcript.value
  if (area !== null && isFollowing.value) area.scrollTop = area.scrollHeight
}

watch(
  () => [props.messages.length, props.messages.at(-1)?.text, props.phase],
  followLatest,
  { flush: 'post' },
)

/** 记住用户是否从底部向上查看历史。 */
function syncScroll(): void {
  const area = transcript.value
  if (area === null) return
  isFollowing.value =
    area.scrollHeight - area.scrollTop - area.clientHeight <= BOTTOM_DISTANCE
}

function focusComposer(): void {
  composer.value?.querySelector('textarea')?.focus()
}

/** 将起步问题填到输入框，留给用户改写。 */
function prepare(text: string): void {
  draft.value = text
  void nextTick(focusComposer)
}

function reset(): void {
  draft.value = ''
  isFollowing.value = true
  emit('reset')
  void nextTick(focusComposer)
}

/** 提交一次用户问题。 */
function submit(): void {
  if (!canSubmit.value) return
  isFollowing.value = true
  emit('submit', draft.value.trim())
  draft.value = ''
  void nextTick(focusComposer)
}

/** 组合输入期间保留输入法对 Enter 的处理。 */
function submitShortcut(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key !== 'Enter' || (!event.metaKey && !event.ctrlKey)) return
  event.preventDefault()
  submit()
}
</script>

<template>
  <section class="copilot-conversation" aria-label="工作流对话">
    <header class="copilot-conversation__head">
      <h3>对话</h3>
      <DtButton
        v-if="messages.length > 0"
        variant="ghost"
        intent="neutral"
        size="sm"
        icon="plus"
        :disabled="isLoading"
        @click="reset"
      >
        新对话
      </DtButton>
    </header>

    <div
      ref="transcript"
      class="copilot-conversation__log"
      role="log"
      aria-label="对话消息"
      aria-live="polite"
      @scroll.passive="syncScroll"
    >
      <div v-if="messages.length === 0" class="copilot-conversation__welcome">
        <span class="copilot-conversation__symbol" aria-hidden="true">
          <DtIcon name="workflow" :size="24" />
        </span>
        <h4>你想完成哪项分析？</h4>
        <p>告诉助手你要回答的问题，以及手头已有的数据。</p>
        <div class="copilot-conversation__starters">
          <DtButton
            v-for="starter in starters"
            :key="starter.label"
            :disabled="isLoading || requestMessage.length > 0"
            variant="outline"
            intent="neutral"
            size="sm"
            @click="prepare(starter.text)"
          >
            {{ starter.label }}
          </DtButton>
        </div>
      </div>

      <div
        v-for="item in messages"
        :key="item.id"
        class="copilot-conversation__message"
        :class="{ 'copilot-conversation__message--user': item.role === 'user' }"
      >
        <p class="copilot-conversation__author">
          {{ item.role === 'user' ? '你' : '工作流助手' }}
        </p>
        <p class="copilot-conversation__text">{{ item.text }}</p>
      </div>

      <p v-if="phase !== null" class="copilot-conversation__pending">
        <DtIcon name="workflow" :size="14" aria-hidden="true" />
        {{ PHASE_LABELS[phase] }}
      </p>
    </div>

    <form
      ref="composer"
      class="copilot-conversation__composer"
      @submit.prevent="submit"
      @keydown="submitShortcut"
    >
      <DtNotice v-if="requestMessage" intent="warning">{{
        requestMessage
      }}</DtNotice>
      <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>
      <DtTextarea
        v-model="draft"
        label="分析问题"
        placeholder="用现有电表数据搭建能耗预测流程，按时间顺序做评估"
        :rows="2"
        :maxlength="MAX_PROMPT_LENGTH"
        :disabled="requestMessage.length > 0"
      />
      <div class="copilot-conversation__actions">
        <DtButton
          v-if="isLoading"
          variant="outline"
          intent="neutral"
          size="sm"
          icon="square"
          @click="emit('cancel')"
        >
          停止
        </DtButton>
        <DtButton
          v-else
          type="submit"
          size="sm"
          icon-right="arrow-up"
          :disabled="!canSubmit"
        >
          发送
        </DtButton>
      </div>
    </form>
  </section>
</template>

<style scoped lang="scss">
.copilot-conversation {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  min-width: 0;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  background: var(--surface-sunken);
}

.copilot-conversation__head {
  display: flex;
  min-height: 3rem;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.5rem 1rem;
  border-bottom: 1px solid var(--border-subtle);

  h3 {
    margin: 0;
    font-size: var(--font-size-section);
    color: var(--text-title);
  }
}

.copilot-conversation__log {
  display: flex;
  min-height: 0;
  flex-direction: column;
  gap: 1rem;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 1rem;
}

.copilot-conversation__welcome {
  display: grid;
  flex: 1 0 auto;
  align-content: center;
  justify-items: start;
  gap: 0.625rem;
  padding: 0.75rem 0.25rem;

  h4 {
    margin: 0;
    font-family: var(--font-display);
    font-size: var(--font-size-dialog);
    line-height: var(--line-height-heading);
    color: var(--text-title);
  }

  p {
    margin: 0;
    color: var(--text-secondary);
  }
}

.copilot-conversation__symbol {
  display: grid;
  width: 2.75rem;
  height: 2.75rem;
  margin-bottom: 0.25rem;
  place-items: center;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  background: var(--surface-raised);
  color: var(--accent-on-surface);
}

.copilot-conversation__starters {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-top: 0.375rem;
}

.copilot-conversation__message {
  min-width: 0;
  align-self: stretch;

  &--user {
    width: fit-content;
    max-width: 88%;
    align-self: flex-end;

    .copilot-conversation__author {
      text-align: end;
    }

    .copilot-conversation__text {
      padding: 0.625rem 0.75rem;
      border: 1px solid var(--border-default);
      border-radius: var(--radius-md);
      background: var(--surface-raised);
    }
  }
}

.copilot-conversation__author {
  margin: 0 0 0.25rem;
  font-size: var(--font-size-caption);
  font-weight: 600;
  color: var(--text-secondary);
}

.copilot-conversation__text {
  margin: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  color: var(--text-primary);
}

.copilot-conversation__pending {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin: 0;
  font-size: var(--font-size-compact);
  color: var(--accent-on-surface);
}

.copilot-conversation__composer {
  display: grid;
  gap: 0.5rem;
  padding: 0.75rem 1rem;
  border-top: 1px solid var(--border-subtle);
  background: var(--surface-panel);

  :deep(textarea) {
    max-height: 9rem;
    resize: none;
  }
}

.copilot-conversation__actions {
  display: flex;
  justify-content: flex-end;
}
</style>
