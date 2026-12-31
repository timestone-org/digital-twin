<script setup lang="ts">
/** @fileoverview 对话主面板，汇总当前对话标题状态、消息时间线与输入区。 */
import { computed, ref, onScopeDispose, provide } from 'vue'
import { LIVE_SOURCES, createLiveSources } from '../scripts/liveSources'
import { livePointOfStep } from '@/features/knowledgeChat/liveTools'
import {
  chartOfStep,
  diagramOfStep,
  type ChartArtifact,
  type DiagramArtifact,
} from '@/features/knowledgeChat/visualTools'
import type { EffortSelection } from '@/features/knowledgeChat/reasoningEffort'
import ChatChartCard from './ChatChartCard.vue'
import ChatDiagramCard from './ChatDiagramCard.vue'
import ChatLivePoint from './ChatLivePoint.vue'
import ChatStepGroup from './ChatStepGroup.vue'
import { groupChatSteps } from '../scripts/chatStepGroups'
import { liveCardRows } from '../scripts/liveCardRows'
import { MAX_ACTIVE_LIVE_CARDS } from '@/config/app'
import type {
  KnowledgeChatReasoningEffort,
  KnowledgeChatScopeBase,
} from '@dt/contracts'
import { DtCard, DtTag } from '@dt/ui'

import type { KnowledgeBase } from '@/api/knowledge'
import AiCoreIcon from '@/components/ai/AiCoreIcon.vue'
import AiTimeline from '@/components/ai/AiTimeline.vue'
import type { KnowledgeConversation } from '@/composables/useKnowledgeConversation'
import { resolveAiMood } from '@/features/ai/aiMood'
import KnowledgeWelcome from './KnowledgeWelcome.vue'
import KnowledgeMascot from '@/features/knowledge/components/KnowledgeMascot.vue'
import KnowledgeChatComposer from './KnowledgeChatComposer.vue'

const props = defineProps<{
  /** 当前页持有的对话会话对象。 */
  chat: KnowledgeConversation
  /** 当前对话标题，未选中时为 null。 */
  title: string | null
  /** 空态可点击的快捷开场提问。 */
  starters: readonly string[]
  /** 是否启用语音输入能力。 */
  speechEnabled: boolean
  /** 允许自动订阅的活跃实时卡片上限。 */
  liveCardLimit?: number | undefined
  /** 可供选择的知识库列表。 */
  bases: readonly KnowledgeBase[]
  /** 当前对话的检索范围，null 表示全部知识库。 */
  scope: readonly KnowledgeChatScopeBase[] | null
}>()

const sources = createLiveSources()
provide(LIVE_SOURCES, sources)
onScopeDispose(sources.dispose)
const cardRows = computed(() => liveCardRows(props.chat.entries.value))
const visualCards = computed(() => {
  const diagrams = new Map<string, readonly DiagramArtifact[]>()
  const charts = new Map<string, readonly ChartArtifact[]>()
  for (const entry of cardRows.value.entries) {
    if (entry.step === undefined) continue
    const diagram = diagramOfStep(entry.step)
    if (diagram !== null) {
      diagrams.set(entry.id, [diagram])
      continue
    }
    const chart = chartOfStep(entry.step)
    if (chart !== null) charts.set(entry.id, [chart])
  }
  return { diagrams, charts }
})
const grouped = computed(() => {
  const pinned = new Set<string>([
    ...cardRows.value.rows.keys(),
    ...visualCards.value.diagrams.keys(),
    ...visualCards.value.charts.keys(),
  ])
  return groupChatSteps(cardRows.value.entries, pinned)
})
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
  send: [text: string, effort?: KnowledgeChatReasoningEffort | undefined]
  scope: [ids: string[] | null]
}>()
/**
 * 发送消息并重置当次选择的思考强度。
 * @param text 待发送的问题文本
 */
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
      <span class="chat-panel__where" :title="title ?? '新对话'">{{
        title ?? '新对话'
      }}</span>
      <DtTag v-if="chat.isAsking.value" intent="warning" size="sm">
        等待选择
      </DtTag>
      <DtTag v-else-if="chat.isRunning.value" intent="info" size="sm">
        回答中
      </DtTag>
    </header>

    <AiTimeline
      :entries="grouped.entries"
      :starters="starters"
      empty-title="知识检索、点位分析与流程图绘制"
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
        <template v-else-if="visualCards.diagrams.has(entryId)">
          <ChatDiagramCard
            v-for="diagram in visualCards.diagrams.get(entryId)"
            :key="`${entryId}-${diagram.title}`"
            :diagram="diagram"
          />
        </template>
        <template v-else-if="visualCards.charts.has(entryId)">
          <ChatChartCard
            v-for="chart in visualCards.charts.get(entryId)"
            :key="`${entryId}-${chart.title}`"
            :chart="chart"
          />
        </template>
        <ChatStepGroup v-else :steps="grouped.groups.get(entryId) ?? [step]" />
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

.chat-panel__where {
  max-width: 32rem;
  margin-right: auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-title);
  font-family: var(--font-display);
  font-size: var(--font-size-body);
  font-weight: 600;
  letter-spacing: 0.015em;
}

.chat-panel :deep(.ai-stream__list) {
  max-width: 56rem;
  margin-inline: auto;
}
</style>
