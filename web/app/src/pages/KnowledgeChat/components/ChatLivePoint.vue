<script setup lang="ts">
/** @fileoverview 对话中的只读实时卡片。 */
import { computed, ref, toRef } from 'vue'
import { DtButton, DtCard, DtNotice } from '@dt/ui'
import type { LivePoint } from '@/features/knowledgeChat/liveTools'
import { formatTimestampMs } from '@/utils/datetime'
import { formatLiveValue } from '../scripts/formatLiveValue'
import { useLivePoint } from '../scripts/useLivePoint'
import { MAX_ACTIVE_LIVE_CARDS } from '@/config/app'
import ChatLivePointSettings from './ChatLivePointSettings.vue'

const props = defineProps<{
  point: LivePoint
  enabled: boolean
  limit?: number | undefined
}>()
const live = useLivePoint(toRef(props, 'point'), toRef(props, 'enabled'))
const decimals = ref<number | undefined>(2)
const value = computed(() => {
  const sample = live.sample.value
  return sample !== undefined && sample.state !== 'error'
    ? formatLiveValue(sample.value, decimals.value)
    : '—'
})
const sampledAt = computed(() => {
  const sample = live.sample.value
  return sample !== undefined && sample.state !== 'error'
    ? formatTimestampMs(sample.timestampMs)
    : '—'
})
const quality = computed(() => {
  const sample = live.sample.value
  if (sample === undefined) return ''
  if (sample.state === 'error') return sample.errorMessage
  return { good: '质量正常', uncertain: '质量存疑', bad: '质量不可用' }[
    sample.quality
  ]
})
const readingStatus = computed(() => {
  if (live.sample.value?.state === 'stale') return '读数已陈旧'
  if (!live.isLive.value) return '等待最新读数'
  return live.sample.value?.state === 'error' ? '暂无读数' : '持续接收'
})
const isGoodLive = computed(
  () =>
    live.isLive.value &&
    live.sample.value?.state === 'ok' &&
    live.sample.value.quality === 'good',
)
const effectiveLimit = computed(() =>
  props.limit !== undefined && props.limit > 0
    ? props.limit
    : MAX_ACTIVE_LIVE_CARDS,
)
const status = computed(() => {
  if (!props.enabled)
    return `已停止 · 仅最近${effectiveLimit.value}张卡片自动订阅`
  if (live.isPaused.value) return '已暂停 · 最后读数'
  if (live.error.value) return '数据不可用'
  if (live.isLoading.value) return '正在读取点位'
  if (!live.isConnected.value) return '连接中断 · 数据可能过期'
  return readingStatus.value
})
</script>

<template>
  <li
    class="chat-live-point"
    :class="{
      'chat-live-point--live': isGoodLive,
      'chat-live-point--paused': !enabled || live.isPaused.value,
    }"
  >
    <DtCard padding="sm" class="chat-live-point__card">
      <div class="chat-live-point__head">
        <strong
          class="chat-live-point__name"
          :title="`${live.current.value.source_name} · ${live.current.value.name}`"
        >
          {{ live.current.value.name }}
        </strong>
        <span
          v-if="live.current.value.source_protocol"
          class="chat-live-point__proto"
        >
          {{ live.current.value.source_protocol }}
        </span>
      </div>
      <div class="chat-live-point__reading">
        <div
          class="chat-live-point__value"
          :class="{
            'chat-live-point__value--stale':
              !live.isLive.value || live.sample.value?.state === 'stale',
          }"
        >
          {{ value }} <span>{{ live.current.value.unit }}</span>
        </div>
        <DtButton v-if="enabled" variant="ghost" size="xs" @click="live.toggle">
          {{ live.isPaused.value ? '恢复' : '暂停' }}
        </DtButton>
        <ChatLivePointSettings
          v-model="decimals"
          :source-name="live.current.value.source_name"
          :source-protocol="live.current.value.source_protocol"
          :sampled-at="sampledAt"
          :quality="quality"
        />
      </div>
      <div class="chat-live-point__status" :title="`${sampledAt} · ${quality}`">
        <span
          class="chat-live-point__dot"
          :class="{ 'chat-live-point__dot--live': isGoodLive }"
        />
        {{ status }}
        <span
          v-if="
            live.sample.value?.state === 'ok' &&
            live.sample.value.quality !== 'good'
          "
          >· {{ quality }}</span
        >
      </div>
      <DtNotice v-if="live.error.value" intent="warning">{{
        live.error.value
      }}</DtNotice>
      <DtButton
        v-if="live.error.value && enabled && !live.isPaused.value"
        variant="ghost"
        size="xs"
        @click="live.retry"
        >重新连接</DtButton
      >
    </DtCard>
  </li>
</template>

<style scoped lang="scss">
.chat-live-point {
  --ai-live-bar: var(--state-warning);

  flex: 0 0 17.5rem;
  width: 17.5rem;
  max-width: 100%;
  min-width: 0;
  list-style: none;
}

.chat-live-point--live {
  --ai-live-bar: var(--state-success);
}

.chat-live-point--paused {
  --ai-live-bar: var(--state-idle);
}

.chat-live-point__card {
  position: relative;
  overflow: hidden;
  border-top: 2px solid var(--ai-live-bar);
  box-shadow: inset 0 1px 0 var(--fx-sheen);
}

.chat-live-point__head {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
}

.chat-live-point__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-title);
  font-size: var(--font-size-compact);
}

.chat-live-point__proto {
  flex-shrink: 0;
  padding: 0 0.3125rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-sunken);
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  text-transform: uppercase;
}

.chat-live-point__reading {
  display: flex;
  align-items: center;
  gap: 0.125rem;
  padding-block: 0.375rem;
}

/* 读数文字使用 --accent-on-surface，深浅全部主题下均过 WCAG AA */
.chat-live-point__value {
  flex: 1;
  min-width: 0;
  color: var(--accent-on-surface);
  font-family: var(--font-digit);
  font-size: 1.75rem;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
  overflow-wrap: anywhere;
}

.chat-live-point__value > span {
  color: var(--text-secondary);
  font-family: var(--font-sans);
  font-size: var(--font-size-caption);
  font-weight: 500;
}

.chat-live-point__value--stale {
  color: var(--text-secondary);
}

.chat-live-point__status {
  display: flex;
  align-items: center;
  gap: 0.3125rem;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
}

.chat-live-point__dot {
  flex-shrink: 0;
  width: 0.4375rem;
  height: 0.4375rem;
  border-radius: 50%;
  background: var(--state-warning);
}

.chat-live-point__dot--live {
  background: var(--state-success);
  box-shadow: 0 0 0 3px rgba(var(--state-success-rgb), 0.22);
  animation: dt-pulse-dot 1.8s ease-in-out infinite;
}

@media (prefers-reduced-motion: reduce) {
  .chat-live-point__dot--live {
    animation: none;
  }
}
</style>
