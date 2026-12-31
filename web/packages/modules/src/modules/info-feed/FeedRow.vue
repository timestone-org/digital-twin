<script setup lang="ts">
/** @fileoverview 信息流单条渲染组件，按内容显示状态标记、级别标识、正文与时间并支持点击联动。 */
import { DtTooltip } from '@dt/ui'
import { computed } from 'vue'

import type { FeedRowView } from './feed'
import type { FeedLook } from './look'
import { FEED_LEVEL_ALIASES } from './options'

const props = defineProps<{
  row: FeedRowView
  look: FeedLook
  isDuplicate?: boolean
}>()

const emit = defineEmits<{ pick: [value: string] }>()

const showLevel = computed(
  () => props.look.show.level && props.row.label !== '',
)

const showTime = computed(() => props.look.show.time && props.row.time !== '')

const fullText = computed(() =>
  props.row.pickValue === '' ? undefined : props.row.text,
)

/**
 * 处理条目点击并在包含正文值时上抛联动事件。
 * @param event 点击事件
 */
function onPick(event: MouseEvent): void {
  if (props.row.pickValue === '') return
  event.stopPropagation()
  emit('pick', props.row.pickValue)
}
</script>

<template>
  <div class="if-row" :class="look.classes" :style="row.vars" @click="onPick">
    <DtTooltip v-if="row.issue !== null" :content="row.issue.reason">
      <span
        class="if-status"
        :class="`if-status--${row.issue.state}`"
        :tabindex="isDuplicate ? undefined : 0"
        :aria-label="row.issue.reason"
        >{{ row.issue.mark }}</span
      >
    </DtTooltip>
    <span
      v-if="look.show.dot"
      class="if-dot"
      :class="{
        'if-dot--danger': FEED_LEVEL_ALIASES.danger.includes(row.level),
      }"
      aria-hidden="true"
    />
    <span v-if="showLevel" class="if-level">{{ row.label }}</span>
    <span class="if-text" :title="fullText">{{ row.text }}</span>
    <span v-if="showTime" class="if-time">{{ row.time }}</span>
  </div>
</template>

<style scoped lang="scss">
@use './variants';

.if-status {
  color: var(--text-secondary);
  font-size: var(--if-level-size, 12px);
}

.if-status--error {
  color: var(--state-danger);
}

.if-status:focus-visible {
  border-radius: var(--radius-sm);
  outline: 2px solid var(--border-focus);
  outline-offset: 2px;
}
</style>
