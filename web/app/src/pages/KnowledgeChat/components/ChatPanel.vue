<script setup lang="ts">
/**
 * @fileoverview 右区的对话面板：标题栏（当前对话与回合状态）、时间线、输入区。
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
    <div class="chat-panel__bar">
      <AiCoreIcon :size="22" />
      <span class="chat-panel__name">知识库对话</span>
      <span class="chat-panel__where">{{ title ?? '新对话' }}</span>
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
    </div>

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
      ellipse at 50% 15%,
      rgba(var(--accent-primary-rgb), 0.065),
      transparent 60%
    ),
    var(--surface-panel);
  /* 两条发光分隔线共用的一笔。⚠ 用强调色的 rgb 伴生变量拼出来，
     换主题时跟着全局强调色走，不携带任何一种固定色相 */
  --ai-edge: linear-gradient(
    90deg,
    transparent,
    rgba(var(--accent-primary-rgb), 0.55),
    rgba(var(--accent-secondary-rgb), 0.35),
    transparent
  );
}

.chat-panel__working {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  flex-shrink: 0;
  color: var(--text-secondary);
  font-size: 0.75rem;
  :deep(.knowledge-mascot) {
    width: 3rem;
  }
}

.chat-panel__card-row {
  min-width: 0;
  list-style: none;
}
.chat-panel__cards {
  display: flex;
  gap: 0.625rem;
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
  padding: 0.5rem 0.75rem;
  /* 标题栏压一层更实的底，滚动内容从它下面过时不会糊在一起 */
  background: var(--surface-raised);
}

/* 底边那条发光细线。⚠ 用伪元素而不是 border-bottom：border 只能是实色，
   而这条要中间亮两头淡，才不至于把面板横切成两段。 */
.chat-panel__bar::after {
  content: '';
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 1px;
  background: var(--ai-edge);
}

.chat-panel__name {
  color: var(--text-title);
  font-family: var(--font-display);
  font-weight: 600;
  letter-spacing: 0.02em;
  white-space: nowrap;
  text-shadow: 0 0 12px var(--fx-glow-title);
}

.chat-panel__where {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-secondary);
  font-size: 0.75rem;
}

/* 消息列钉在可读的宽度上居中：铺满整块面板时一行有一千多像素，读起来要甩头 */
.chat-panel :deep(.ai-stream__list) {
  max-width: 56rem;
  margin-inline: auto;
}
</style>
