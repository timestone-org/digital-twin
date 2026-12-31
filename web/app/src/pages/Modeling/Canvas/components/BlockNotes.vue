<script setup lang="ts">
/** @fileoverview 展示报告块的告警与补充说明列表，区分提示级别以突出关键风险。 */
import { computed } from 'vue'

import { notesOf, sortedNotes } from '../scripts/blockNotes'

const props = defineProps<{ payload: Record<string, unknown> }>()

const notes = computed(() => sortedNotes(notesOf(props.payload)))
</script>

<template>
  <ul v-if="notes.length > 0" class="dt-ml-notes">
    <li
      v-for="one in notes"
      :key="one.text"
      :class="`dt-ml-notes__item--${one.level}`"
    >
      {{ one.text }}
    </li>
  </ul>
</template>

<style scoped lang="scss">
.dt-ml-notes {
  margin: 0;
  padding-left: 1.1rem;
  color: var(--text-secondary);
  font-size: var(--ctl-hint-fs-sm);
  line-height: 1.6;

  &__item--alert {
    padding: 0.125rem 0.375rem;
    border-left: 3px solid rgba(var(--state-warning-rgb), 0.7);
    background: rgba(var(--state-warning-rgb), 0.08);
    color: var(--text-primary);
    list-style: none;
  }
}
</style>
