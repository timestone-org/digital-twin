<script setup lang="ts">
/** @fileoverview 工作流对话的消息、起步问题与输入区。 */
import {
  DtButton,
  DtIcon,
  DtMarkdown,
  DtNotice,
  DtSpinner,
  DtTextarea,
} from '@dt/ui'
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'

import AiCoreIcon from '@/components/ai/AiCoreIcon.vue'
import { modLabelOf } from '@/features/ai/composeKeys'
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

const MAX_PROMPT_LENGTH = 2000 // 单次提问最大字符数
const BOTTOM_DISTANCE = 48 // 判定贴近底部跟随滚动的像素阈值
const COPY_RESET_MS = 1800 // 复制成功提示的重置时长（毫秒）
// 工作流助手各阶段的展示文案
const PHASE_LABELS: Record<WorkflowCopilotPhase, string> = {
  submitting: '正在等待工作流助手…',
  reading_context: '正在读取工作流上下文…',
  waiting_for_model: '正在等待模型答复…',
  validating: '正在检查模型建议…',
}
// 对话空态下的默认起步问题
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
// 存在运行反馈时追加的起步问题
const FEEDBACK_STARTER = {
  label: '结合运行反馈优化',
  text: '请结合所选运行的算子反馈找出最值得改的一步，说明依据和下一次运行的比较指标。',
}

const draft = defineModel<string>('draft', { required: true })
const composer = ref<HTMLFormElement | null>(null)
const transcript = ref<HTMLDivElement | null>(null)
const isFollowing = ref(true)
const copiedId = ref<string | null>(null)
let copyTimer: ReturnType<typeof setTimeout> | null = null

const modKey = modLabelOf(navigator.platform)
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

/** 聚焦提问输入框。 */
function focusComposer(): void {
  composer.value?.querySelector('textarea')?.focus()
}

/**
 * 将起步问题填入输入框供用户编辑。
 * @param text 起步问题文本
 */
function prepare(text: string): void {
  draft.value = text
  void nextTick(focusComposer)
}

/** 清空草稿并重置对话状态。 */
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

/**
 * 处理发送快捷键，组合输入期间不抢占回车。
 * @param event 键盘事件
 */
function submitShortcut(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key !== 'Enter' || (!event.metaKey && !event.ctrlKey)) return
  event.preventDefault()
  submit()
}

/**
 * 复制指定消息文本并短暂更新复制状态。
 * @param id 消息标识
 * @param text 消息文本
 */
async function copyMessage(id: string, text: string): Promise<void> {
  try {
    await navigator.clipboard?.writeText(text)
    copiedId.value = id
    if (copyTimer !== null) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copiedId.value = null
      copyTimer = null
    }, COPY_RESET_MS)
    // eslint-disable-next-line no-empty
  } catch {}
}

onUnmounted(() => {
  if (copyTimer !== null) {
    clearTimeout(copyTimer)
    copyTimer = null
  }
})
</script>

<template>
  <section class="copilot-conversation" aria-label="工作流对话">
    <header class="copilot-conversation__head">
      <div class="copilot-conversation__head-title">
        <DtIcon name="sparkles" :size="14" />
        <h3>对话</h3>
      </div>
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
        <span class="copilot-conversation__hero" aria-hidden="true">
          <AiCoreIcon :size="58" mood="idle" />
        </span>
        <h4>请描述分析目标</h4>
        <p>请说明需要分析的问题和可用数据，助手将推荐可校验的算子与连线。</p>
        <div class="copilot-conversation__starters">
          <DtButton
            v-for="starter in starters"
            :key="starter.label"
            class="copilot-conversation__starter"
            :disabled="isLoading || requestMessage.length > 0"
            variant="outline"
            intent="neutral"
            size="sm"
            icon="sparkles"
            icon-right="arrow-right"
            :title="starter.text"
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
        <div class="copilot-conversation__meta">
          <p class="copilot-conversation__author">
            {{ item.role === 'user' ? '你' : '工作流助手' }}
          </p>
          <DtButton
            v-if="item.role !== 'user'"
            class="copilot-conversation__copy"
            variant="ghost"
            intent="neutral"
            size="xs"
            :icon="copiedId === item.id ? 'check' : 'copy'"
            :aria-label="copiedId === item.id ? '已复制回答' : '复制回答'"
            :title="copiedId === item.id ? '已复制' : '复制回答'"
            @click="() => void copyMessage(item.id, item.text)"
          />
        </div>
        <p v-if="item.role === 'user'" class="copilot-conversation__text">
          {{ item.text }}
        </p>
        <div v-else class="copilot-conversation__markdown">
          <DtMarkdown :text="item.text" />
        </div>
      </div>

      <p v-if="phase !== null" class="copilot-conversation__pending">
        <DtSpinner :size="13" :label="PHASE_LABELS[phase]" />
        <span>{{ PHASE_LABELS[phase] }}</span>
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
        <span class="copilot-conversation__shortcut" aria-hidden="true">
          {{ modKey }}⏎ 发送
        </span>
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
  min-height: 2.875rem;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.5rem 1rem;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-panel);
}

.copilot-conversation__head-title {
  display: flex;
  align-items: center;
  gap: 0.4375rem;
  color: var(--accent-on-surface);

  h3 {
    margin: 0;
    font-size: var(--font-size-body);
    font-weight: 600;
    color: var(--text-title);
  }
}

.copilot-conversation__log {
  display: flex;
  min-height: 0;
  flex-direction: column;
  gap: 0.875rem;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 1rem;
}

.copilot-conversation__welcome {
  display: grid;
  flex: 1 0 auto;
  align-content: center;
  justify-items: center;
  gap: 0.625rem;
  padding: 1rem 0.5rem;
  text-align: center;

  h4 {
    margin: 0;
    font-family: var(--font-display);
    font-size: var(--font-size-dialog);
    line-height: var(--line-height-heading);
    color: var(--text-title);
  }

  p {
    max-width: 28rem;
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--font-size-compact);
  }
}

.copilot-conversation__hero {
  position: relative;
  display: grid;
  place-items: center;
  margin-bottom: 0.25rem;
}

.copilot-conversation__hero::before {
  content: '';
  position: absolute;
  inset: -0.75rem;
  border-radius: 50%;
  background: radial-gradient(
    circle,
    rgba(var(--accent-primary-rgb), 0.16),
    transparent 70%
  );
  pointer-events: none;
}

.copilot-conversation__starters {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.5rem;
  margin-top: 0.5rem;
}

.copilot-conversation__message {
  min-width: 0;
  align-self: stretch;
  padding: 0.625rem 0.8125rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm) var(--radius-lg) var(--radius-lg)
    var(--radius-lg);
  background: var(--surface-panel);

  &--user {
    width: fit-content;
    max-width: 88%;
    align-self: flex-end;
    padding: 0;
    border: none;
    background: transparent;

    .copilot-conversation__meta {
      justify-content: flex-end;
    }

    .copilot-conversation__text {
      padding: 0.5625rem 0.875rem;
      border-radius: var(--radius-lg) var(--radius-lg) var(--radius-sm)
        var(--radius-lg);
      background: linear-gradient(
        135deg,
        color-mix(in srgb, var(--accent-primary) 88%, var(--fx-const-lighten)),
        var(--accent-primary)
      );
      color: var(--text-on-emphasis);
      font-weight: 500;
      box-shadow: 0 8px 20px -10px rgba(var(--accent-primary-rgb), 0.55);
    }
  }
}

.copilot-conversation__meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.25rem;
}

.copilot-conversation__author {
  margin: 0;
  font-size: var(--font-size-caption);
  font-weight: 600;
  color: var(--text-secondary);
}

.copilot-conversation__copy {
  opacity: 0;
  transition: opacity 0.15s ease;
}

.copilot-conversation__message:hover .copilot-conversation__copy,
.copilot-conversation__message:focus-within .copilot-conversation__copy {
  opacity: 1;
}

.copilot-conversation__text {
  margin: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  color: var(--text-primary);
}

.copilot-conversation__markdown {
  min-width: 0;
  color: var(--text-primary);
  font-size: var(--font-size-body);
  line-height: 1.65;
}

.copilot-conversation__pending {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 0.5rem;
  margin: 0;
  padding: 0.3125rem 0.75rem;
  border: 1px solid rgba(var(--accent-primary-rgb), 0.35);
  border-radius: var(--radius-pill);
  background: rgba(var(--accent-primary-rgb), 0.08);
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
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}

.copilot-conversation__shortcut {
  color: var(--text-disabled);
  font-size: var(--font-size-caption);
}

@media (prefers-reduced-motion: reduce) {
  .copilot-conversation__copy {
    transition: none;
  }
}
</style>
