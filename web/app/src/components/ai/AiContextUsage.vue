<script setup lang="ts">
/** @fileoverview 助手上下文使用百分比与自动压缩状态。 */
import { computed } from 'vue'
import type { AssistantContextUsage, DtIntent } from '@dt/contracts'
import { DtIcon, DtProgress } from '@dt/ui'
import { contextUsageText } from '@/features/ai/contextUsage'

const props = defineProps<{ usage: AssistantContextUsage | null }>()

const text = computed(() => contextUsageText(props.usage))

const barIntent = computed<DtIntent>(() => {
  const percent = props.usage?.percent ?? 0
  if (percent >= 92) return 'danger'
  if (percent >= 80) return 'warning'
  return 'primary'
})
</script>

<template>
  <div
    class="ai-context"
    :class="{ 'ai-context--busy': usage?.state === 'compressing' }"
    :title="text.detail"
  >
    <DtIcon name="gauge" :size="12" class="ai-context__icon" />
    <span class="ai-context__label">{{ text.label }}</span>
    <DtProgress
      v-if="usage !== null"
      class="ai-context__bar"
      :value="usage.percent"
      :intent="barIntent"
      size="sm"
      aria-label="上下文使用率"
      :aria-valuetext="text.detail"
    />
    <span v-if="text.status" class="ai-context__status" role="status">
      {{ text.status }}
    </span>
  </div>
</template>

<style scoped lang="scss">
.ai-context {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 0.5rem;
  padding: 0.375rem 0.75rem;
  border-top: 1px solid var(--border-subtle);
  background: var(--surface-sunken);
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  line-height: 1.4;
}

.ai-context__icon {
  flex: none;
  color: var(--accent-on-surface);
}

.ai-context__label {
  flex: none;
  font-variant-numeric: tabular-nums;
  font-weight: 500;
  white-space: nowrap;
}

.ai-context__bar {
  flex: 1;
  min-width: 3rem;
  max-width: 7.5rem;
}

.ai-context__status {
  margin-left: auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-disabled);
}

.ai-context--busy .ai-context__status {
  color: var(--accent-on-surface);
}
</style>
