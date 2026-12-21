<script setup lang="ts">
/** @fileoverview 层级图出图诊断与对应节点的定位入口。 */
import { DtButton, DtDisclosure, DtIcon, DtNotice, DtTag } from '@dt/ui'
import type { Issue } from '../scripts/types'

defineProps<{ error: string; issues: readonly Issue[] }>()
const emit = defineEmits<{ focus: [id: string] }>()
</script>

<template>
  <DtDisclosure
    v-if="issues.length"
    :title="error"
    :default-open="false"
    unmount-on-close
    class="drawing-issues"
  >
    <template #title>
      <span role="alert" class="inline-flex flex-wrap items-center gap-2">
        <DtIcon name="alert-circle" :size="14" class="text-state-danger" />
        <span>{{ error }}</span>
        <DtTag size="sm" intent="danger">{{ issues.length }} 项</DtTag>
      </span>
    </template>
    <div class="issue-list">
      <template v-for="issue in issues" :key="issue.message">
        <DtButton
          v-if="issue.nodeId"
          size="sm"
          variant="ghost"
          intent="neutral"
          icon="focus"
          class="issue-item"
          @click="emit('focus', issue.nodeId)"
        >
          {{ issue.message }}
        </DtButton>
        <span v-else class="px-2 py-1 text-text-secondary">{{
          issue.message
        }}</span>
      </template>
    </div>
  </DtDisclosure>
  <DtNotice v-else intent="danger" icon="alert-circle">{{ error }}</DtNotice>
</template>

<style scoped lang="scss">
.drawing-issues {
  flex: none;
  border: 1px solid rgba(var(--state-danger-rgb), 0.45);
  border-radius: var(--card-radius);
  background: rgba(var(--state-danger-rgb), 0.06);

  :deep(summary) {
    color: var(--state-danger-on-surface);
  }
}

.issue-list {
  display: grid;
  justify-items: start;
  gap: 4px;
  max-height: min(9rem, 20dvh);
  overflow: auto;
  font-size: var(--font-size-compact);

  :deep(button) {
    max-width: 100%;
    height: auto;
    min-height: var(--ctl-h-sm);
    text-align: start;
    white-space: normal;
  }

  :deep(.dt-btn__label) {
    white-space: normal;
    overflow-wrap: anywhere;
  }
}

.issue-item {
  color: var(--text-primary);

  &:hover:not(:disabled) {
    color: var(--accent-on-surface);
  }
}
</style>
