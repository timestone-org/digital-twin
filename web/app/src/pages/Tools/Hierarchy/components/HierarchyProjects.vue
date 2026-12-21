<script setup lang="ts">
/** @fileoverview 层级图项目导航、搜索、刷新与分页列表卡片。 */
import { computed } from 'vue'
import { listEmptyState } from '@/utils/listEmpty'
import {
  DtButton,
  DtCard,
  DtDataView,
  DtIcon,
  DtIconButton,
  DtInput,
  DtSegmented,
  DtTag,
} from '@dt/ui'
import type { DtDataColumn, DtSegmentedOption } from '@dt/contracts'
import { useViewMode } from '@/composables/useViewMode'
import type { useHierarchyProjects } from '../scripts/useHierarchyProjects'
import HierarchyProjectSummary from './HierarchyProjectSummary.vue'

const props = withDefaults(
  defineProps<{
    projects: ReturnType<typeof useHierarchyProjects>
    selected: string
    busy?: boolean | undefined
  }>(),
  { busy: false },
)

const emptyState = computed(() =>
  listEmptyState({
    isFiltered: props.projects.query.value.trim() !== '',
    subject: '层级图',
    keyword: props.projects.query.value,
    blank: {
      icon: 'folder-open',
      title: '暂无层级图',
      hint: '新建空白项目、使用示例或导入配置。',
    },
  }),
)

const emit = defineEmits<{ open: [id: string] }>()
const view = useViewMode('hierarchy-projects', 'card')

// 视图切换选项
const VIEW_OPTIONS: readonly DtSegmentedOption[] = [
  { value: 'table', label: '表格视图', icon: 'table', iconOnly: true },
  { value: 'card', label: '卡片视图', icon: 'layout-grid', iconOnly: true },
]

const PAGE_SIZE = 20 // 每页项目数量

const pagination = computed(() => {
  const { page, total } = props.projects
  if (page.value === 1 && total.value <= PAGE_SIZE) return null
  return {
    page: page.value,
    size: PAGE_SIZE,
    total: total.value,
    sizeOptions: [PAGE_SIZE],
  }
})

// 项目表格列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'title', label: '项目', card: 'title' },
  { key: 'node_count', label: '计量节点', card: 'meta', width: '5rem' },
]
</script>

<template>
  <DtCard
    icon="folder-open"
    title="我的项目"
    padding="sm"
    class="project-panel flex min-h-0 min-w-0 flex-1 flex-col"
    aria-label="层级图项目"
  >
    <template #actions>
      <DtTag v-if="projects.total.value !== 0" size="sm">
        {{ projects.total.value }}
      </DtTag>
      <DtIconButton
        variant="ghost"
        size="sm"
        intent="neutral"
        icon="refresh-cw"
        label="刷新项目列表"
        :loading="projects.listLoading.value"
        @click="projects.refresh"
      />
      <DtSegmented
        v-model="view"
        size="sm"
        :options="VIEW_OPTIONS"
        aria-label="切换展示方式"
      />
    </template>

    <div class="mb-3 flex shrink-0 flex-nowrap items-center gap-2">
      <DtInput
        :model-value="projects.query.value"
        class="min-w-0 flex-1"
        aria-label="搜索项目"
        placeholder="搜索项目名称"
        type="search"
        size="sm"
        @update:model-value="projects.setQuery"
        @enter="projects.search"
      >
        <template #leading><DtIcon name="search" :size="14" /></template>
      </DtInput>
      <DtIconButton
        class="shrink-0"
        icon="search"
        label="查询项目"
        variant="outline"
        intent="neutral"
        size="sm"
        @click="projects.search"
      />
    </div>

    <DtDataView
      v-model:view="view"
      class="project-list min-h-0 flex-1"
      :class="{ 'project-table': view === 'table' }"
      :columns="COLUMNS"
      :rows="projects.items.value"
      :loading="projects.loading.value || projects.listLoading.value"
      :error="projects.error.value || null"
      :layout="{
        minWidth: '0',
        fixedLayout: true,
        toggle: false,
        cardColumns: 1,
        cardMinWidth: '0',
      }"
      :pagination="pagination"
      :empty="emptyState"
      @update:page="projects.goToPage"
      @retry="projects.refresh"
    >
      <template #card="{ row }">
        <button
          type="button"
          class="project-item group relative flex w-full flex-col gap-1.5 rounded-md border px-3 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-border-focus"
          :class="
            selected === row.id
              ? 'border-accent-primary/50 bg-accent-primary/10'
              : 'border-border-subtle bg-surface-sunken/40 hover:border-border-default hover:bg-accent-primary/5'
          "
          :disabled="projects.loading.value || props.busy"
          :aria-pressed="selected === row.id ? 'true' : 'false'"
          :aria-label="row.title"
          :title="row.title"
          @click="emit('open', row.id)"
        >
          <span
            v-if="selected === row.id"
            class="absolute left-0 top-1/2 h-6 w-0.5 -translate-y-1/2 rounded-r bg-accent-primary"
            aria-hidden="true"
          />
          <HierarchyProjectSummary
            :project="row"
            :active="selected === row.id"
          />
        </button>
      </template>

      <template #cell-title="{ row }">
        <DtButton
          variant="ghost"
          intent="neutral"
          size="sm"
          :disabled="projects.loading.value || props.busy"
          :aria-pressed="selected === row.id"
          class="project-link"
          :title="row.title"
          @click="emit('open', row.id)"
        >
          <HierarchyProjectSummary
            :project="row"
            part="title"
            :active="selected === row.id"
          />
          <template #trailing>
            <DtIcon
              name="chevron-right"
              :size="12"
              class="project-link__arrow"
            />
          </template>
        </DtButton>
      </template>

      <template #cell-node_count="{ row }">
        <HierarchyProjectSummary :project="row" part="meta" />
      </template>
    </DtDataView>
  </DtCard>
</template>

<style scoped lang="scss">
.project-panel :deep(.dt-card__hd) {
  align-items: center;
  gap: 6px;
}

.project-panel :deep(.dt-card__title) {
  gap: 6px;
  white-space: nowrap;
}

.project-panel :deep(.dt-card__actions) {
  flex-wrap: nowrap;
  gap: 2px;
}

.project-list :deep(.dt-data-view__grid) {
  --dt-card-gap: 8px;
}

.project-item {
  cursor: pointer;

  &:disabled {
    cursor: not-allowed;
    opacity: 0.55;
  }
}

.project-table .project-link {
  width: 100%;
  min-width: 0;
  height: auto;
  min-height: 28px;
  justify-content: flex-start;
  gap: 4px;
  padding: 4px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  box-shadow: none;
  text-align: left;

  :deep(.dt-btn__label) {
    flex: 1;
    min-width: 0;
  }

  &:hover:not(:disabled),
  &:focus-visible,
  &[aria-pressed='true'] {
    color: var(--accent-on-surface);
    background: transparent;
  }

  &:hover:not(:disabled) .project-link__arrow,
  &:focus-visible .project-link__arrow,
  &[aria-pressed='true'] .project-link__arrow {
    opacity: 1;
  }
}

.project-link__arrow {
  opacity: 0;
  transition: opacity var(--motion-fast) ease;
}

.project-table :deep(.dt-table th),
.project-table :deep(.dt-table td) {
  padding: 8px 10px;
}

.project-table :deep(tbody tr:has(.project-link[aria-pressed='true']) td) {
  background: rgba(var(--accent-primary-rgb), 0.08);
}

.project-table
  :deep(tbody tr:has(.project-link[aria-pressed='true']) td:first-child) {
  box-shadow: inset 2px 0 var(--accent-primary);
}
</style>
