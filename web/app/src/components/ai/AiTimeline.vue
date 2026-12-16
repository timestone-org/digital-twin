<script setup lang="ts">
/**
 * @fileoverview 助手面板上的对话时间线：说的话、想的过程、做的每一步
 * 统归同一条时间轴；支持一键复制回答、流式脉冲光标与回到底部浮标。
 *
 * ⚠ 新内容一律滚到底，但**用户自己往上翻之后就不再抢**：抢的话，他想回看
 * 上一步时会被一直拽回底部。
 */
import { nextTick, onUnmounted, ref, watch } from 'vue'
import type { AssistantAskAnswer } from '@dt/contracts'
import { DtButton, DtIcon, DtMarkdown } from '@dt/ui'

import AiAskCard from '@/components/ai/AiAskCard.vue'
import AiCitations from '@/components/ai/AiCitations.vue'
import AiCoreIcon from '@/components/ai/AiCoreIcon.vue'
import AiReasoning from '@/components/ai/AiReasoning.vue'
import AiToolCard from '@/components/ai/AiToolCard.vue'
import type { ChatEntry } from '@/features/ai/conversationLog'
import { withoutToolCallBlocks } from '@/features/ai/toolCallText'

const props = defineProps<{
  entries: readonly ChatEntry[]
  /** 空态里可点的几句开场；点了填进草稿，不直接发。 */
  starters?: readonly string[] | undefined
  /** 空态那一句标题；缺省是助手的口吻。知识库对话换成问句。 */
  emptyTitle?: string | undefined
}>()

const emit = defineEmits<{
  starter: [text: string]
  /** 用户在某一条提问上点了。 */
  answer: [id: string, answer: AssistantAskAnswer]
}>()

const scroller = ref<HTMLElement | null>(null)
const isNearBottom = ref(true)
const copiedId = ref<string | null>(null)
let copyTimer: ReturnType<typeof setTimeout> | null = null

const NEAR_BOTTOM_PX = 48 // 离底阈值
const COPY_RESET_MS = 1800 // 复制成功反馈时长

function isAtBottom(box: HTMLElement): boolean {
  return box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_BOTTOM_PX
}

function onScroll(): void {
  const box = scroller.value
  if (box === null) return
  isNearBottom.value = isAtBottom(box)
}

function scrollToBottom(): void {
  const box = scroller.value
  if (box === null) return
  box.scrollTop = box.scrollHeight
  isNearBottom.value = true
}

async function copyReply(id: string, rawText: string): Promise<void> {
  const clean = withoutToolCallBlocks(rawText).trim()
  if (clean === '') return
  try {
    await navigator.clipboard?.writeText(clean)
    copiedId.value = id
    if (copyTimer !== null) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copiedId.value = null
      copyTimer = null
    }, COPY_RESET_MS)
  } catch {
    // 非安全上下文或宿主禁剪贴板时静默跳过，不打断当前阅读
  }
}

watch(
  // ⚠ 盯的是最后一条的字数而不是条数：流式时条数不变、内容一直在长，
  // 只盯条数的话整段回答期间一次都不滚
  () => [props.entries.length, props.entries.at(-1)?.text.length],
  async () => {
    const box = scroller.value
    if (box === null) return
    const wasAtBottom = isAtBottom(box)
    await nextTick()
    if (wasAtBottom) {
      box.scrollTop = box.scrollHeight
      isNearBottom.value = true
    } else {
      isNearBottom.value = isAtBottom(box)
    }
  },
)

onUnmounted(() => {
  if (copyTimer !== null) {
    clearTimeout(copyTimer)
    copyTimer = null
  }
})
</script>

<template>
  <div class="ai-stream-wrap">
    <div ref="scroller" class="ai-stream" @scroll.passive="onScroll">
      <!-- 空态不走 DtEmpty：它的 icon 只收注册名，塞不进这个会动的图标 -->
      <slot v-if="entries.length === 0" name="empty">
        <div class="ai-stream__empty">
          <div class="ai-stream__hero">
            <AiCoreIcon :size="76" mood="idle" />
          </div>
          <p class="ai-stream__empty-title">
            {{ emptyTitle ?? '请输入问题或操作需求' }}
          </p>
          <p
            v-if="starters === undefined || starters.length === 0"
            class="ai-stream__empty-hint"
          >
            例如「将 1 号空调的温度点位绑定到当前数值卡」
          </p>
          <ul v-else class="ai-stream__starters">
            <li v-for="one in starters" :key="one">
              <button
                type="button"
                class="ai-stream__starter"
                @click="emit('starter', one)"
              >
                <DtIcon
                  name="sparkles"
                  :size="13"
                  class="ai-stream__starter-lead"
                />
                <span class="ai-stream__starter-text">{{ one }}</span>
                <DtIcon
                  name="arrow-right"
                  :size="13"
                  class="ai-stream__starter-go"
                />
              </button>
            </li>
          </ul>
        </div>
      </slot>
      <ul v-else class="ai-stream__list">
        <template v-for="entry in entries" :key="entry.id">
          <li v-if="entry.role === 'user'" class="ai-said ai-said--mine">
            {{ entry.text }}
          </li>
          <!-- ⚠ 摘完是空的就整条不画：一个空气泡看着像出了什么事，
               而它其实只是模型把一次调用写成了正文 -->
          <li
            v-else-if="
              entry.role === 'assistant' && withoutToolCallBlocks(entry.text)
            "
            class="ai-said ai-said--reply"
            :class="{ 'ai-said--live': entry.isStreaming }"
          >
            <div class="ai-said__bar">
              <span class="ai-said__avatar" aria-hidden="true">
                <AiCoreIcon
                  v-if="entry.isStreaming"
                  :size="18"
                  mood="working"
                />
                <DtIcon v-else name="sparkles" :size="12" />
              </span>
              <DtButton
                v-if="!entry.isStreaming"
                class="ai-said__copy"
                variant="ghost"
                intent="neutral"
                size="xs"
                :icon="copiedId === entry.id ? 'check' : 'copy'"
                :aria-label="copiedId === entry.id ? '已复制回答' : '复制回答'"
                :title="copiedId === entry.id ? '已复制' : '复制回答'"
                @click="() => void copyReply(entry.id, entry.text)"
              />
            </div>
            <div class="ai-said__content">
              <DtMarkdown :text="withoutToolCallBlocks(entry.text)" />
            </div>
          </li>
          <AiReasoning
            v-else-if="entry.role === 'reasoning'"
            :text="withoutToolCallBlocks(entry.text)"
            :streaming="entry.isStreaming === true"
          />
          <li
            v-else-if="entry.role === 'citations' && entry.citations"
            class="ai-cited"
          >
            <AiCitations :items="entry.citations" />
          </li>
          <li v-else-if="entry.role === 'note'" class="ai-note">
            <span>{{ entry.text }}</span>
          </li>
          <li v-else-if="entry.role === 'error'" class="ai-said ai-said--bad">
            <DtIcon name="alert-circle" :size="15" class="ai-said__bad-icon" />
            <span>{{ entry.text }}</span>
          </li>
          <AiAskCard
            v-else-if="entry.ask"
            :ask="entry.ask"
            @answer="(value) => emit('answer', entry.id, value)"
          />
          <slot
            v-else-if="entry.step"
            name="tool"
            :step="entry.step"
            :entry-id="entry.id"
          >
            <AiToolCard :step="entry.step" />
          </slot>
        </template>
      </ul>
    </div>

    <DtButton
      v-if="entries.length > 0 && !isNearBottom"
      class="ai-stream__jump"
      variant="outline"
      intent="neutral"
      size="xs"
      icon="arrow-down"
      aria-label="回到底部"
      @click="scrollToBottom"
    >
      回到底部
    </DtButton>
  </div>
</template>

<style scoped lang="scss">
.ai-stream-wrap {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.ai-stream {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0.875rem;
}

.ai-stream__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.625rem;
  padding: 2rem 0.75rem 1.25rem;
  text-align: center;
}

.ai-stream__hero {
  position: relative;
  display: grid;
  place-items: center;
  padding: 0.375rem;
}

.ai-stream__hero::before {
  content: '';
  position: absolute;
  inset: -1rem;
  z-index: 0;
  border-radius: 50%;
  background: radial-gradient(
    circle,
    rgba(var(--accent-primary-rgb), 0.18),
    rgba(var(--accent-secondary-rgb), 0.06) 52%,
    transparent 70%
  );
  pointer-events: none;
}

.ai-stream__hero > :deep(svg) {
  position: relative;
  z-index: 1;
}

.ai-stream__empty-title {
  margin: 0.125rem 0 0;
  color: var(--text-title);
  font-family: var(--font-display);
  font-size: var(--font-size-section);
  font-weight: 600;
  letter-spacing: 0.015em;
}

.ai-stream__empty-hint {
  margin: 0;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  line-height: 1.6;
}

.ai-stream__starters {
  display: flex;
  flex-direction: column;
  gap: 0.4375rem;
  width: min(100%, 24rem);
  margin: 0.5rem 0 0;
  padding: 0;
  list-style: none;
}

/* 可点的开场卡片：点了只是填进草稿，保持克制的面板底与强调边反馈 */
.ai-stream__starter {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  padding: 0.5625rem 0.75rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-panel);
  color: var(--text-secondary);
  font: inherit;
  font-size: var(--font-size-compact);
  line-height: 1.45;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.16s ease,
    background 0.16s ease,
    color 0.16s ease,
    transform 0.16s ease;
}

.ai-stream__starter-lead {
  flex-shrink: 0;
  color: var(--accent-on-surface);
  opacity: 0.85;
}

.ai-stream__starter-text {
  flex: 1;
  min-width: 0;
}

.ai-stream__starter-go {
  flex-shrink: 0;
  color: var(--text-disabled);
  transition:
    transform 0.16s ease,
    color 0.16s ease;
}

.ai-stream__starter:hover {
  border-color: var(--border-hover);
  background: var(--surface-raised);
  color: var(--text-primary);
  transform: translateY(-1px);
}

.ai-stream__starter:hover .ai-stream__starter-go {
  color: var(--accent-on-surface);
  transform: translateX(2px);
}

.ai-stream__starter:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 1px;
}

.ai-stream__list {
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.ai-said {
  position: relative;
  color: var(--text-primary);
  font-size: var(--font-size-body);
  line-height: 1.65;
  word-break: break-word;
}

.ai-said--reply {
  max-width: 100%;
  padding: 0.5625rem 0.75rem 0.6875rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm) var(--radius-lg) var(--radius-lg)
    var(--radius-lg);
  background: rgba(var(--neutral-fg-rgb), 0.028);
}

.ai-said__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.25rem;
}

.ai-said__avatar {
  display: inline-grid;
  place-items: center;
  width: 1.375rem;
  height: 1.375rem;
  border-radius: 50%;
  background: rgba(var(--accent-primary-rgb), 0.12);
  color: var(--accent-on-surface);
}

.ai-said__copy {
  opacity: 0;
  transition: opacity 0.15s ease;
}

.ai-said--reply:hover .ai-said__copy,
.ai-said--reply:focus-within .ai-said__copy {
  opacity: 1;
}

.ai-said__content {
  min-width: 0;
}

/* 自己说的那条：向亮端微混色，所有 8 套深浅主题下配 --text-on-emphasis 均过 AA */
.ai-said--mine {
  align-self: flex-end;
  max-width: 86%;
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
  box-shadow: 0 8px 20px -10px rgba(var(--accent-primary-rgb), 0.65);
  white-space: pre-wrap;
}

/* 流式输出中的柔光脉冲光标 */
.ai-said--live .ai-said__content::after {
  content: '';
  display: inline-block;
  width: 0.34em;
  height: 1.02em;
  margin-left: 0.2em;
  border-radius: 2px;
  vertical-align: text-bottom;
  background: var(--accent-primary);
  box-shadow: 0 0 8px rgba(var(--accent-primary-rgb), 0.65);
  animation: ai-caret-pulse 1s ease-in-out infinite;
}

.ai-note {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  padding: 0.25rem 0;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
}

.ai-note::before,
.ai-note::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--border-subtle);
}

.ai-said--bad {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  max-width: 100%;
  padding: 0.625rem 0.75rem;
  border: 1px solid rgba(var(--state-danger-rgb), 0.38);
  border-left: 3px solid var(--state-danger);
  border-radius: var(--radius-md);
  background: rgba(var(--state-danger-rgb), 0.09);
  color: var(--state-danger-on-surface);
  white-space: pre-wrap;
}

.ai-said__bad-icon {
  flex-shrink: 0;
  margin-top: 0.1875rem;
}

.ai-stream__jump {
  position: absolute;
  bottom: 0.75rem;
  left: 50%;
  z-index: 2;
  transform: translateX(-50%);
  border-radius: var(--radius-pill);
  background: var(--surface-overlay);
  backdrop-filter: blur(12px);
  box-shadow: var(--fx-shadow-menu);
}

@media (prefers-reduced-motion: reduce) {
  .ai-said--live .ai-said__content::after {
    animation: none;
  }

  .ai-stream__starter,
  .ai-stream__starter-go,
  .ai-said__copy {
    transition: none;
  }

  .ai-stream__starter:hover,
  .ai-stream__starter:hover .ai-stream__starter-go {
    transform: none;
  }
}
</style>
