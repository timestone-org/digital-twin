<script setup lang="ts">
/** @fileoverview 知识库对话输入区，支持思考强度选择、检索范围切换与语音输入。 */
import { computed, ref, watch } from 'vue'
import type { KnowledgeChatScopeBase } from '@dt/contracts'
import { DtButton, DtNotice, DtSelect, DtTextarea } from '@dt/ui'

import AiInputBox from '@/components/ai/AiInputBox.vue'
import {
  effortOptions,
  type EffortSelection,
} from '@/features/knowledgeChat/reasoningEffort'
import { composeKeyOf } from '@/features/ai/composeKeys'
import { useSpeechInput } from '@/features/speech/useSpeechInput'
import type { KnowledgeBase } from '@/api/knowledge'
import ChatScopePicker from './ChatScopePicker.vue'

const props = defineProps<{
  running: boolean
  asking: boolean
  /** 是否启用语音输入能力。 */
  speechEnabled: boolean
  /** 可选的知识库列表。 */
  bases: readonly KnowledgeBase[]
  /** 当前对话检索范围，null 表示全部知识库。 */
  scope: readonly KnowledgeChatScopeBase[] | null
}>()

const emit = defineEmits<{
  send: [text: string]
  stop: []
  scope: [ids: string[] | null]
}>()

const effort = defineModel<EffortSelection>('effort', { default: 'default' })
/**
 * 更新当前思考强度选择。
 * @param value 目标思考强度值
 */
function setEffort(value: string): void {
  const selected = effortOptions.find((one) => one.value === value)
  if (selected) effort.value = selected.value
}

const draft = ref('')
const speech = useSpeechInput()
/** 问题输入框引用。 */
const box = ref<{ textareaEl: HTMLTextAreaElement | null } | null>(null)
/** 开始语音输入前的已有草稿文本。 */
let base = ''

const canSend = computed(
  () =>
    !props.running &&
    !props.asking &&
    !isRecording.value &&
    !isFinishing.value &&
    draft.value.trim() !== '',
)
const isRecording = computed(
  () =>
    speech.status.value === 'connecting' || speech.status.value === 'listening',
)
const isConnecting = computed(() => speech.status.value === 'connecting')
const isFinishing = computed(() => speech.status.value === 'finishing')
const micLabel = computed(() =>
  isRecording.value ? '结束语音输入' : '开始语音输入',
)
const micTitle = computed(() =>
  isRecording.value
    ? '静音 2 秒自动结束，也可点击停止'
    : '点击说话，静音 2 秒自动结束（最长 60 秒）',
)

/**
 * 确保已有草稿末尾适合追加后续识别文本。
 * @param text 待处理的已有草稿文本
 */
function joinable(text: string): string {
  return text === '' || /\s$/.test(text) ? text : `${text} `
}

/** 切换语音输入的开始与结束。 */
function toggleSpeech(): void {
  if (isRecording.value) {
    speech.stop()
    return
  }
  if (isFinishing.value) return
  if (props.running || props.asking) return
  base = joinable(draft.value)
  void speech.start()
}

watch(speech.transcript, (text) => {
  draft.value = base + text
})

watch(speech.status, (now, before) => {
  if (now === 'idle' && before === 'finishing') box.value?.textareaEl?.focus()
})

/** 发送当前有效草稿并清空输入框。 */
function send(): void {
  if (!canSend.value) return
  emit('send', draft.value.trim())
  draft.value = ''
}

/**
 * 处理输入区的发送与语音取消快捷键。
 * @param event 键盘事件
 */
function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && (isRecording.value || isFinishing.value)) {
    event.preventDefault()
    speech.cancel()
    return
  }
  if (composeKeyOf(event, draft.value.trim() !== '') !== 'send') return
  event.preventDefault()
  send()
}
</script>

<template>
  <div class="kb-compose">
    <DtNotice v-if="speech.error.value !== ''" intent="danger" class="mb-2">
      {{ speech.error.value }}
    </DtNotice>

    <ChatScopePicker
      :bases="props.bases"
      :scope="props.scope"
      :disabled="props.running || props.asking"
      @change="(ids: string[] | null) => emit('scope', ids)"
    />

    <AiInputBox
      :running="props.running"
      :can-send="canSend"
      :keys-hint="
        isRecording || isFinishing ? 'Esc 取消 · 完成后可编辑' : undefined
      "
      :class="{ 'kb-compose__active': isRecording || isFinishing }"
      stop-label="停止"
      @send="send"
      @stop="emit('stop')"
    >
      <DtTextarea
        ref="box"
        v-model="draft"
        autosize
        :disabled="props.asking"
        :readonly="isRecording || isFinishing"
        :placeholder="
          props.asking ? '请先回答当前问题' : '输入有关知识库资料的问题…'
        "
        aria-label="问知识库"
        @keydown="onKeydown"
      />

      <template #tools>
        <DtSelect
          class="kb-compose__effort"
          :model-value="effort"
          :options="effortOptions"
          :disabled="props.running || props.asking"
          aria-label="思考强度"
          size="sm"
          @update:model-value="setEffort"
        />
        <DtButton
          v-if="props.speechEnabled"
          size="sm"
          class="kb-compose__mic"
          :icon="isRecording ? 'square' : 'mic'"
          :pressed="isRecording"
          :disabled="props.running || props.asking || isFinishing"
          :aria-label="micLabel"
          :title="micTitle"
          @click="toggleSpeech"
        />
        <span
          v-if="isRecording || isFinishing"
          class="kb-compose__listening text-xs text-text-secondary"
          aria-live="polite"
        >
          <span class="kb-compose__wave" aria-hidden="true">
            <span /><span /><span />
          </span>
          {{
            isFinishing
              ? '整理中…'
              : isConnecting
                ? '连接中…'
                : '正在听 · 静音 2 秒结束'
          }}
        </span>
        <DtButton
          v-if="isRecording || isFinishing"
          variant="ghost"
          size="xs"
          icon="close"
          aria-label="取消语音输入"
          title="取消这次语音输入"
          @click="speech.cancel"
        />
      </template>
    </AiInputBox>
  </div>
</template>

<style scoped lang="scss">
.kb-compose__effort {
  min-width: 12.5rem;
  width: auto;
}

.kb-compose {
  position: relative;
  padding: 0.625rem 0.875rem 0.875rem;
  background: rgba(var(--neutral-fg-rgb), 0.025);
}

.kb-compose::before {
  content: '';
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  height: 1px;
  background: var(--ai-edge);
}

.kb-compose :deep(.ai-inputbox),
.kb-compose :deep(.chat-scope),
.kb-compose :deep(.dt-notice) {
  max-width: 56rem;
  margin-inline: auto;
}

.kb-compose__mic {
  border-radius: 50%;
  flex-shrink: 0;
}

.kb-compose__active {
  border-color: var(--accent-primary);
  box-shadow: 0 0 0 3px rgba(var(--accent-primary-rgb), 0.14);
}

.kb-compose__listening {
  display: inline-flex;
  align-items: center;
  gap: 0.4375rem;
  padding: 0.1875rem 0.625rem;
  border: 1px solid rgba(var(--state-danger-rgb), 0.32);
  border-radius: var(--radius-pill);
  background: rgba(var(--state-danger-rgb), 0.08);
  color: var(--state-danger-on-surface);
  white-space: nowrap;
}

.kb-compose__wave {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 0.75rem;

  span {
    width: 2px;
    height: 100%;
    border-radius: 2px;
    background: var(--state-danger);
    animation: ai-voice-wave 0.9s ease-in-out infinite;
  }

  span:nth-child(2) {
    animation-delay: 0.18s;
  }

  span:nth-child(3) {
    animation-delay: 0.36s;
  }
}

@media (prefers-reduced-motion: reduce) {
  .kb-compose__wave span {
    animation: none;
  }
}
</style>
