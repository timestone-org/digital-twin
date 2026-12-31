<script setup lang="ts">
/** @fileoverview 项目卡片与表格共用的名称、节点数量、版本与更新时间摘要。 */
import { computed } from 'vue'
import type { HierarchySummary } from '@dt/contracts'
import { DtIcon, DtTag } from '@dt/ui'
import { formatDateTime } from '@/utils/datetime'

const props = withDefaults(
  defineProps<{
    project: HierarchySummary
    part?: 'all' | 'title' | 'meta'
    active?: boolean
  }>(),
  { part: 'all', active: false },
)

const updatedAtText = computed(() =>
  formatDateTime(props.project.updated_at, ''),
)
</script>

<template>
  <span
    class="project-summary"
    :class="{ 'project-summary--table': part === 'meta' }"
  >
    <span v-if="part === 'all'" class="flex min-w-0 items-center gap-2">
      <DtIcon
        name="network"
        :size="15"
        class="shrink-0"
        :class="active ? 'text-accent-primary' : 'text-text-secondary'"
      />
      <span
        class="project-summary__title min-w-0 flex-1 truncate text-sm font-medium"
        :class="active ? 'text-text-title' : 'text-text-primary'"
      >
        {{ project.title }}
      </span>
    </span>
    <span
      v-else-if="part === 'title'"
      class="project-summary__title block truncate text-sm font-medium"
      :class="active ? 'text-accent-on-surface' : 'text-text-primary'"
    >
      {{ project.title }}
    </span>
    <span
      v-if="part === 'all'"
      class="project-summary__meta flex min-w-0 items-center justify-between gap-2 text-xs text-text-secondary"
    >
      <span class="shrink-0 tabular-nums">
        {{ project.node_count }} 个 · v{{ project.revision }}
      </span>
      <span
        v-if="updatedAtText"
        class="min-w-0 truncate text-2xs tabular-nums text-text-disabled"
        :title="updatedAtText"
      >
        {{ updatedAtText }}
      </span>
    </span>
    <template v-else-if="part === 'meta'">
      <span class="project-summary__count tabular-nums"
        >{{ project.node_count }} 个</span
      >
      <DtTag size="sm" mono>v{{ project.revision }}</DtTag>
    </template>
  </span>
</template>

<style scoped lang="scss">
.project-summary {
  display: flex;
  min-width: 0;
  width: 100%;
  flex-direction: column;
  gap: 6px;
  text-align: left;
  line-height: 1.4;
}

.project-summary--table {
  align-items: flex-start;
  gap: 4px;
}

.project-summary__count {
  font-size: var(--font-size-caption);
  color: var(--text-primary);
}
</style>
