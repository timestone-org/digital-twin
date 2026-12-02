<script setup lang="ts">
/** @fileoverview 当前工作流目录的名称、位置和文件夹栏开关。 */
import { DtButton, DtIcon, DtTag } from '@dt/ui'

import type { WorkflowFolder } from '../scripts/pipelineFolderTree'

defineProps<{
  view: string
  title: string
  count?: number | null | undefined
  breadcrumbs: readonly Pick<WorkflowFolder, 'id' | 'name'>[]
  railVisible: boolean
  disabled?: boolean | undefined
}>()
const emit = defineEmits<{
  select: [view: string]
  toggleRail: []
}>()
</script>

<template>
  <header class="dt-ml-list__header">
    <div class="dt-ml-list__identity">
      <nav
        v-if="breadcrumbs.length > 0"
        class="dt-ml-list__path"
        aria-label="工作流所在位置"
      >
        <template v-for="(folder, index) in breadcrumbs" :key="folder.id">
          <DtIcon v-if="index > 0" name="chevron-right" :size="12" />
          <DtButton
            variant="ghost"
            intent="neutral"
            size="sm"
            :disabled="disabled"
            @click="emit('select', folder.id)"
          >
            {{ folder.name }}
          </DtButton>
        </template>
      </nav>
      <div class="dt-ml-list__heading">
        <DtIcon
          class="dt-ml-list__heading-icon"
          :name="view === 'all' ? 'workflow' : 'folder-open'"
          :size="16"
        />
        <h2 :title="title">{{ title }}</h2>
        <DtTag v-if="count !== undefined && count !== null" size="sm"
          >{{ count }} 条</DtTag
        >
      </div>
    </div>
    <div class="dt-ml-list__actions">
      <DtButton
        variant="ghost"
        intent="neutral"
        size="sm"
        icon="folder"
        :aria-expanded="railVisible"
        :disabled="disabled"
        @click="emit('toggleRail')"
        >{{ railVisible ? '隐藏文件夹栏' : '显示文件夹栏' }}</DtButton
      >
      <slot name="actions" />
    </div>
  </header>
</template>

<style scoped lang="scss">
.dt-ml-list {
  &__header,
  &__heading,
  &__path,
  &__actions {
    display: flex;
    align-items: center;
  }

  &__header {
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 0.5rem 0.875rem;
    flex: none;
    min-block-size: var(--ctl-h-sm);
    border-bottom: 1px solid var(--border-subtle);
    padding-block-end: 0.75rem;
  }

  &__identity {
    display: flex;
    flex: 1 1 13rem;
    flex-direction: column;
    gap: 0.35rem;
    min-inline-size: 0;
  }

  &__heading {
    gap: 0.5rem;
    min-inline-size: 0;
  }

  &__heading h2 {
    margin: 0;
    overflow: hidden;
    color: var(--text-title);
    font-family: var(--font-display);
    font-size: var(--font-size-section);
    font-weight: 600;
    line-height: var(--line-height-heading);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__heading-icon {
    flex: none;
    color: var(--accent-primary);
  }

  &__heading :deep(.dt-tag) {
    flex: none;
  }

  &__actions {
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 0.375rem;
    margin-inline-start: auto;
  }

  &__path {
    flex-wrap: wrap;
    gap: 0.25rem;
    color: var(--text-secondary);
    font-size: var(--font-size-caption);
  }

  &__path button {
    min-inline-size: 0;
    min-block-size: 0;
    block-size: auto;
    padding: 0;
    border: 0;
    color: inherit;
    font: inherit;
    text-align: start;

    :deep(.dt-btn__label) {
      overflow: visible;
      overflow-wrap: anywhere;
      white-space: normal;
    }

    &:hover:not(:disabled) {
      background: transparent;
      color: var(--accent-primary);
      text-decoration: underline;
    }
  }
}
</style>
