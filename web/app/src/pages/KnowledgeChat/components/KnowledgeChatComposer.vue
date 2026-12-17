<script setup lang="ts">
/** @fileoverview 知识库输入区与语音转写，协议见 ADR-0038。 */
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
  /** 这套部署接了语音识别（能力接口的 `is_asr_enabled`）。 */
  speechEnabled: boolean
  /** 范围选择器能选的库。 */
  bases: readonly KnowledgeBase[]
  /** 这次对话的检索范围；null = 全部知识库。 */
  scope: readonly KnowledgeChatScopeBase[] | null
}>()

const emit = defineEmits<{
  send: [text: string]
  stop: []
  scope: [ids: string[] | null]
}>()

const effort = defineModel<EffortSelection>('effort', { default: 'default' })
function setEffort(value: string): void {
  const selected = effortOptions.find((one) => one.value === value)
  if (selected) effort.value = selected.value
}

const draft = ref('')
const speech = useSpeechInput()
/** DtTextarea 暴露出来的那一格。⚠ 用结构类型而不是 InstanceType（同 AiComposer）。 */
const box = ref<{ textareaEl: HTMLTextAreaElement | null } | null>(null)
/** 开始录音那一刻草稿里已有的字；转写接在它后面。 */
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

/** 转写接在已有草稿后面：末尾没有空白就补一个空格。 */
function joinable(text: string): string {
  return text === '' || /\s$/.test(text) ? text : `${text} `
}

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

// 每帧转写都是整段：直接盖掉 base 之后的部分。取消时转写清空，草稿就回到 base
watch(speech.transcript, (text) => {
  draft.value = base + text
})

// 说完整理好了，焦点回到文本框，接着改或者直接发
watch(speech.status, (now, before) => {
  if (now === 'idle' && before === 'finishing') box.value?.textareaEl?.focus()
})

function send(): void {
  if (!canSend.value) return
  emit('send', draft.value.trim())
  draft.value = ''
}

/** Enter 发送，Shift+Enter 换行；录音中 Esc 作废这一句；其余放行给 textarea。 */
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

    <!-- ⚠ 回合跑着或等着回答时不许改范围：这一轮的工具已经按旧范围发出去了 -->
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
        <!-- pressed 一给，外观就由它定（DtButton），所以不再写 variant / intent -->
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

/* 与标题栏同款的发光细线，摆在上沿（--ai-edge 声明在 ChatPanel 的根上） */
.kb-compose::before {
  content: '';
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  height: 1px;
  background: var(--ai-edge);
}

/* 与时间线的消息列同宽同轴（ChatPanel 里钉的 56rem），发送键才对得上右对齐的自己那条 */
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

/* 录音动态三柱声波指示；尊重 reduced-motion */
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
