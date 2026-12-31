<script setup lang="ts">
/** @fileoverview 助手面板容器，整合标题栏、执行计划、对话时间线、上下文用量与输入区。 */
import { computed, ref } from 'vue'
import type { AssistantModelProfile } from '@dt/contracts'
import { DtButton, DtTag, useConfirm } from '@dt/ui'

import AiComposer from '@/components/ai/AiComposer.vue'
import AiContextUsage from '@/components/ai/AiContextUsage.vue'
import AiCoreIcon from '@/components/ai/AiCoreIcon.vue'
import AiPlanCard from '@/components/ai/AiPlanCard.vue'
import AiTimeline from '@/components/ai/AiTimeline.vue'
import type { AiConversation } from '@/composables/useAiConversation'
import type { ComposeState, ModelChoice } from '@/composables/useAiPanel'
import type { ModelSelectionStatus } from '@/composables/useAiModelSelection'
import { resolveAiMood } from '@/features/ai/aiMood'

const props = defineProps<{
  /** 当前页面会话状态。 */
  chat: AiConversation
  /** 输入区草稿与待发附件状态。 */
  compose: ComposeState
  surfaceLabel: string
  /** 输入框上方的提示文案。 */
  hint?: string | undefined
  /** 空态展示的可点击开场提示列表。 */
  starters?: readonly string[] | undefined
  /** 面板当前是否处于宽屏模式。 */
  isWide?: boolean | undefined
  /** 可选模型列表。 */
  models?: readonly AssistantModelProfile[] | undefined
  /** 当前会话选中的模型配置。 */
  choice?: ModelChoice | undefined
  modelSelection?: ModelSelectionStatus | undefined
  /** 允许上传的附件后缀列表。 */
  attachmentSuffixes?: readonly string[] | undefined
}>()

const emit = defineEmits<{
  close: []
  'toggle-wide': []
  pick: [value: ModelChoice]
  'verify-model': []
}>()

const panelMood = computed(() =>
  resolveAiMood({
    isAsking: props.chat.isAsking.value,
    isRunning: props.chat.isRunning.value,
    isPickingModel: props.modelSelection?.isPicking === true,
    entries: props.chat.entries.value,
  }),
)

const statusBadge = computed<{
  label: string
  intent: 'warning' | 'info'
} | null>(() => {
  if (props.chat.isAsking.value) {
    return { label: '等待选择', intent: 'warning' }
  }
  if (props.chat.isRunning.value) {
    return {
      label: panelMood.value === 'working' ? '执行中' : '思考中',
      intent: 'info',
    }
  }
  return null
})

const lastSaid = computed<string | null>(() => {
  const entries = props.chat.entries.value
  for (let at = entries.length - 1; at >= 0; at -= 1) {
    const one = entries[at]
    if (one !== undefined && one.role === 'user') return one.text
  }
  return null
})

const composer = ref<InstanceType<typeof AiComposer> | null>(null)
const confirm = useConfirm()

/** 经用户确认后清空当前对话并开启新会话。 */
async function onClear(): Promise<void> {
  if (props.chat.entries.value.length === 0) return
  const accepted = await confirm.ask({
    danger: true,
    title: '清空当前对话',
    message: '将清空当前对话记录并开启新会话，是否继续？',
    confirmText: '清空',
  })
  if (!accepted) return
  props.chat.clear()
}

/**
 * 将开场提示填入草稿并聚焦输入框。
 * @param text 选中的开场提示文本
 */
function onStarter(text: string): void {
  props.compose.setDraft(text)
  composer.value?.focusInput()
}

/**
 * 处理 Esc 按键：运行中停止当前任务，空闲时关闭面板。
 * @param event 键盘事件
 */
function onEscape(event: KeyboardEvent): void {
  if (event.defaultPrevented) return
  event.stopPropagation()
  if (props.chat.isRunning.value) props.chat.stop()
  else emit('close')
}
</script>

<template>
  <aside class="ai-panel" aria-label="AI 助手" @keydown.esc="onEscape">
    <header class="ai-panel__bar">
      <span class="ai-panel__badge" aria-hidden="true">
        <AiCoreIcon :size="24" :mood="panelMood" />
      </span>
      <div class="ai-panel__identity">
        <span class="ai-panel__name">AI 助手</span>
        <span class="ai-panel__where" :title="surfaceLabel">{{
          surfaceLabel
        }}</span>
      </div>
      <DtTag
        v-if="statusBadge !== null"
        :intent="statusBadge.intent"
        size="sm"
        class="ai-panel__status"
      >
        {{ statusBadge.label }}
      </DtTag>
      <div class="ai-panel__acts">
        <DtButton
          variant="ghost"
          size="xs"
          icon="trash"
          aria-label="清空当前对话内容"
          title="清空对话"
          :disabled="chat.entries.value.length === 0"
          @click="() => void onClear()"
        />
        <DtButton
          variant="ghost"
          size="xs"
          :icon="isWide ? 'minimize' : 'maximize'"
          :aria-label="isWide ? '缩小助手面板' : '放大助手面板'"
          :title="isWide ? '缩小面板' : '放大面板'"
          @click="emit('toggle-wide')"
        />
        <DtButton
          variant="ghost"
          size="xs"
          icon="close"
          aria-label="收起助手面板"
          title="收起（Esc）"
          @click="emit('close')"
        />
      </div>
    </header>

    <AiPlanCard v-if="chat.plan.value !== null" :plan="chat.plan.value" />

    <AiTimeline
      :entries="chat.entries.value"
      :starters="starters"
      @starter="onStarter"
      @answer="chat.answerAsk"
    />

    <AiContextUsage :usage="chat.contextUsage.value" />

    <AiComposer
      ref="composer"
      :compose="compose"
      :running="chat.isRunning.value"
      :is-picking-model="modelSelection?.isPicking"
      :is-model-unconfirmed="modelSelection?.isUnconfirmed"
      :asking="chat.isAsking.value"
      :hint="hint"
      :last-said="lastSaid"
      :models="models"
      :choice="choice"
      :attachment-suffixes="attachmentSuffixes"
      @send="(text, images) => void chat.send(text, images)"
      @stop="chat.stop"
      @pick="(value) => emit('pick', value)"
      @verify-model="emit('verify-model')"
    />
  </aside>
</template>

<style scoped lang="scss">
.ai-panel {
  --ai-edge: linear-gradient(
    90deg,
    transparent,
    rgba(var(--accent-primary-rgb), 0.52),
    rgba(var(--accent-secondary-rgb), 0.32),
    transparent
  );

  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  background: transparent;
}

.ai-panel__bar {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.625rem 0.75rem;
  background: rgba(var(--neutral-fg-rgb), 0.03);
}

.ai-panel__bar::after {
  content: '';
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 1px;
  background: var(--ai-edge);
}

.ai-panel__badge {
  display: grid;
  place-items: center;
  width: 1.875rem;
  height: 1.875rem;
  flex-shrink: 0;
  border: 1px solid rgba(var(--accent-primary-rgb), 0.25);
  border-radius: var(--radius-md);
  background: rgba(var(--accent-primary-rgb), 0.1);
}

.ai-panel__identity {
  display: flex;
  align-items: center;
  gap: 0.4375rem;
  flex: 1;
  min-width: 0;
}

.ai-panel__name {
  color: var(--text-title);
  font-family: var(--font-display);
  font-size: var(--font-size-body);
  font-weight: 600;
  letter-spacing: 0.02em;
  white-space: nowrap;
  text-shadow: 0 0 12px var(--fx-glow-title);
}

.ai-panel__where {
  min-width: 0;
  padding: 0.0625rem 0.4375rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-pill);
  background: rgba(var(--neutral-fg-rgb), 0.05);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  line-height: 1.45;
}

.ai-panel__status {
  flex-shrink: 0;
}

.ai-panel__acts {
  display: inline-flex;
  align-items: center;
  gap: 0.125rem;
  flex-shrink: 0;
}
</style>
