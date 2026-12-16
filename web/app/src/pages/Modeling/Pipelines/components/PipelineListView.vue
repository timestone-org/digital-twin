<script setup lang="ts">
/** @fileoverview 工作流表格和卡片共用的列表视图。 */
import type {
  DtDataColumn,
  DtDataViewEmpty,
  DtDataViewMode,
  ModelingPipelineSummary,
} from '@dt/contracts'
import { DtDataView, DtIcon, DtTag, type DtDataViewSelection } from '@dt/ui'
import { RouterLink } from 'vue-router'
import type { AsyncList } from '@/composables/useAsyncList'
import { formatDateTime } from '@/utils/datetime'
import type { WorkflowFolder } from '../scripts/pipelineFolderTree'
import PipelineCard from './PipelineCard.vue'

defineProps<{
  list: AsyncList<ModelingPipelineSummary>
  empty: DtDataViewEmpty
  selection?: DtDataViewSelection<ModelingPipelineSummary> | undefined
  folders: ReadonlyMap<string, WorkflowFolder>
  showFolder: boolean
}>()
const view = defineModel<DtDataViewMode>('view', { required: true })
const emit = defineEmits<{ select: [ids: string[]] }>()

const COLUMNS: readonly DtDataColumn[] = [
  { key: 'name', label: '工作流', card: 'title' },
  { key: 'code', label: '编码', width: '10.5rem', card: 'meta' },
  { key: 'node_count', label: '算子', width: '4rem', align: 'right' },
  { key: 'sources', label: '数据来源', width: '8rem' },
  { key: 'updated_at', label: '更新时间', width: '10.5rem' },
  {
    key: 'actions',
    label: '操作',
    align: 'right',
    width: '12rem',
    card: 'actions',
  },
]
</script>

<template>
  <DtDataView
    v-model:view="view"
    class="min-h-0 flex-1"
    :columns="COLUMNS"
    :rows="list.items.value"
    :loading="list.loading.value"
    :error="list.error.value"
    :empty="empty"
    :selection="selection"
    :pagination="list.pager.value"
    :layout="{
      fixedLayout: true,
      minWidth: '64rem',
      cardColumns: 3,
      cardMinWidth: '18rem',
    }"
    @retry="void list.reload()"
    @update:page="void list.goToPage($event)"
    @update:size="void list.setSize($event)"
    @update:selected-ids="emit('select', $event)"
  >
    <template #toolbar><slot name="toolbar" /></template>
    <template #summary>
      共 {{ list.total.value }} 条工作流 · 本页 {{ list.items.value.length }} 条
    </template>
    <template #card="{ row }">
      <PipelineCard :row="row">
        <template #actions><slot name="actions" :row="row" /></template>
      </PipelineCard>
    </template>
    <template #cell-name="{ row }">
      <div class="dt-ml-list__row">
        <RouterLink
          class="dt-ml-list__link"
          :to="`/modeling/pipelines/${row.id}`"
          :title="row.name"
          >{{ row.name }}</RouterLink
        >
        <span
          v-if="showFolder && row.folder_id && folders.has(row.folder_id)"
          class="dt-ml-list__location"
        >
          <DtIcon name="folder" :size="12" />
          <span>{{ folders.get(row.folder_id)?.name }}</span>
        </span>
      </div>
    </template>
    <template #cell-code="{ row }">
      <DtTag mono size="sm" class="max-w-full" :title="row.code">
        <span class="min-w-0 truncate leading-normal">{{ row.code }}</span>
      </DtTag>
    </template>
    <template #cell-node_count="{ row }">{{ row.node_count }}</template>
    <template #cell-sources="{ row }">
      <span v-if="row.source_table_codes.length === 0">—</span>
      <span v-else class="dt-ml-list__sources">
        {{ row.source_table_codes.join('、') }}
      </span>
    </template>
    <template #cell-updated_at="{ row }">
      {{ formatDateTime(row.updated_at) }}
    </template>
    <template #cell-actions="{ row }">
      <slot name="actions" :row="row" />
    </template>
  </DtDataView>
</template>

<style scoped lang="scss">
.dt-ml-list {
  &__row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-inline-size: 0;
  }

  &__link {
    display: block;
    flex: 0 1 auto;
    min-inline-size: 0;
    overflow: hidden;
    color: var(--accent-on-surface);
    font-weight: 500;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__link:hover {
    text-decoration: underline;
  }

  &__location {
    display: inline-flex;
    flex: 0 2 auto;
    align-items: center;
    gap: 0.2rem;
    min-inline-size: 4.25rem;
    max-inline-size: 6.5rem;
    color: var(--text-disabled);
    font-size: var(--font-size-caption);
  }

  &__location span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__sources {
    display: block;
    overflow: hidden;
    color: var(--text-secondary);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}
</style>
