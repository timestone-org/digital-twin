<script setup lang="ts">
/**
 * @fileoverview 右区的对话面板：驾驶舱标题栏（当前对话与回合状态）、时间线、输入区。
 * 与助手面板同一形态，时间线与输入框的壳都是共用件。
 *
 * ⚠ `--ai-edge` 在这里的根上再声明一遍：助手把它声明在 `.ai-panel` 上，
 * 这一页不套那层壳，标题栏与输入区的两条发光线引的都是这一份。
 */
import { computed, ref, onScopeDispose, provide } from 'vue'
import { LIVE_SOURCES, createLiveSources } from '../scripts/liveSources'
import { livePointOfStep } from '@/features/knowledgeChat/liveTools'
import type { EffortSelection } from '@/features/knowledgeChat/reasoningEffort'
import ChatToolStep from './ChatToolStep.vue'
import ChatLivePoint from './ChatLivePoint.vue'
import { liveCardRows } from '../scripts/liveCardRows'
import { MAX_ACTIVE_LIVE_CARDS } from '@/config/app'
import type {
  KnowledgeChatScopeBase,
  KnowledgeReasoningEffort,
} from '@dt/contracts'
import { DtButton, DtCard, DtTag } from '@dt/ui'

import type { KnowledgeBase } from '@/api/knowledge'
import AiCoreIcon from '@/components/ai/AiCoreIcon.vue'
import AiTimeline from '@/components/ai/AiTimeline.vue'
import type { KnowledgeConversation } from '@/composables/useKnowledgeConversation'
import { resolveAiMood } from '@/features/ai/aiMood'
import KnowledgeWelcome from './KnowledgeWelcome.vue'
import KnowledgeMascot from '@/features/knowledge/components/KnowledgeMascot.vue'
import KnowledgeChatComposer from './KnowledgeChatComposer.vue'

const props = defineProps<{
  /** 这一页的那段对话，由页面持有；面板只把它接到时间线与输入区上。 */
  chat: KnowledgeConversation
  /** 当前对话的显示名；没选中时 null，标题栏写「新对话」。 */
  title: string | null
  /** 空态里可点的几句开场。 */
  starters: readonly string[]
  /** 这套部署接了语音识别：输入区多一枚麦克风键。 */
  speechEnabled: boolean
  liveCardLimit?: number | undefined
  /** 范围选择器能选的库。 */
  bases: readonly KnowledgeBase[]
  /** 这次对话的检索范围；null = 全部知识库。 */
  scope: readonly KnowledgeChatScopeBase[] | null
}>()

const sources = createLiveSources()
provide(LIVE_SOURCES, sources)
onScopeDispose(sources.dispose)
const cardRows = computed(() => liveCardRows(props.chat.entries.value))
const effectiveLiveCardLimit = computed(() =>
  props.liveCardLimit !== undefined && props.liveCardLimit > 0
    ? props.liveCardLimit
    : MAX_ACTIVE_LIVE_CARDS,
)

const activeCards = computed(
  () =>
    new Set(
      props.chat.entries.value
        .filter((one) => one.step && livePointOfStep(one.step))
        .slice(-effectiveLiveCardLimit.value)
        .map((one) => one.id),
    ),
)

const chatMood = computed(() =>
  resolveAiMood({
    isAsking: props.chat.isAsking.value,
    isRunning: props.chat.isRunning.value,
    entries: props.chat.entries.value,
  }),
)

const effort = ref<EffortSelection>('default')
const emit = defineEmits<{
  send: [text: string, effort?: KnowledgeReasoningEffort | undefined]
  scope: [ids: string[] | null]
  /** 开一段新对话：只清屏的话下一句仍带着这一段的服务端上下文，与「清空」字面不符。 */
  restart: []
}>()
function send(text: string): void {
  emit('send', text, effort.value === 'default' ? undefined : effort.value)
  effort.value = 'default'
}
</script>

<template>
  <DtCard
    padding="none"
    class="chat-panel flex min-h-0 flex-1 flex-col overflow-hidden"
  >
    <header class="chat-panel__bar">
      <span class="chat-panel__badge" aria-hidden="true">
        <AiCoreIcon :size="24" :mood="chatMood" />
      </span>
      <span class="chat-panel__name">知识库对话</span>
      <span class="chat-panel__where" :title="title ?? '新对话'">{{
        title ?? '新对话'
      }}</span>
      <!-- 反问期间回合也还跑着，先认「等待选择」：那才是此刻要用户做的事 -->
      <DtTag v-if="chat.isAsking.value" intent="warning" size="sm">
        等待选择
      </DtTag>
      <DtTag v-else-if="chat.isRunning.value" intent="info" size="sm">
        回答中
      </DtTag>
      <DtButton
        variant="ghost"
        size="xs"
        icon="plus"
        aria-label="开新对话"
        title="新建对话，当前对话仍保留在历史记录中"
        :disabled="chat.entries.value.length === 0"
        @click="$emit('restart')"
      />
    </header>

    <AiTimeline
      :entries="cardRows.entries"
      :starters="starters"
      empty-title="知识检索与实时数据查询"
      @starter="send"
      @answer="chat.answerAsk"
    >
      <template #empty>
        <KnowledgeWelcome :starters="starters" @starter="send" />
      </template>
      <template #tool="{ step, entryId }">
        <li v-if="cardRows.rows.has(entryId)" class="chat-panel__card-row">
          <ul class="chat-panel__cards" aria-label="实时数值卡片">
            <ChatLivePoint
              v-for="card in cardRows.rows.get(entryId)"
              :key="card.id"
              :point="card.point"
              :limit="effectiveLiveCardLimit"
              :enabled="activeCards.has(card.id)"
            />
          </ul>
        </li>
        <ChatToolStep v-else :step="step" :enabled="false" />
      </template>
    </AiTimeline>

    <div
      v-if="chat.isRunning.value && !chat.isAsking.value"
      class="chat-panel__working"
      role="status"
    >
      <KnowledgeMascot scene="search" compact active />
      <span>正在处理问题…</span>
    </div>

    <KnowledgeChatComposer
      v-model:effort="effort"
      :running="chat.isRunning.value"
      :asking="chat.isAsking.value"
      :speech-enabled="speechEnabled"
      :bases="bases"
      :scope="scope"
      @send="send"
      @stop="chat.stop"
      @scope="$emit('scope', $event)"
    />
  </DtCard>
</template>

<style scoped lang="scss">
.chat-panel {
  background:
    radial-gradient(
      92% 36% at 50% 0%,
      rgba(var(--accent-primary-rgb), 0.085),
      rgba(var(--accent-secondary-rgb), 0.03) 48%,
      transparent 74%
    ),
    var(--surface-panel);
  /* 两条发光分隔线共用的一笔。⚠ 用强调色的 rgb 伴生变量拼出来，
     换主题时跟着全局强调色走，不携带任何一种固定色相 */
  --ai-edge: linear-gradient(
    90deg,
    transparent,
    rgba(var(--accent-primary-rgb), 0.52),
    rgba(var(--accent-secondary-rgb), 0.32),
    transparent
  );
}

.chat-panel__working {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  align-self: center;
  gap: 0.5rem;
  flex-shrink: 0;
  margin-bottom: 0.5rem;
  padding: 0.25rem 0.9375rem 0.25rem 0.5rem;
  border: 1px solid rgba(var(--accent-primary-rgb), 0.28);
  border-radius: var(--radius-pill);
  background: var(--surface-raised);
  color: var(--accent-on-surface);
  font-size: var(--font-size-caption);
  font-weight: 500;
  box-shadow: inset 0 1px 0 var(--fx-sheen);

  :deep(.knowledge-mascot) {
    width: 2.5rem;
  }
}

.chat-panel__card-row {
  min-width: 0;
  list-style: none;
}

.chat-panel__cards {
  display: flex;
  gap: 0.75rem;
  flex-wrap: wrap;
  padding: 0.25rem 0 0.5rem;
  margin: 0;
  list-style: none;
}

.chat-panel__bar {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.625rem 0.875rem;
  background: rgba(var(--neutral-fg-rgb), 0.03);
}

.chat-panel__bar::after {
  content: '';
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 1px;
  background: var(--ai-edge);
}

.chat-panel__badge {
  display: grid;
  place-items: center;
  width: 1.875rem;
  height: 1.875rem;
  flex-shrink: 0;
  border: 1px solid rgba(var(--accent-primary-rgb), 0.25);
  border-radius: var(--radius-md);
  background: rgba(var(--accent-primary-rgb), 0.1);
}

.chat-panel__name {
  color: var(--text-title);
  font-family: var(--font-display);
  font-size: var(--font-size-body);
  font-weight: 600;
  letter-spacing: 0.02em;
  white-space: nowrap;
  text-shadow: 0 0 12px var(--fx-glow-title);
}

.chat-panel__where {
  max-width: 24rem;
  margin-right: auto;
  padding: 0.0625rem 0.5rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-pill);
  background: rgba(var(--neutral-fg-rgb), 0.05);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  line-height: 1.45;
}

/* 消息列钉在可读的宽度上居中：铺满整块面板时一行有一千多像素，读起来要甩头 */
.chat-panel :deep(.ai-stream__list) {
  max-width: 56rem;
  margin-inline: auto;
}
</style>
